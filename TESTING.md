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

Vitest enforces **100% statements, branches, functions, and lines** across `src/lib/**/*.ts` in `vitest.config.ts`. All six suites (39 tests) cover:

- `tests/unit/board.test.ts` — Token presets (`paper`, `sage`, `slate`), v2 board/instance/pin/reply creation and validation, reply/length bounds, cloning of valid v2 boards, safe migration and clamping from legacy v1 boards, and fallback on corrupt data.
- `tests/unit/protocol.test.ts` — Immutable `applyOperation` for all 7 v2 op types (`move-instance`, `resize-instance`, `set-token`, `add-pin`, `reply-pin`, `resolve-pin`, `reset`), multi-instance isolation, idempotent pins and replies, `applyReplay` ordering/filtering, `stampOperationActor` anti-spoofing, `isOperation`, and `isPresencePayload`.
- `tests/unit/permissions.test.ts` — `owner`, `editor`, `commenter`, and `viewer` role validation, board-override precedence over workspace role, capability helpers, full role × operation matrix, and last-owner protection.
- `tests/unit/auth.test.ts` — HMAC-SHA256 session token signing and constant-time verification (valid, null, malformed, tampered, wrong-secret, length mismatch, expired, non-JSON/incomplete payloads), cookie parsing (including malformed percent-encoding), Bearer/cookie/query token extraction, cookie serialization/clearing, local-dev gate, signing-secret resolution, seeded user lookup, and `readAuth0Settings`.
- `tests/unit/presence.test.ts` — Presence entry creation with default/custom TTL, throttling with selection-change bypass, upsert/removal, and expiry pruning with next-expiry calculation.
- `tests/unit/unsent-buffer.test.ts` — Per-board/per-user keys, null and throwing `Storage` resilience, corrupt JSON / non-array filtering, deduplication by op ID, `MAX_UNSENT_OPS` capping, removal, and clearing.

## Automated browser cases (`tests/e2e/board.spec.ts`)

- **Two-user collaboration, independent refresh, disconnect/reconnect, and durable recovery** — Ada (owner) and Grace (editor) sign in, sync reset, width, token presets (`slate` computed style verified inside Shadow Root while keeping overlay mounted), drag placement, Shadow DOM element inspection, critique pin, reply, and resolve. Both clear `localStorage` and reload independently to verify SQLite is the source of truth. Grace's WebSocket is dropped via `page.routeWebSocket`; Ada edits width online while Grace queues a `sage` token switch into the temporary `localStorage` unsent buffer (`1 unsent` badge). On reconnect, Grace loads snapshot/replay, flushes her buffered edit, and both converge on the exact same durable state. Read-only `?review=1` disables editing while displaying saved threads.
- **Transient presence and disconnect cleanup** — Cursor movement and Shadow DOM `#heading` selection appear in the peer browser with user name and `#heading` badge, and disappear when the peer closes.
- **Server-side permission enforcement** — Maya (viewer) sees disabled UI controls and receives `403` on direct HTTP `POST /operations` (including forged `x-craft-user-id: user-ada` header) and `FORBIDDEN` over direct WebSocket `operation` frames without changing room revision. Linus (commenter) receives `403` on `resize-instance` and `200` on `add-pin` with authoritative actor stamping (`user-linus` / `Linus Torvalds`). Non-owners receive `403` on `PUT /members`; owners cannot demote the last owner (`400`), can promote Maya to `editor` (allowing edits), and can remove the override.
- **Validation, deduplication, replay, and production gate** — Unauthenticated access returns `401`; invalid board IDs return `400`; duplicate `op.id` returns `duplicate: true` without incrementing revision; invalid schemas return `400`; oversized payloads (`>16 KB`) return `413`; invalid `?since=-1` returns `400`; `GET /operations?since=0` returns ordered ops with `truncated: false`; WebSocket handles `snapshot`, `replay`, `ping`/`pong`, and malformed JSON errors; production preview (`http://127.0.0.1:4187`) returns `401` for both board data and dev auth endpoints.

## Remaining release gates (post-v0.2)

- Connect Auth0 OAuth/PKCE login and server-side JWKS access-token verification (replacing the dev-only seeded session endpoint for deployed hosts).
- Enforce server-side expiring share links / viewer roles on `?review=1`.
- Add the approved component registry, publication execution/memory gates, side-by-side package versions, and automated accessibility/layout checks.
- Note: the enforced 100% coverage metric applies strictly to `src/lib/**/*.ts`. UI rendering, Worker routing, Durable Object lifecycle/alarms, and custom element code are exercised by Playwright E2E tests.
