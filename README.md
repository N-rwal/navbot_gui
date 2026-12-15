# navui

Static web UI for the navbot navigation agent (maps, mapping, goals, missions).
Built as static assets and served by nginx on the `navui` CT (10.10.0.50),
which proxies `/api/` to the robot agent.

## Development

```bash
npm install
npm run dev        # Vite dev server, proxies /api to 10.10.0.75:8080
npm run typecheck
npm run build      # type-check + emit static dist/
```

Override the dev API target with `NAVUI_API_TARGET=http://host:8080 npm run dev`.

## Run locally with Docker

The image builds the static UI and serves it with nginx, proxying `/api/` to a
robot agent reachable from the container (LAN/VPN):

```bash
NAVBOT_AGENT_URL=http://10.10.0.75:8080 docker compose up -d --build
# UI: http://localhost:8088  (change host port with NAVUI_PORT=...)
```

The default `NAVBOT_AGENT_URL` is `http://10.10.0.75:8080`; point it at any
robot agent, e.g. `http://192.168.123.170:8080`. The browser only needs access
to the local UI port; the container proxies to the robot on the LAN.

## Deploy

Production nginx serves `/var/www/navui` as the web root. Publish the contents of
`dist/` there (hashed JS/CSS plus `index.html`). Heavy builds can run on the
`kernel-builder` CT 114; the `navui` CT 120 is small.

## Layout

- `src/main.ts` — boot, polling loop, render, event wiring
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
