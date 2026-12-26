# Test plan and measured coverage

## Run

```sh
npm install
npx playwright install chromium
npm run check
npm run test:unit
npm run test:e2e
npm run build
```

Or run the full gate at once with `npm run verify`.

The Playwright suite starts both a development Worker (`http://127.0.0.1:5187`) and a production preview (`http://127.0.0.1:4187`). If Chromium is already installed elsewhere, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable path.

## Automated unit cases (100% coverage enforced)

Vitest enforces **100% statements, branches, functions, and lines** across `src/lib/**/*.ts` in `vitest.config.ts`. All **11 suites (66 tests)** cover:

- `tests/unit/board.test.ts` — Token presets (`paper`, `sage`, `slate`), v3 board/instance/pin/reply/targetPath validators, legacy v2→v3 and v1→v3 migrations with clamping and deduplication, and corrupt-input fallback.
- `tests/unit/protocol.test.ts` — All 12 v3 operations (`add-instance`, `upgrade-instance`, `remove-instance`, `move-instance`, `resize-instance`, `set-token`, `add-pin`, `reply-pin`, `resolve-pin`, `reattach-pin`, `record-findings`, `reset`), immutable updates, idempotency, replay ordering, authoritative actor stamping, immutable bundle URL enforcement, and `isPresencePayload`.
- `tests/unit/permissions.test.ts` — `owner`, `editor`, `commenter`, and `viewer` roles, board-override precedence, `canPublishPackages`, `canCreateShareLinks`, full 4×12 operation matrix, and last-owner protection.
- `tests/unit/auth.test.ts` — HMAC-SHA256 session tokens, constant-time verification, cookie/Bearer/query extraction, dev gate, signing-secret resolution, seeded user lookup, and `readAuth0Settings`.
- `tests/unit/presence.test.ts` — Presence TTL creation, pointer throttling with selection-change bypass, upsert/removal, and expiry pruning.
- `tests/unit/unsent-buffer.test.ts` — Scoped per-`(boardId, userId)` `localStorage` temporary buffer resilience, deduplication, `MAX_UNSENT_OPS` capping, removal, and clearing.
- `tests/unit/registry.test.ts` — Package name/semver/custom-element-tag/immutable-URL validation, strict semver range compatibility, SHA-256 content integrity, all 12 publication checks (Solid compat, design-system compat, allowlisted deps, unsafe globals, mount contract + critique IDs, unmount, overlays, focus, keyboard, viewport units, fonts/CSS properties, cleanup pairing), seeded manifests, and valid/rejected sample manifests.
- `tests/unit/checks.test.ts` — Color parsing (`#rgb`, `#rrggbb`, `rgb()`, `rgba()`), WCAG 2.1 luminance and contrast ratio math, all 5 check evaluators (`text-contrast`, `accessible-name`, `keyboard-focus`, `horizontal-overflow`, `token-deviation`), and `isCheckFinding`.
- `tests/unit/coordinates.test.ts` — Screen↔board↔artboard roundtrips across pan, zoom, scroll, and viewport offsets, zero-zoom guard, rect transforms, and `computePinAnchor` (anchored vs. fallback).
- `tests/unit/inspector.test.ts` — Recursive multi-level open Shadow Root target collection, `MAX_SHADOW_DEPTH` guard, `composedPath()` resolution to outer-to-inner `targetPath`, `findTargetInShadowTree` path-first lookup, and `evaluatePinAttachments`.
- `tests/unit/share.test.ts` — Share token validation, SHA-256 hashing, active/expired/revoked checks, and share URL generation.

## Automated browser cases (`tests/e2e/board.spec.ts`)

1. **v0.5 exit gate** — Unsafe package (`@craft/unsafe-widget@1.0.0`) is rejected (`422`), its bundle URL returns `403`, and direct HTTP `POST /operations` + direct WebSocket `add-instance` both return `403` / `PACKAGE_NOT_APPROVED`. Valid package (`@craft/welcome-card@1.1.0`) publishes (`201`, or `409` if already approved on repeat runs), serves with `Cache-Control: public, max-age=31536000, immutable`, and cannot be overwritten (`409 IMMUTABLE_PACKAGE`). Nested open Shadow Root inspection (`card › status-pill › pill-label`) works. Pin markers stay aligned (`< 8px`) with target bounding boxes across **resize, zoom (`120%`), pan (`Space` + drag), and scroll**. All 5 automated checks run and persist across refresh. Upgrading `1.0.0` → `2.0.0` flags the `eyebrow` pin `Needs reattachment`; reattaching to `badge` clears it. Server-enforced share links open in an unauthenticated browser context with persisted pins and findings, survive refresh, reject direct guest HTTP edits with `403`, and return `401` after revocation.
2. **Two-user collaboration & reconnect** — Ada (owner) and Grace (editor) collaborate (reset, width, Shadow DOM overlay persisting across token switch, `slate` style, inspect, pin, reply, resolve), clear `localStorage` and reload independently from SQLite, disconnect/reconnect via `routeWebSocket` with queued unsent-edit buffer flush, and converge on the same durable state.
3. **Transient presence** — Peer cursor and nested `#pill-label` selection badge appear in the collaborator tab and clear on disconnect.
4. **Server-side permission matrix** — Viewer UI disabled and rejected on direct HTTP (even with forged `x-craft-user-id: user-ada`) and WebSocket (`FORBIDDEN`). Commenter rejected on `POST /api/packages` (`403`) and `resize-instance` (`403`), allowed `add-pin` with authoritative actor stamping. Non-owner rejected on `PUT /members` (`403`); last-owner demotion rejected (`400`).
5. **Protocol hardening & production gate** — Unauthenticated `401`, invalid board ID `400`, duplicate `op.id` dedupe, invalid schema `400`, oversized payload `413` (`>32 KB`), invalid `?since=-1` `400`, ordered replay (`GET /operations?since=0`), WS `snapshot`/`replay`/`ping`/`pong`/`INVALID_JSON`, and production preview (`http://127.0.0.1:4187`) returning `401` for board, dev auth, and package endpoints.

## Remaining release gates (post-v0.5 / toward v1.0)

- Connect Auth0 Authorization Code + PKCE and Worker-side JWKS access-token verification (replacing the dev-only seeded session endpoint for deployed hosts).
- Run real headless-browser execution/memory-budget tests (for hanging loops and leaks) as part of the CI publication worker before untrusted team code is admitted.
- Rehearse staging migration, operational load/recovery tests, and cross-browser runs (Firefox and WebKit in addition to Chromium).
- Note: the enforced 100% coverage metric applies strictly to `src/lib/**/*.ts`. UI, Worker routing, Durable Object lifecycle/alarms, and runtime custom elements are exercised by the Playwright E2E suite.
