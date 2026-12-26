# Craft & Critique work plan

## Current milestone: `feat(v0.5)` — Review beta

**Goal:** deliver the versioned component manifest & immutable publication registry, recursive open Shadow Root inspection with reattachment, transform-aware coordinate alignment across pan/zoom/scroll/resize, automated checks with persisted findings, and server-enforced revocable read-only share links.

**Status (verified locally):** implemented and passing `npm run verify` — **11 unit test suites (66 tests, 100% statements/branches/functions/lines across all 12 `src/lib/**/*.ts` modules)**, **5 Playwright E2E tests** (including the full v0.5 exit gate), strict TypeScript checking, and the production Cloudflare Workers build.

### Delivered scope

| Workstream | Implemented behavior | Acceptance evidence |
| --- | --- | --- |
| Manifest & publication registry | SQLite `ComponentRegistry` DO, 12 publication checks (Solid/DS compat, allowlisted deps, unsafe globals, mount/unmount, overlays, focus, keyboard, viewport units, fonts/CSS properties, cleanup), SHA-256 integrity, `409` immutability & tag-conflict guards | `registry.test.ts` + E2E rejection (`422`), bundle `403`, HTTP/WS mount refusal (`PACKAGE_NOT_APPROVED`), and `409` immutability |
| Immutable bundles & upgrades | Dynamic ESM loading from `/api/packages/<pkg>/<version>/bundle.js` with `immutable` caching, side-by-side `1.0.0` / `2.0.0` rendering, exact version recorded per instance | E2E place/upgrade flow + cache-control header assertions |
| Nested Shadow DOM & reattachment | Recursive open Shadow Root target walker (`MAX_SHADOW_DEPTH = 16`), hierarchical `targetPath` from `composedPath()`, missing-target flagging on upgrades, and interactive reattachment | `inspector.test.ts` + E2E `card › status-pill › pill-label` inspection and `eyebrow` → `badge` reattachment |
| Coordinate transforms | Screen ↔ board ↔ artboard math matching `scale(zoom) translate(panX, panY)`, Space+drag pan (yielding to inputs/buttons/artboards), zoom, scroll, and ResizeObserver updates | `coordinates.test.ts` + E2E `< 8px` pin alignment across resize, zoom (`120%`), pan, and scroll |
| Checks & persisted findings | WCAG 2.1 `text-contrast`, `accessible-name`, `keyboard-focus`, `horizontal-overflow`, and `token-deviation` evaluators persisted via `record-findings` with version, width, theme, state, target, measured, and rule | `checks.test.ts` + E2E Checks tab persisting findings across refresh and share links |
| Server-enforced share links | SHA-256-hashed, expiring, revocable `share_links` table in `BoardRoom`; anonymous read-only HTTP/WS access (`role = "viewer"`, no member email leak); immediate `401` and socket close on revoke | `share.test.ts` + E2E incognito share load, refresh, `403` guest edit refusal, and `401` after revocation |
| v0.2 collaboration foundations | Versioned v3 schemas + v1/v2 auto-migration, `owner`/`editor`/`commenter`/`viewer` enforcement, revision replay, `localStorage` temporary unsent-edit buffer, transient cursor & selection presence with 15s expiry | All v0.2 unit & E2E suites updated and passing |

### Release gates still open toward v1.0

1. **Auth0 production identity:** replace dev-only seeded sessions with Auth0 Authorization Code + PKCE and Worker-side JWKS token verification mapping Auth0 subjects to workspace membership.
2. **Prepublication browser sandbox runner:** execute submitted packages in a controlled CI browser session with CPU/memory budgets and mount/unmount leak detection (supplementing v0.5's static/contract checks).
3. **Staging migration rehearsal & rollback:** rehearse v0.1/v0.2 → v0.5 schema upgrades against backed-up staging Durable Object rooms.
4. **Operational & cross-browser pass:** run long-disconnect, concurrent-edit, DO restart, and dense-board load tests, plus Firefox and WebKit Playwright coverage alongside Chromium.

See [README.md](./README.md) for current architecture and endpoints, and [TESTING.md](./TESTING.md) for the full test matrix.
