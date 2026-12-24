#!/usr/bin/env python3
"""navui fleet gateway: SQLite robot registry + per-robot API proxy (stdlib only)."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import os
import re
import sqlite3
import tarfile
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit, urlunsplit

DB_PATH = os.environ.get("NAVUI_DB", "/var/lib/navui/navui.db")
HOST = os.environ.get("NAVUI_HOST", "127.0.0.1")
PORT = int(os.environ.get("NAVUI_PORT", "8090"))
PROXY_TIMEOUT = float(os.environ.get("NAVUI_PROXY_TIMEOUT", "60"))
PROBE_TIMEOUT = float(os.environ.get("NAVUI_PROBE_TIMEOUT", "3"))
MAX_BODY = int(os.environ.get("NAVUI_MAX_BODY", str(16 * 1024 * 1024)))
BLOBS_DIR = Path(os.environ.get("NAVUI_BLOBS_DIR") or str(Path(DB_PATH).parent / "blobs"))
MAX_MAP_BUNDLE_BYTES = int(os.environ.get("NAVUI_MAX_MAP_BUNDLE", str(200 * 1024 * 1024)))
GO2RTC_URL = os.environ.get("NAVUI_GO2RTC_URL", "http://127.0.0.1:1984").rstrip("/")

PROXY_RE = re.compile(r"^/api/v1/robots/(\d+)/proxy(?:/(.*))?$")
ROBOT_RE = re.compile(r"^/api/v1/robots/(\d+)$")
LIB_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
LIB_MISSION_RE = re.compile(r"^/api/v1/library/missions/([a-z0-9][a-z0-9_-]{0,39})$")
PULL_MISSIONS_RE = re.compile(r"^/api/v1/library/missions/pull/(\d+)$")
PUSH_MISSION_RE = re.compile(r"^/api/v1/library/missions/([a-z0-9][a-z0-9_-]{0,39})/push/(\d+)$")
MAP_NAME_RE = re.compile(r"^maps/[a-z0-9][a-z0-9_-]{0,39}$")
LIB_MAP_RE = re.compile(r"^/api/v1/library/maps/(.+)$")
PULL_MAPS_RE = re.compile(r"^/api/v1/library/maps/pull/(\d+)$")
PUSH_MAP_RE = re.compile(r"^/api/v1/library/maps/(.+)/push/(\d+)$")
CAM_RE = re.compile(r"^/api/v1/robots/(\d+)/cameras$")
CAM_ID_RE = re.compile(r"^/api/v1/robots/(\d+)/cameras/(\d+)$")


def db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    if DB_PATH != ":memory:":
        Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
        BLOBS_DIR.mkdir(parents=True, exist_ok=True)
        (BLOBS_DIR / "maps").mkdir(parents=True, exist_ok=True)
    with db_connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS robots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                base_url TEXT NOT NULL UNIQUE,
                auth_type TEXT NOT NULL DEFAULT 'none',
                username TEXT NOT NULL DEFAULT '',
                password TEXT NOT NULL DEFAULT '',
                token TEXT NOT NULL DEFAULT '',
                meta TEXT NOT NULL DEFAULT '{}',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS robot_cameras (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                robot_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_robot_cameras_name
            ON robot_cameras(robot_id, name)
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS library_maps (
                name TEXT PRIMARY KEY,
                hash TEXT NOT NULL,
                source_robot_id INTEGER,
                source_robot_name TEXT,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                has_db INTEGER NOT NULL DEFAULT 0,
                meta_json TEXT NOT NULL DEFAULT '{}',
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS library_missions (
                name TEXT PRIMARY KEY,
                map_name TEXT NOT NULL,
                waypoints_json TEXT NOT NULL,
                hash TEXT NOT NULL,
                source_robot_id INTEGER,
                source_robot_name TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
            """
        )
        conn.commit()


def normalize_url(raw: object) -> str:
    value = str(raw or "").strip()
    if not value:
        raise ValueError("Enter a robot address")
    if value.startswith("/") and not value.startswith("//"):
        raise ValueError("Address must be a full http:// or https:// URL")
    if not re.match(r"^[a-z][a-z0-9+.-]*://", value, re.I):
        value = "http://" + value
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https"):
        raise ValueError("Address must use http:// or https://")
    host = parts.hostname
    if not host:
        raise ValueError("Invalid address")
    if ":" in host and not host.startswith("["):
        host = "[" + host + "]"
    try:
        port = parts.port or 8080
    except ValueError:
        raise ValueError("Invalid port")
    path = parts.path.rstrip("/")
    return urlunsplit((parts.scheme, f"{host}:{port}", path, "", ""))


def default_name(url: str) -> str:
    try:
        host = urlsplit(url).hostname
    except Exception:
        host = None
    return host or url


def resolve_auth(payload: dict, existing: sqlite3.Row | None = None) -> tuple[str, str, str, str]:
    username = payload.get("username")
    password = payload.get("password")
    token = payload.get("token")
    username = username if isinstance(username, str) else ""
    password = password if isinstance(password, str) else ""
    token = token.strip() if isinstance(token, str) else ""
    if token:
        return "bearer", "", "", token
    if username or password:
        return "basic", username, password, ""
    if existing is not None:
        return (
            existing["auth_type"],
            existing["username"],
            existing["password"],
            existing["token"],
        )
    return "none", "", "", ""


def auth_header(auth_type: str, username: str, password: str, token: str) -> str:
    if auth_type == "bearer" and token:
        return "Bearer " + token
    if auth_type == "basic" and (username or password):
        raw = f"{username}:{password}".encode("utf-8")
        return "Basic " + base64.b64encode(raw).decode("ascii")
    return ""


def public_robot(row: sqlite3.Row) -> dict:
    has_auth = row["auth_type"] != "none" and bool(row["token"] or row["username"] or row["password"])
    try:
        meta = json.loads(row["meta"] or "{}")
    except Exception:
        meta = {}
    return {
        "id": row["id"],
        "name": row["name"],
        "url": row["base_url"],
        "auth": has_auth,
        "meta": meta,
    }


def camera_stream_name(camera_id: int) -> str:
    return f"navui_cam_{camera_id}"


def public_camera(row: sqlite3.Row, stream_ready: bool | None = None) -> dict:
    item = {
        "id": row["id"],
        "robot_id": row["robot_id"],
        "name": row["name"],
        "stream": camera_stream_name(row["id"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if stream_ready is not None:
        item["stream_ready"] = bool(stream_ready)
    return item


def go2rtc_request(method: str, path: str, timeout: float = 5.0) -> tuple[int, bytes]:
    request = urllib.request.Request(GO2RTC_URL + path, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read()
        except Exception:
            body = b""
        return exc.code, body


def go2rtc_streams() -> set[str]:
    status, body = go2rtc_request("GET", "/api/streams")
    if status != 200:
        raise RuntimeError(f"go2rtc /api/streams HTTP {status}")
    data = json.loads(body.decode("utf-8"))
    return set(data.keys()) if isinstance(data, dict) else set()


def ensure_go2rtc_stream(row: sqlite3.Row) -> bool:
    stream = camera_stream_name(row["id"])
    try:
        if stream in go2rtc_streams():
            return True
    except Exception:
        return False
    query = urlencode({"name": stream, "src": row["url"]})
    try:
        go2rtc_request("PUT", "/api/streams?" + query)
        return stream in go2rtc_streams()
    except Exception:
        return False


def remove_go2rtc_stream(camera_id: int) -> None:
    stream = camera_stream_name(camera_id)
    try:
        go2rtc_request("DELETE", "/api/streams?" + urlencode({"src": stream}))
    except Exception:
        pass


def validate_camera(name: object, url: object) -> tuple[str, str]:
    clean_name = str(name or "").strip()
    if not clean_name or len(clean_name) > 40 or any(ord(ch) < 32 for ch in clean_name):
        raise ValueError("Camera name must be 1-40 characters")
    clean_url = str(url or "").strip()
    if not clean_url or any(ch.isspace() for ch in clean_url):
        raise ValueError("Camera URL is required")
    if not re.match(r"^(rtsp|rtsps|http|https)://", clean_url, re.I):
        raise ValueError("Camera URL must start with rtsp://, rtsps://, http:// or https://")
    return clean_name, clean_url


def map_files_digest(files: dict[str, bytes]) -> str:
    digest = hashlib.sha256()
    for name in sorted(files):
        data = files[name]
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256(data).digest())
    return digest.hexdigest()


def read_map_bundle(data: bytes) -> tuple[dict, dict[str, bytes], str]:
    if not data or len(data) > MAX_MAP_BUNDLE_BYTES:
        raise ValueError("map bundle size is invalid")
    files: dict[str, bytes] = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                fname = member.name
                if (not fname or "/" in fname or "\\" in fname or
                        fname.startswith(".") or fname in (".", "..")):
                    raise ValueError("unsafe filename in map bundle")
                if member.size < 0 or member.size > MAX_MAP_BUNDLE_BYTES:
                    raise ValueError("map file too large")
                handle = tf.extractfile(member)
                if handle is None:
                    raise ValueError("invalid map bundle file")
                files[fname] = handle.read()
    except tarfile.TarError as exc:
        raise ValueError(f"invalid map bundle: {exc}") from exc
    manifest_raw = files.pop("manifest.json", None)
    if manifest_raw is None:
        raise ValueError("map bundle missing manifest")
    try:
        manifest = json.loads(manifest_raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValueError("invalid map manifest") from exc
    if not isinstance(manifest, dict) or manifest.get("format") != 1:
        raise ValueError("unsupported map manifest")
    if not files:
        raise ValueError("map bundle has no files")
    digest = map_files_digest(files)
    if manifest.get("hash") != digest:
        raise ValueError("map bundle hash mismatch")
    return manifest, files, digest


def map_blob_path(digest: str) -> Path:
    return BLOBS_DIR / "maps" / (digest + ".tar.gz")


def write_map_blob(digest: str, data: bytes) -> Path:
    path = map_blob_path(digest)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.is_file():
        tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        with open(tmp, "wb") as handle:
            handle.write(data)
        os.replace(tmp, path)
    return path


def public_library_map(row: sqlite3.Row) -> dict:
    try:
        meta = json.loads(row["meta_json"] or "{}")
        if not isinstance(meta, dict):
            meta = {}
    except Exception:
        meta = {}
    item = {
        "name": row["name"],
        "hash": row["hash"],
        "source_robot_id": row["source_robot_id"],
        "source_robot_name": row["source_robot_name"],
        "size_bytes": row["size_bytes"],
        "has_db": bool(row["has_db"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    for key in ("width", "height", "resolution", "origin", "negate"):
        if key in meta:
            item[key] = meta[key]
    return item


def clean_waypoints(raw: object) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise ValueError("mission needs waypoints")
    out: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("invalid waypoint")
        try:
            x = float(item["x"])
            y = float(item["y"])
            yaw = float(item.get("yaw", 0.0))
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("waypoint needs numeric x, y, yaw") from exc
        if not all(math.isfinite(v) for v in (x, y, yaw)):
            raise ValueError("waypoint values must be finite")
        out.append({"x": x, "y": y, "yaw": yaw})
    return out


def mission_hash(name: str, map_name: str, waypoints: list[dict]) -> str:
    canonical = json.dumps(
        {"name": name, "map": map_name, "waypoints": waypoints},
        sort_keys=True, separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def public_library_mission(row: sqlite3.Row, include_waypoints: bool = False) -> dict:
    try:
        waypoints = json.loads(row["waypoints_json"] or "[]")
        if not isinstance(waypoints, list):
            waypoints = []
    except Exception:
        waypoints = []
    item = {
        "name": row["name"],
        "map": row["map_name"],
        "waypoint_count": len(waypoints),
        "hash": row["hash"],
        "source_robot_id": row["source_robot_id"],
        "source_robot_name": row["source_robot_name"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if include_waypoints:
        item["waypoints"] = waypoints
    return item


def json_detail(data: bytes, fallback: str) -> str:
    try:
        parsed = json.loads(data.decode("utf-8"))
        if isinstance(parsed, dict) and parsed.get("detail"):
            return str(parsed["detail"])
    except Exception:
        pass
    return fallback


def robot_request(
    row: sqlite3.Row,
    method: str,
    path: str,
    query: str = "",
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = PROXY_TIMEOUT,
) -> tuple[int, dict, bytes]:
    target = row["base_url"].rstrip("/")
    if path:
        target += "/" + path.lstrip("/")
    if query:
        target += "?" + query
    req_headers = dict(headers or {})
    auth = auth_header(
        row["auth_type"], row["username"], row["password"], row["token"]
    )
    if auth:
        req_headers["Authorization"] = auth
    request = urllib.request.Request(
        target, data=body, headers=req_headers,
        method="GET" if method == "HEAD" else method,
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as exc:
        try:
            data = exc.read()
        except Exception:
            data = b""
        return exc.code, dict(exc.headers), data


def probe_target(base_url: str, auth: str) -> tuple[bool, bool, str]:
    """Return (ok, auth_required, detail)."""
    url = base_url.rstrip("/") + "/api/v1/status"
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    if auth:
        req.add_header("Authorization", auth)
    try:
        with urllib.request.urlopen(req, timeout=PROBE_TIMEOUT) as resp:
            resp.read()
        return True, False, ""
    except urllib.error.HTTPError as exc:
        try:
            exc.read()
        except Exception:
            pass
        if exc.code in (401, 403):
            return False, True, "Authentication required"
        return False, False, f"Robot responded HTTP {exc.code}"
    except Exception as exc:
        return False, False, f"Could not reach {base_url}: {exc}"


class GatewayHandler(BaseHTTPRequestHandler):
    server_version = "navui-gateway/0.1"

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} {fmt % args}", flush=True)

    def send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def read_json(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            self.send_json(400, {"detail": "Invalid Content-Length"})
            return None
        if length < 0 or length > MAX_BODY:
            self.send_json(413, {"detail": "Request body too large"})
            return None
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            self.send_json(400, {"detail": "Invalid JSON"})
            return None
        if not isinstance(payload, dict):
            self.send_json(400, {"detail": "Expected a JSON object"})
            return None
        return payload

    def handle_any(self) -> None:
        split = urlsplit(self.path)
        path = split.path
        query = split.query
        method = self.command

        if method in ("GET", "HEAD") and path == "/healthz":
            body = b"ok\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if method != "HEAD":
                self.wfile.write(body)
            return

        if path == "/api/v1/robots":
            if method == "GET":
                self.list_robots()
            elif method == "POST":
                self.create_robot()
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = ROBOT_RE.match(path)
        if match:
            robot_id = int(match.group(1))
            if method == "GET":
                self.get_robot(robot_id)
            elif method == "PUT":
                self.update_robot(robot_id)
            elif method == "DELETE":
                self.delete_robot(robot_id)
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        if path == "/api/v1/library/missions":
            if method == "GET":
                self.list_library_missions()
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        if path == "/api/v1/library/maps":
            if method == "GET":
                self.list_library_maps()
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = PULL_MAPS_RE.match(path)
        if match:
            if method == "POST":
                self.pull_library_maps(int(match.group(1)))
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = PUSH_MAP_RE.match(path)
        if match:
            map_name, robot_id = match.group(1), int(match.group(2))
            if method == "POST" and MAP_NAME_RE.fullmatch(map_name):
                self.push_library_map(map_name, robot_id)
            elif method == "POST":
                self.send_json(400, {"detail": "Invalid map name"})
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = LIB_MAP_RE.match(path)
        if match:
            map_name = match.group(1)
            if not MAP_NAME_RE.fullmatch(map_name):
                self.send_json(400, {"detail": "Invalid map name"})
                return
            if method == "GET":
                self.get_library_map(map_name)
            elif method == "DELETE":
                self.delete_library_map(map_name)
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = PULL_MISSIONS_RE.match(path)
        if match:
            if method == "POST":
                self.pull_library_missions(int(match.group(1)))
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = PUSH_MISSION_RE.match(path)
        if match:
            if method == "POST":
                self.push_library_mission(match.group(1), int(match.group(2)))
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = LIB_MISSION_RE.match(path)
        if match:
            if method == "GET":
                self.get_library_mission(match.group(1))
            elif method == "DELETE":
                self.delete_library_mission(match.group(1))
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = CAM_RE.match(path)
        if match:
            robot_id = int(match.group(1))
            if method == "GET":
                self.list_robot_cameras(robot_id)
            elif method == "POST":
                self.create_robot_camera(robot_id)
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = CAM_ID_RE.match(path)
        if match:
            robot_id, camera_id = int(match.group(1)), int(match.group(2))
            if method == "PUT":
                self.update_robot_camera(robot_id, camera_id)
            elif method == "DELETE":
                self.delete_robot_camera(robot_id, camera_id)
            else:
                self.send_json(405, {"detail": "Method not allowed"})
            return

        match = PROXY_RE.match(path)
        if match:
            robot_id = int(match.group(1))
            rest = match.group(2) or ""
            if method not in ("GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"):
                self.send_json(405, {"detail": "Method not allowed"})
                return
            self.proxy_robot(robot_id, method, rest, query)
            return

        self.send_json(404, {"detail": "Not found"})

    def list_robots(self) -> None:
        with db_connect() as conn:
            rows = conn.execute("SELECT * FROM robots ORDER BY id").fetchall()
        self.send_json(200, {"robots": [public_robot(row) for row in rows]})

    def get_robot(self, robot_id: int) -> None:
        with db_connect() as conn:
            row = conn.execute("SELECT * FROM robots WHERE id = ?", (robot_id,)).fetchone()
        if not row:
            self.send_json(404, {"detail": "Robot not found"})
            return
        self.send_json(200, public_robot(row))

    def create_robot(self) -> None:
        payload = self.read_json()
        if payload is None:
            return
        try:
            base_url = normalize_url(payload.get("url"))
        except ValueError as exc:
            self.send_json(400, {"detail": str(exc)})
            return
        name = str(payload.get("name") or "").strip() or default_name(base_url)
        auth_type, username, password, token = resolve_auth(payload)
        auth = auth_header(auth_type, username, password, token)
        ok, auth_required, detail = probe_target(base_url, auth)
        if not ok:
            self.send_json(
                400,
                {"detail": detail, **({"auth_required": True} if auth_required else {})},
            )
            return
        now = time.time()
        try:
            with db_connect() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO robots
                        (name, base_url, auth_type, username, password, token, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (name, base_url, auth_type, username, password, token, now, now),
                )
                conn.commit()
                robot_id = cur.lastrowid
                row = conn.execute("SELECT * FROM robots WHERE id = ?", (robot_id,)).fetchone()
        except sqlite3.IntegrityError:
            self.send_json(409, {"detail": "A robot with this address already exists"})
            return
        self.send_json(201, {"robot": public_robot(row)})

    def update_robot(self, robot_id: int) -> None:
        payload = self.read_json()
        if payload is None:
            return
        with db_connect() as conn:
            existing = conn.execute("SELECT * FROM robots WHERE id = ?", (robot_id,)).fetchone()
        if not existing:
            self.send_json(404, {"detail": "Robot not found"})
            return
        try:
            base_url = normalize_url(payload.get("url") or existing["base_url"])
        except ValueError as exc:
            self.send_json(400, {"detail": str(exc)})
            return
        name = str(payload.get("name") or "").strip() or existing["name"]
        auth_type, username, password, token = resolve_auth(payload, existing)
        auth = auth_header(auth_type, username, password, token)
        ok, auth_required, detail = probe_target(base_url, auth)
        if not ok:
            self.send_json(
                400,
                {"detail": detail, **({"auth_required": True} if auth_required else {})},
            )
            return
        try:
            with db_connect() as conn:
                conn.execute(
                    """
                    UPDATE robots
                    SET name = ?, base_url = ?, auth_type = ?, username = ?, password = ?,
                        token = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (name, base_url, auth_type, username, password, token, time.time(), robot_id),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM robots WHERE id = ?", (robot_id,)).fetchone()
        except sqlite3.IntegrityError:
            self.send_json(409, {"detail": "A robot with this address already exists"})
            return
        self.send_json(200, {"robot": public_robot(row)})

    def delete_robot(self, robot_id: int) -> None:
        with db_connect() as conn:
            cameras = conn.execute(
                "SELECT id FROM robot_cameras WHERE robot_id = ?", (robot_id,)
            ).fetchall()
            cur = conn.execute("DELETE FROM robots WHERE id = ?", (robot_id,))
            if cur.rowcount:
                conn.execute(
                    "DELETE FROM robot_cameras WHERE robot_id = ?", (robot_id,)
                )
            conn.commit()
        if cur.rowcount == 0:
            self.send_json(404, {"detail": "Robot not found"})
            return
        for camera in cameras:
            remove_go2rtc_stream(camera["id"])
        self.send_json(200, {"ok": True})

    def list_robot_cameras(self, robot_id: int) -> None:
        with db_connect() as conn:
            robot = conn.execute(
                "SELECT id FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
            if not robot:
                self.send_json(404, {"detail": "Robot not found"})
                return
            rows = conn.execute(
                "SELECT * FROM robot_cameras WHERE robot_id = ? ORDER BY id",
                (robot_id,),
            ).fetchall()
        try:
            known = go2rtc_streams()
        except Exception:
            known = set()
        cameras = []
        for row in rows:
            stream = camera_stream_name(row["id"])
            ready = stream in known
            if not ready:
                ensure_go2rtc_stream(row)
                try:
                    ready = stream in go2rtc_streams()
                except Exception:
                    ready = False
            cameras.append(public_camera(row, ready))
        self.send_json(200, {"cameras": cameras})

    def create_robot_camera(self, robot_id: int) -> None:
        payload = self.read_json()
        if payload is None:
            return
        with db_connect() as conn:
            robot = conn.execute(
                "SELECT id FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return
        try:
            name, url = validate_camera(payload.get("name"), payload.get("url"))
        except ValueError as exc:
            self.send_json(400, {"detail": str(exc)})
            return
        now = time.time()
        try:
            with db_connect() as conn:
                cur = conn.execute(
                    "INSERT INTO robot_cameras (robot_id, name, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (robot_id, name, url, now, now),
                )
                conn.commit()
                row = conn.execute(
                    "SELECT * FROM robot_cameras WHERE id = ?", (cur.lastrowid,)
                ).fetchone()
        except sqlite3.IntegrityError:
            self.send_json(409, {"detail": "A camera with this name already exists on the robot"})
            return
        ready = ensure_go2rtc_stream(row)
        self.send_json(201, {"camera": public_camera(row, ready)})

    def update_robot_camera(self, robot_id: int, camera_id: int) -> None:
        payload = self.read_json()
        if payload is None:
            return
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM robot_cameras WHERE id = ? AND robot_id = ?",
                (camera_id, robot_id),
            ).fetchone()
        if not row:
            self.send_json(404, {"detail": "Camera not found"})
            return
        try:
            name, url = validate_camera(
                payload.get("name") or row["name"],
                payload.get("url") or row["url"],
            )
        except ValueError as exc:
            self.send_json(400, {"detail": str(exc)})
            return
        try:
            with db_connect() as conn:
                conn.execute(
                    "UPDATE robot_cameras SET name = ?, url = ?, updated_at = ? WHERE id = ?",
                    (name, url, time.time(), camera_id),
                )
                conn.commit()
                updated = conn.execute(
                    "SELECT * FROM robot_cameras WHERE id = ?", (camera_id,)
                ).fetchone()
        except sqlite3.IntegrityError:
            self.send_json(409, {"detail": "A camera with this name already exists on the robot"})
            return
        remove_go2rtc_stream(camera_id)
        ready = ensure_go2rtc_stream(updated)
        self.send_json(200, {"camera": public_camera(updated, ready)})

    def delete_robot_camera(self, robot_id: int, camera_id: int) -> None:
        with db_connect() as conn:
            cur = conn.execute(
                "DELETE FROM robot_cameras WHERE id = ? AND robot_id = ?",
                (camera_id, robot_id),
            )
            conn.commit()
        if cur.rowcount == 0:
            self.send_json(404, {"detail": "Camera not found"})
            return
        remove_go2rtc_stream(camera_id)
        self.send_json(200, {"ok": True})

    def list_library_maps(self) -> None:
        with db_connect() as conn:
            rows = conn.execute(
                "SELECT * FROM library_maps ORDER BY name"
            ).fetchall()
        self.send_json(
            200, {"maps": [public_library_map(row) for row in rows]}
        )

    def get_library_map(self, name: str) -> None:
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM library_maps WHERE name = ?", (name,)
            ).fetchone()
        if not row:
            self.send_json(404, {"detail": "Map not found"})
            return
        self.send_json(200, public_library_map(row))

    def delete_library_map(self, name: str) -> None:
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM library_maps WHERE name = ?", (name,)
            ).fetchone()
            if not row:
                self.send_json(404, {"detail": "Map not found"})
                return
            users = conn.execute(
                "SELECT name FROM library_missions WHERE map_name = ? ORDER BY name",
                (name,),
            ).fetchall()
            if users:
                self.send_json(
                    409,
                    {
                        "detail": "Library missions use this map: " +
                                  ", ".join(item["name"] for item in users),
                    },
                )
                return
            conn.execute("DELETE FROM library_maps WHERE name = ?", (name,))
            conn.commit()
            remaining = conn.execute(
                "SELECT COUNT(*) AS n FROM library_maps WHERE hash = ?",
                (row["hash"],),
            ).fetchone()["n"]
        if not remaining:
            try:
                map_blob_path(row["hash"]).unlink()
            except OSError:
                pass
        self.send_json(200, {"ok": True})

    def pull_library_maps(self, robot_id: int) -> None:
        with db_connect() as conn:
            robot = conn.execute(
                "SELECT * FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return
        try:
            status, _headers, data = robot_request(
                robot, "GET", "/api/v1/maps",
                headers={"Accept": "application/json"},
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status != 200:
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(502, {"detail": "Robot maps failed: " + detail})
            return
        try:
            maps = json.loads(data.decode("utf-8")).get("maps", [])
            if not isinstance(maps, list):
                raise ValueError("maps list missing")
        except Exception as exc:
            self.send_json(502, {"detail": f"Invalid robot map list: {exc}"})
            return

        added = updated = unchanged = 0
        errors: list[str] = []
        for item in maps:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            if not isinstance(name, str) or not MAP_NAME_RE.fullmatch(name):
                continue
            try:
                status, _headers, bundle = robot_request(
                    robot, "GET",
                    "/api/v1/maps/" + quote(name, safe="/") + "/bundle",
                    headers={"Accept": "application/gzip"},
                )
            except Exception as exc:
                errors.append(f"{name}: {exc}")
                continue
            if status != 200:
                errors.append(
                    f"{name}: " + json_detail(bundle, f"HTTP {status}"))
                continue
            try:
                manifest, files, digest = read_map_bundle(bundle)
                if manifest.get("name") != name:
                    raise ValueError("bundle name mismatch")
            except ValueError as exc:
                errors.append(f"{name}: {exc}")
                continue
            write_map_blob(digest, bundle)
            meta = {
                key: item.get(key)
                for key in ("width", "height", "resolution", "origin", "negate")
                if key in item
            }
            has_db = int(any(fname.endswith(".db") for fname in files))
            now = time.time()
            with db_connect() as conn:
                old = conn.execute(
                    "SELECT hash FROM library_maps WHERE name = ?", (name,)
                ).fetchone()
                if old and old["hash"] == digest:
                    unchanged += 1
                    continue
                meta_json = json.dumps(meta, separators=(",", ":"))
                if old:
                    conn.execute(
                        "UPDATE library_maps SET hash = ?, source_robot_id = ?, source_robot_name = ?, size_bytes = ?, has_db = ?, meta_json = ?, updated_at = ? WHERE name = ?",
                        (digest, robot["id"], robot["name"], len(bundle), has_db, meta_json, now, name),
                    )
                    updated += 1
                else:
                    conn.execute(
                        "INSERT INTO library_maps (name, hash, source_robot_id, source_robot_name, size_bytes, has_db, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (name, digest, robot["id"], robot["name"], len(bundle), has_db, meta_json, now, now),
                    )
                    added += 1
                conn.commit()
        with db_connect() as conn:
            rows = conn.execute(
                "SELECT * FROM library_maps ORDER BY name"
            ).fetchall()
        self.send_json(
            200,
            {
                "robot": {"id": robot["id"], "name": robot["name"]},
                "added": added,
                "updated": updated,
                "unchanged": unchanged,
                "errors": errors,
                "maps": [public_library_map(row) for row in rows],
            },
        )

    def push_library_map(self, name: str, robot_id: int) -> None:
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM library_maps WHERE name = ?", (name,)
            ).fetchone()
            robot = conn.execute(
                "SELECT * FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
        if not row:
            self.send_json(404, {"detail": "Map not found"})
            return
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return
        blob = map_blob_path(row["hash"])
        if not blob.is_file():
            self.send_json(500, {"detail": "Stored map bundle is missing"})
            return
        try:
            bundle = blob.read_bytes()
            manifest, _files, digest = read_map_bundle(bundle)
            if manifest.get("name") != name or digest != row["hash"]:
                raise ValueError("stored map bundle mismatch")
        except Exception as exc:
            self.send_json(500, {"detail": f"Invalid stored map bundle: {exc}"})
            return
        try:
            status, _headers, data = robot_request(
                robot, "GET", "/api/v1/maps",
                headers={"Accept": "application/json"},
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status != 200:
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(502, {"detail": "Robot maps failed: " + detail})
            return
        try:
            maps = json.loads(data.decode("utf-8")).get("maps", [])
            map_names = {
                item.get("name") for item in maps if isinstance(item, dict)
            }
        except Exception as exc:
            self.send_json(502, {"detail": f"Invalid robot map list: {exc}"})
            return
        if name in map_names:
            self.send_json(
                409,
                {
                    "detail": f"Map {name} already exists on {robot['name']} "
                              "(not overwritten)",
                    "map_exists": True,
                },
            )
            return
        try:
            status, _headers, data = robot_request(
                robot, "PUT",
                "/api/v1/maps/" + quote(name, safe="/") + "/bundle",
                body=bundle,
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/gzip",
                },
                timeout=max(PROXY_TIMEOUT, 120),
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status not in (200, 201):
            code = status if 400 <= status < 500 else 502
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(code, {"detail": "Robot rejected map: " + detail})
            return
        try:
            saved = json.loads(data.decode("utf-8"))
        except Exception:
            saved = {"name": name, "hash": row["hash"]}
        self.send_json(
            200,
            {
                "ok": True,
                "map": {"name": name, "hash": row["hash"]},
                "robot": {"id": robot["id"], "name": robot["name"]},
                "result": saved,
            },
        )

    def list_library_missions(self) -> None:
        with db_connect() as conn:
            rows = conn.execute(
                "SELECT * FROM library_missions ORDER BY name"
            ).fetchall()
        self.send_json(
            200, {"missions": [public_library_mission(row) for row in rows]}
        )

    def get_library_mission(self, name: str) -> None:
        with db_connect() as conn:
            row = conn.execute(
                "SELECT * FROM library_missions WHERE name = ?", (name,)
            ).fetchone()
        if not row:
            self.send_json(404, {"detail": "Mission not found"})
            return
        self.send_json(200, public_library_mission(row, include_waypoints=True))

    def delete_library_mission(self, name: str) -> None:
        with db_connect() as conn:
            cur = conn.execute(
                "DELETE FROM library_missions WHERE name = ?", (name,)
            )
            conn.commit()
        if cur.rowcount == 0:
            self.send_json(404, {"detail": "Mission not found"})
            return
        self.send_json(200, {"ok": True})

    def pull_library_missions(self, robot_id: int) -> None:
        with db_connect() as conn:
            robot = conn.execute(
                "SELECT * FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return
        try:
            status, _headers, data = robot_request(
                robot, "GET", "/api/v1/missions",
                headers={"Accept": "application/json"},
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status != 200:
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(502, {"detail": "Robot missions failed: " + detail})
            return
        try:
            payload = json.loads(data.decode("utf-8"))
            missions = payload.get("missions")
            if not isinstance(missions, list):
                raise ValueError("missions list missing")
        except Exception as exc:
            self.send_json(502, {"detail": f"Invalid robot mission list: {exc}"})
            return
        added = updated = unchanged = 0
        now = time.time()
        with db_connect() as conn:
            for item in missions:
                if not isinstance(item, dict):
                    continue
                name = item.get("name")
                map_name = item.get("map")
                if not isinstance(name, str) or not LIB_NAME_RE.fullmatch(name):
                    continue
                if not isinstance(map_name, str) or not map_name.strip():
                    continue
                try:
                    waypoints = clean_waypoints(item.get("waypoints"))
                except ValueError:
                    continue
                digest = mission_hash(name, map_name, waypoints)
                old = conn.execute(
                    "SELECT hash, map_name FROM library_missions WHERE name = ?",
                    (name,),
                ).fetchone()
                if old and old["hash"] == digest and old["map_name"] == map_name:
                    unchanged += 1
                    continue
                waypoints_json = json.dumps(waypoints, separators=(",", ":"))
                if old:
                    conn.execute(
                        "UPDATE library_missions SET map_name = ?, waypoints_json = ?, hash = ?, source_robot_id = ?, source_robot_name = ?, updated_at = ? WHERE name = ?",
                        (map_name, waypoints_json, digest, robot["id"], robot["name"], now, name),
                    )
                    updated += 1
                else:
                    conn.execute(
                        "INSERT INTO library_missions (name, map_name, waypoints_json, hash, source_robot_id, source_robot_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (name, map_name, waypoints_json, digest, robot["id"], robot["name"], now, now),
                    )
                    added += 1
            conn.commit()
            rows = conn.execute(
                "SELECT * FROM library_missions ORDER BY name"
            ).fetchall()
        self.send_json(
            200,
            {
                "robot": {"id": robot["id"], "name": robot["name"]},
                "added": added,
                "updated": updated,
                "unchanged": unchanged,
                "missions": [public_library_mission(row) for row in rows],
            },
        )

    def push_library_mission(self, name: str, robot_id: int) -> None:
        with db_connect() as conn:
            mission = conn.execute(
                "SELECT * FROM library_missions WHERE name = ?", (name,)
            ).fetchone()
            robot = conn.execute(
                "SELECT * FROM robots WHERE id = ?", (robot_id,)
            ).fetchone()
        if not mission:
            self.send_json(404, {"detail": "Mission not found"})
            return
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return
        try:
            waypoints = clean_waypoints(json.loads(mission["waypoints_json"] or "[]"))
        except Exception as exc:
            self.send_json(500, {"detail": f"Invalid stored mission: {exc}"})
            return
        try:
            status, _headers, data = robot_request(
                robot, "GET", "/api/v1/maps",
                headers={"Accept": "application/json"},
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status != 200:
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(502, {"detail": "Robot maps failed: " + detail})
            return
        try:
            maps = json.loads(data.decode("utf-8")).get("maps", [])
            map_names = {
                item.get("name") for item in maps if isinstance(item, dict)
            }
        except Exception as exc:
            self.send_json(502, {"detail": f"Invalid robot map list: {exc}"})
            return
        if mission["map_name"] not in map_names:
            self.send_json(
                409,
                {
                    "detail": f"Map {mission['map_name']} is not on {robot['name']}; "
                              "push the map first (map sync not implemented yet)",
                    "map_missing": True,
                },
            )
            return
        body = json.dumps(
            {"map": mission["map_name"], "waypoints": waypoints}
        ).encode("utf-8")
        try:
            status, _headers, data = robot_request(
                robot, "PUT", "/api/v1/missions/" + quote(name, safe=""),
                body=body,
                headers={"Accept": "application/json", "Content-Type": "application/json"},
            )
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return
        if status not in (200, 201):
            code = status if 400 <= status < 500 else 502
            detail = json_detail(data, f"HTTP {status}")
            self.send_json(code, {"detail": "Robot rejected mission: " + detail})
            return
        try:
            saved = json.loads(data.decode("utf-8"))
        except Exception:
            saved = {"name": name, "map": mission["map_name"], "waypoints": waypoints}
        self.send_json(
            200,
            {
                "ok": True,
                "mission": saved,
                "robot": {"id": robot["id"], "name": robot["name"]},
            },
        )

    def proxy_robot(self, robot_id: int, method: str, rest: str, query: str) -> None:
        with db_connect() as conn:
            robot = conn.execute("SELECT * FROM robots WHERE id = ?", (robot_id,)).fetchone()
        if not robot:
            self.send_json(404, {"detail": "Robot not found"})
            return

        parts = [p for p in rest.split("/") if p]
        if any(p == ".." for p in parts):
            self.send_json(400, {"detail": "Invalid path"})
            return
        target = robot["base_url"].rstrip("/")
        if rest:
            target += "/" + rest.lstrip("/")
        if query:
            target += "?" + query

        body = None
        if method in ("POST", "PUT", "PATCH", "DELETE"):
            try:
                length = int(self.headers.get("Content-Length", "0") or 0)
            except ValueError:
                length = 0
            if length < 0 or length > MAX_BODY:
                self.send_json(413, {"detail": "Request body too large"})
                return
            body = self.rfile.read(length) if length else None

        req_headers: dict[str, str] = {}
        for header in ("Accept", "Content-Type", "If-None-Match"):
            if self.headers.get(header):
                req_headers[header] = self.headers[header]
        auth = auth_header(
            robot["auth_type"], robot["username"], robot["password"], robot["token"]
        )
        if auth:
            req_headers["Authorization"] = auth

        request = urllib.request.Request(
            target, data=body, headers=req_headers, method="GET" if method == "HEAD" else method
        )
        try:
            with urllib.request.urlopen(request, timeout=PROXY_TIMEOUT) as resp:
                status = resp.status
                data = resp.read()
                content_type = resp.headers.get("Content-Type") or "application/octet-stream"
                etag = resp.headers.get("ETag")
        except urllib.error.HTTPError as exc:
            status = exc.code
            try:
                data = exc.read()
            except Exception:
                data = b""
            content_type = exc.headers.get("Content-Type") or "application/json"
            etag = exc.headers.get("ETag")
        except Exception as exc:
            self.send_json(502, {"detail": f"Robot unreachable: {exc}"})
            return

        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if etag:
            self.send_header("ETag", etag)
        self.end_headers()
        if method != "HEAD":
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

    do_GET = handle_any
    do_HEAD = handle_any
    do_POST = handle_any
    do_PUT = handle_any
    do_DELETE = handle_any
    do_PATCH = handle_any


def main() -> None:
    init_db()
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer((HOST, PORT), GatewayHandler)
    print(f"navui-gateway listening on {HOST}:{PORT} db={DB_PATH}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
