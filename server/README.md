# server/

The real backend is **not** reimplemented here — it ships as the original bundle:

```
vendor/server-main.cjs    the shipped 18.9 MB esbuild bundle (byte-identical)
vendor/server-shim.cjs    V8 compile-cache shim, mirroring the original resources/server.cjs
```

`scripts/fetch-vendor.mjs` produces both from an installed Kitsune directory.
At runtime `electron/backend.ts` launches them exactly the way the shipped product does:

```
ELECTRON_RUN_AS_NODE=1 <electron.exe> vendor/server-shim.cjs serve --port <N> --no-open
```

with `JAY_HOME`, `JAY_CONFIG`, `JAY_SECRET_KEY`, `JAY_WEB_DIST`, `JAY_LITE_PORTABLE=1`.

Facts recovered about this backend (see `_re/findings/10-server-http.md` and
`11-server-core.md`):

- Hono-style fetch app on `node:http`; binds `127.0.0.1` + `::1` (LAN listener only when asked)
- `GET /api/health` is the only unauthenticated endpoint; everything else needs the token in
  `<JAY_HOME>/run/local-<port>.token` via `?token=`, `x-jay-token` or `Authorization: Bearer`
- one WebSocket at `/ws` with 744 inbound frame types (`{type: ...}`)
- persistence is plain files under `JAY_HOME` (no business database)
- agent CLIs are spawned per turn, and each one gets a loopback reverse proxy for its model calls

If you need a TypeScript façade over it, add endpoints in `electron/backend.ts` rather than
patching the bundle.
