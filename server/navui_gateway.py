#!/usr/bin/env python3
"""navui fleet gateway: SQLite robot registry + per-robot API proxy (stdlib only)."""

from __future__ import annotations

import base64
import json
import os
import re
import sqlite3
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

DB_PATH = os.environ.get("NAVUI_DB", "/var/lib/navui/navui.db")
HOST = os.environ.get("NAVUI_HOST", "127.0.0.1")
PORT = int(os.environ.get("NAVUI_PORT", "8090"))
PROXY_TIMEOUT = float(os.environ.get("NAVUI_PROXY_TIMEOUT", "60"))
PROBE_TIMEOUT = float(os.environ.get("NAVUI_PROBE_TIMEOUT", "3"))
MAX_BODY = int(os.environ.get("NAVUI_MAX_BODY", str(16 * 1024 * 1024)))

PROXY_RE = re.compile(r"^/api/v1/robots/(\d+)/proxy(?:/(.*))?$")
ROBOT_RE = re.compile(r"^/api/v1/robots/(\d+)$")


def db_connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    if DB_PATH != ":memory:":
        Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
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
            cur = conn.execute("DELETE FROM robots WHERE id = ?", (robot_id,))
            conn.commit()
        if cur.rowcount == 0:
            self.send_json(404, {"detail": "Robot not found"})
            return
        self.send_json(200, {"ok": True})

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
