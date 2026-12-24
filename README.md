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

The compose stack also starts a `camera` service (go2rtc) for the live video
panel. Set `NAVBOT_CAMERA_URL` (e.g. in `.env`, see `.env.example`) to the
camera RTSP URL; it is proxied through the UI at `/cam/` and uses the MSE
player (`/cam/stream.html?src=camera&mode=mse`). The toggle in the map actions
hides/shows the panel and remembers the choice per browser; the panel is
hidden by default (go2rtc only opens the RTSP connection while a viewer has it
shown, and drops it when the last viewer disconnects).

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

## Library (central missions)

The **Library** drawer shows missions stored in the gateway SQLite
(`library_missions`: name, bound map, waypoints, hash, source robot, timestamps).
**Pull from <robot>** imports/updates all missions from the active robot into the
library (idempotent by content hash). **Push** writes a stored mission to the
active robot via `PUT /api/v1/missions/<name>`; it is refused if the mission's
bound map is not present on that robot (`map_missing`). Mission list/push use
the existing robot API, so no robot changes are needed. Maps are not synced to
the central store yet (stay robot-local); map bundle sync is the next step.
Gateway endpoints: `GET /api/v1/library/missions`, `GET/DELETE
/api/v1/library/missions/<name>`, `POST /api/v1/library/missions/pull/<robot-id>`,
`POST /api/v1/library/missions/<name>/push/<robot-id>`.

## Deploy

Production nginx serves `/var/www/navui` and proxies `/api/` to the gateway on
`127.0.0.1:8090` (`server/navui_gateway.py`, systemd unit
`server/navui-gateway.service`, stdlib Python + sqlite3, DB under
`/var/lib/navui/`). Publish the contents of `dist/` to `/var/www/navui` (hashed
JS/CSS plus `index.html`). Heavy builds can run elsewhere; CT 120 is small. On
CT 120, `/cam/` is proxied to a local go2rtc systemd service (`127.0.0.1:1984`)
whose camera RTSP URL lives in root/go2rtc-readable `/etc/go2rtc/go2rtc.yaml`.

Local Docker (`docker compose up -d --build`) runs the same gateway service
with SQLite in the `navui-data` named volume; the repo `server/` directory is
mounted read-only into the `python:3.13-slim` container.

## Layout

- `src/main.ts` — boot, polling loop, render, event wiring
- `src/robots.ts` — gateway robot list/editor, picker, proxy base selection
- `src/library.ts` — central mission library drawer (pull/push/remove)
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
- `server/navui_gateway.py` — SQLite robot registry + per-robot API proxy (stdlib)
- `server/navui-gateway.service` — systemd unit for the CT 120 gateway
