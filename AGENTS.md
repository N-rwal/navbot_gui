# AGENTS.md

Personal navbot/drone frontend (`navui`): static Vite + TypeScript SPA served by
nginx on PVE CT 120 `navui` (`10.10.0.50`).

## Repo / build

- Local repo: `/home/weis/work/navui`, origin `git@github.com:N-rwal/navbot_gui.git`,
  branch `main`.
- No Node on skywarp by default; build with Docker:
  `docker run --rm -v "$PWD":/app -w /app node:22 sh -c 'npm ci && npm run build'`
  (`npm run typecheck` is part of `build`; output `dist/`).
- Stack: vanilla TS modules, no framework; `src/main.ts` boots, polls
  `/api/v1/status` every 500 ms and renders the map/actions.
- API URLs go through `src/api.ts` (`apiUrl`/`setApiBase`); never hardcode
  `/api` in new call sites. Fleet config/auth lives server-side in
  `server/navui_gateway.py` + SQLite (`/var/lib/navui/navui.db` on the CT); the
  browser keeps only the active robot id and talks to
  `/api/v1/robots/<id>/proxy/...`. Picker admin calls (`/api/v1/robots`
  GET/POST/PUT/DELETE) are same-origin in `src/robots.ts`.
- State is in `src/state.ts`; drawers are `maps.ts`, `missions.ts`, `system.ts`,
  `library.ts`, `cameras.ts`; player/selection in `camera.ts`; rendering/edit
  helpers in `view.ts`/`editor.ts`. `layoutMapStage` now owns zoom/pan
  (`state.mapView`); `editor.ts` pans on drag when not editing/placing and zooms
  on wheel via `zoomMapAt`. Library gateway calls are `/api/v1/library/...`
  (not under the active-robot proxy); camera admin calls are
  `/api/v1/robots/<id>/cameras...`; robot missions/maps for source/presence
  checks go through the proxy via `getJSON`.

## Local Docker / dev

- `docker compose up -d --build` serves the UI on `:8088` with a `gateway`
  service (`python:3.13-slim`, repo `server/` mounted, SQLite in `navui-data`
  volume), nginx proxying `/api/` to `gateway:8090`; `NAVUI_PORT` overrides the
  host port. `docker compose down -v` resets the local DB.
- Bare dev: `NAVUI_DB=/tmp/navui-dev.db python3 server/navui_gateway.py` and
  `npm run dev` (Vite proxies `/api` to `127.0.0.1:8090` unless `NAVUI_API_TARGET`).

## Deploy

- CT 120: root fs small; `/var/www/navui` is the live nginx root. Upload a tar of
  `dist/` via PVE (`pct push 120 ...`), extract to a temp dir, back up the old
  `/var/www/navui`, swap. Nginx: `/etc/nginx/sites-available/navui`
  (symlinked in `sites-enabled`); `nginx -t && systemctl reload nginx`.
- CT nginx proxies `/api/` to the local gateway `127.0.0.1:8090`; `/cam/` goes
  to local go2rtc `127.0.0.1:1984`. Gateway: `/opt/navui-gateway/navui_gateway.py`,
  systemd `navui-gateway.service`, SQLite `/var/lib/navui/navui.db` (config via
  env `NAVUI_DB/NAVUI_HOST/NAVUI_PORT`). The DB is seeded with `drone`
  (`http://rpi5.home.arpa:8080`) and `radxa` (`http://radxa-cubie-a7s.home.arpa:8080`
  with Basic creds stored server-side); agent auth/CORS no longer matter to the
  browser. Library: `library_maps` + content-addressed blobs under
  `/var/lib/navui/blobs/maps/<hash>.tar.gz` (pull bundles from robot via
  `GET /api/v1/maps/<name>/bundle`, push via PUT only if map absent) and
  `library_missions` (pull/push; push requires bound map on target). Map delete
  refuses if library missions use it. Robot map bundle endpoints live in
  `navbot_docker` `core/agent` + core/scripts/navbot-moded.py. Robot CRUD goes
  through the proxy.
- Cameras: `robot_cameras` table (robot_id, name, url) on the gateway; URLs are
  server-side only. Gateway registers `navui_cam_<id>` in go2rtc dynamically via
  `NAVUI_GO2RTC_URL` (lazy on camera list; PUT adds, DELETE `?src=<stream>`
  removes — ignore go2rtc 400 when its config is read-only). CT `/etc/go2rtc`
  has no static camera stream now; local compose points gateway at
  `http://camera:1984`.
- Do not commit/deploy unrelated dirty work without checking; the working tree
  often has WIP (e.g. system drawer).
- Gateway deploy: push `server/navui_gateway.py` to
  `/opt/navui-gateway/navui_gateway.py`, `systemctl restart navui-gateway`;
  SQLite is created/migrated at startup and kept in `/var/lib/navui` (`navui` user).
  Robot credentials are never returned by the API; only `auth: true/false`.
