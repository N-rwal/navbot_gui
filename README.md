# navui

Static web UI for the navbot navigation agent (maps, mapping, goals, missions).
Built as static assets and served by nginx on the `navui` CT (10.10.0.50),
which proxies `/api/` to the fleet gateway (`server/navui_gateway.py`).

## Development

```bash
npm install
# in another terminal: run the gateway locally (stdlib Python, no deps)
NAVUI_DB=/tmp/navui-dev.db python3 server/navui_gateway.py
npm run dev        # Vite dev server, proxies /api to 127.0.0.1:8090
npm run typecheck
npm run build      # type-check + emit static dist/
```

Override the dev gateway target with `NAVUI_API_TARGET=http://host:8090 npm run dev`.

## Run locally with Docker

The stack builds the static UI, runs the Python gateway (`gateway` service,
SQLite persisted in the `navui-data` volume) and nginx proxies `/api/` to it.
The browser only needs access to the local UI port; the gateway reaches robots
on the LAN (use LAN IPs or hostnames resolvable from the container):

```bash
docker compose up -d --build
# UI: http://localhost:8088  (change host port with NAVUI_PORT=...)
```

Robots are managed from the UI's **ROBOT ▾** picker; credentials stay in the
gateway DB. `docker compose down -v` resets the local robot DB.

The compose stack also starts a `camera` service (go2rtc) for live video.
Cameras are managed per robot in the **Cameras** drawer (see below); the
gateway registers each camera as a dynamic go2rtc stream `navui_cam_<id>` on
demand (`NAVUI_GO2RTC_URL`, default `http://camera:1984` in compose) and the
UI plays `/cam/stream.html?src=navui_cam_<id>&mode=mse` through the `/cam/`
proxy. `NAVBOT_CAMERA_URL` in `.env` is now only an optional legacy static
`camera` stream and is unused by the UI. The camera panel opens on **Show
camera** / **Watch**, remembers visibility per browser, and only connects while
shown.

## Multiple robots / gateway

The header robot name is a button. The robot list and credentials live server-side
in the navui gateway SQLite DB (`NAVUI_DB`, default `/var/lib/navui/navui.db`);
the browser only stores the active robot id in `localStorage`. The picker shows
`GET /api/v1/robots` (sanitized), adds/edits via `POST/PUT /api/v1/robots`, removes
via `DELETE`, and all robot calls go through same-origin
`/api/v1/robots/<id>/proxy/<path>` where the gateway injects stored Basic/Bearer
auth. Adding/editing tests `/api/v1/status` server-side; 401/403 reveals the
optional username/password/token fields (blank on edit keeps existing creds).
Addresses accept raw IPs, LAN hostnames (`http://rpi5.home.arpa:8080`) or full
URLs; bare host gets `:8080`. If DHCP changes an address, click Connect and edit
the prefilled form. Agents no longer need CORS for browser access.

## Cameras (per robot)

The **Cameras** drawer manages cameras for the active robot: add/edit name +
stream URL (`rtsp://`, `rtsps://`, `http://`, `https://`), **Watch** (selects
the camera and opens the existing MSE player), or delete. URLs are stored in
the gateway SQLite `robot_cameras` table and never returned to the browser
(`GET/POST /api/v1/robots/<id>/cameras`, `PUT/DELETE
/api/v1/robots/<id>/cameras/<camera-id>`); only `id`, `name`, `stream` and
`stream_ready` are exposed. The selected camera is remembered per robot in
`localStorage`; robots with no camera show a disabled **No camera** toggle.
The old hardcoded go2rtc `camera` stream was migrated into Radxa's camera list.

## Library (central maps + missions)

The **Library** drawer has **Maps** and **Missions** sections stored in the gateway
SQLite + blob store:

- **Pull from <robot>** pulls maps then missions from the active robot.
  Maps are stored as deterministic `tar.gz` bundles (manifest + yaml + image +
  optional RTAB-Map `.db`) content-addressed under `NAVUI_BLOBS_DIR/maps/<hash>.tar.gz`
  (`library_maps` row: name, hash, source robot, size, dims/meta, has_db).
  Repeat pulls are idempotent by hash.
- **Maps → Push** imports a stored map onto the active robot via
  `PUT /api/v1/maps/<name>/bundle` only when that map is missing (never
  overwrites an existing map); **Remove** refuses while library missions reference it.
- **Missions → Push** writes the stored mission via existing
  `PUT /api/v1/missions/<name>` and refuses if the bound map is not on that robot
  (`map_missing`) — push the map first. Missions stay linked to their map name.
- Gateway endpoints: `GET /api/v1/library/maps`, `GET/DELETE
  /api/v1/library/maps/<name>`, `POST /api/v1/library/maps/pull/<robot-id>`,
  `POST /api/v1/library/maps/<name>/push/<robot-id>`; missions as before
  (`/api/v1/library/missions`, pull/push/delete).

Robot-side map bundle export/import lives in `core/agent` + `navbot-moded` in
`N-rwal/navbot_docker` (ready on both robots after commit `0f18567`).

## Map controls

Mouse wheel zooms around the cursor (0.75×–8×) and dragging the map pans while
nothing else is being placed/edited; map interactions (pose/waypoint/mission
editing) still take precedence. Opening the camera expands the page into a
wider map+camera layout instead of squishing the map.

## Deploy

Production nginx serves `/var/www/navui` and proxies `/api/` to the gateway on
`127.0.0.1:8090` (`server/navui_gateway.py`, systemd unit
`server/navui-gateway.service`, stdlib Python + sqlite3, DB under
`/var/lib/navui/`). Publish the contents of `dist/` to `/var/www/navui` (hashed
JS/CSS plus `index.html`). Heavy builds can run elsewhere; CT 120 is small. On
CT 120, `/cam/` is proxied to a local go2rtc systemd service (`127.0.0.1:1984`);
camera URLs live in the gateway DB and are registered dynamically (`/etc/go2rtc`
has no static camera stream).

Local Docker (`docker compose up -d --build`) runs the same gateway service
with SQLite in the `navui-data` named volume; the repo `server/` directory is
mounted read-only into the `python:3.13-slim` container.

## Layout

- `src/main.ts` — boot, polling loop, render, event wiring
- `src/robots.ts` — gateway robot list/editor, picker, proxy base selection
- `src/camera.ts` — per-robot camera list/selection, MSE player toggle, layout
- `src/cameras.ts` — Cameras drawer (add/edit/watch/delete per robot)
- `src/library.ts` — central map + mission library drawer (pull/push/remove)
- `src/api.ts` — typed fetch helpers and URL builders
- `src/types.ts` — agent status/map/mission payload types
- `src/state.ts` — shared app state and selectors
- `src/dom.ts` — small DOM/formatting helpers
- `src/view.ts` — map rendering/coordinate transforms/overlay/controls
- `src/maps.ts` — maps + mapping drawer and actions
- `src/missions.ts` — missions drawer, editor state, execution controls
- `src/goal.ts` — single-goal/pose actions
- `src/editor.ts` — map pointer interactions (placing, pose, mission waypoints)
- `src/style.css` — styles imported by Vite
- `server/navui_gateway.py` — SQLite fleet DB, robot/library/camera APIs, API proxy (stdlib)
- `server/navui-gateway.service` — systemd unit for the CT 120 gateway
