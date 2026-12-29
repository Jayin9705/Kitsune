# server/

Local TypeScript extension modules bundled into `vendor/worklog.cjs` (and staged into `dist-server/worklog.cjs`) by `scripts/build-server.mjs`:

- `worklog.ts` — Work Log storage, HTTP routes, and lifecycle mounting (`mountWorklog`)
- `model-share.ts` — Local model/provider sharing endpoints
- `agent-dispatch.ts` / `agent-dispatch-*.ts` — Multi-agent dispatch, policy prompts, and background job tracking
- `plugin-panels.ts` — Local plugin panel bridge and discovery
- `swarm-command.ts` — Local `/swarm` orchestration command handlers

## Local Runtime Layout

The core local backend bundle is staged outside Git under `vendor/` (populated via `npm run fetch:vendor` from a local Kitsune portable package or GitHub Releases) and mirrored into `dist-server/` during `npm run build:server`:

```text
vendor/server-main.cjs    local Node backend runtime bundle
vendor/server-shim.cjs    V8 compile-cache + native NODE_PATH + portable defaults shim
vendor/worklog.cjs        esbuild CJS bundle built from server/worklog.ts
```

At runtime, `electron/backend.ts` launches the local backend in Node mode:

```text
ELECTRON_RUN_AS_NODE=1 <electron.exe> vendor/server-shim.cjs serve --port <N> --no-open
```

with `JAY_HOME`, `JAY_CONFIG`, `JAY_SECRET_KEY`, `JAY_WEB_DIST`, and `JAY_LITE_PORTABLE=1`.

## Runtime Architecture Notes

- Local `node:http` server bound to loopback (`127.0.0.1` / `::1`)
- `GET /api/health` is the only unauthenticated endpoint; all other HTTP/WS routes require the per-port token from `<JAY_HOME>/run/local-<port>.token` (`?token=`, `x-jay-token`, or `Authorization: Bearer`)
- Local WebSocket endpoint at `/ws` for workbench state and turn streaming
- Plain-file persistence under `JAY_HOME` (`.kitsune-data/home`) with no external database
- Local agent CLIs run per turn through a loopback reverse proxy for model traffic

Add new local HTTP routes or capabilities in `server/*.ts` (mounted via `worklog.cjs`) or in `electron/backend.ts`.
