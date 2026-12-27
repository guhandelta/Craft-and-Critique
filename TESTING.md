# Test plan and measured coverage (v1.0)

## Run

```sh
npm install
npx playwright install chromium
npm run check
npm run test:unit
npm run test:e2e
npm run test:e2e:browsers
npm run test:recovery
npm run build
```

Or run the default CI gate at once with `npm run verify`.

The Playwright suite starts both a development Worker (`http://127.0.0.1:5187`) and a production preview (`http://127.0.0.1:4187`). Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, `PLAYWRIGHT_FIREFOX_EXECUTABLE`, or `PLAYWRIGHT_WEBKIT_EXECUTABLE` when using pre-installed binaries. On macOS, pass `.../webkit-2370/pw_run.sh` for cached WebKit so dynamic framework paths resolve cleanly. Locally cached `firefox-1555` has a Juggler protocol mismatch with `@playwright/test@1.66.1` (expects `firefox-1589`); run `npx playwright install firefox` in CI or a networked host before executing the Firefox project.

## Automated unit cases (100% coverage enforced)

Vitest enforces **100% statements, branches, functions, and lines** across all **20 modules in `src/lib/**/*.ts`** (**19 suites, 82 tests**):

- `tests/unit/audit.test.ts` — Audit actions, entry validation, auto-IDs, and detail truncation.
- `tests/unit/auth.test.ts` — HMAC-SHA256 signing/verification, cookies, token extraction, dev gate, and Auth0 config.
- `tests/unit/backup.test.ts` — SHA-256 checksummed board backups and tamper/schema rejection.
- `tests/unit/board.test.ts` — v4 schemas, token themes, `v3→v4`, `v2→v4`, `v1→v4` migrations, and corrupt-input fallbacks.
- `tests/unit/check-queue.test.ts` — Concurrency-capped non-blocking check queue, failure tracking, and pending cancellation.
- `tests/unit/checks.test.ts` — `CHECK_RULE_CATALOG`, v1→v2 finding migration, deduplication preserving prior triage state, WCAG 2.1 contrast math, `summarizeCheckRunOutcome`, and all 5 evaluators.
- `tests/unit/compatibility.test.ts` — Browser/runtime compatibility matrix and approved capability checks.
- `tests/unit/conflicts.test.ts` — Operation touch classification, concurrent overwrite (`server-order-lww`), and delete-wins conflict detection.
- `tests/unit/coordinates.test.ts` — Screen↔board↔artboard roundtrips across pan, zoom, scroll, and viewport offsets.
- `tests/unit/history.test.ts` — Summaries for all 14 v4 operations and upgrade detached-pin previews.
- `tests/unit/inspector.test.ts` — Recursive open Shadow Root target walker, `composedPath()` resolution, path-first lookup, and reattachment evaluation.
- `tests/unit/perf-budget.test.ts` — Performance budget classification (`pass`, `warn`, `exceeded`).
- `tests/unit/permissions.test.ts` — Full 4×14 role/operation matrix, publish/share/export/delete/audit/metrics helpers, and last-owner protection.
- `tests/unit/presence.test.ts` — Presence TTL creation, throttling, selection-change bypass, and expiry pruning.
- `tests/unit/protocol.test.ts` — All 14 v4 operations (including `triage-finding`, `restore-snapshot`, `baseRevision`), replay ordering, actor stamping, and presence payload validation.
- `tests/unit/registry.test.ts` — Semver compatibility, allowlisted deps, unsafe globals, closed Shadow Root rejection, unreviewed top-layer rejection, positive tabindex focus-trap detection, outside-click `composedPath()` requirement, undeclared `@property` detection, and immutable URLs.
- `tests/unit/share.test.ts` — Share token validation, SHA-256 hashing, active/expired/revoked checks, and URL construction.
- `tests/unit/telemetry.test.ts` — Room metrics defaults, sliding-window rate limiter, and reconnect-loop detection.
- `tests/unit/unsent-buffer.test.ts` — Per-`(boardId, userId)` `localStorage` temporary unsent-edit buffer resilience and capping.

## Automated browser cases (`tests/e2e/board.spec.ts` & `tests/e2e/component-behavior.spec.ts`)

1. **v1.0 ops & conflict handling** — `GET /api/compatibility`, concurrent stale-`baseRevision` moves resolving with `concurrent-overwrite` (`server-order-lww`), history list + restore recovery, checksummed backup export + tamper rejection (`400`) + valid import, owner-only audit log & metrics (`403` for non-owners), soft board deletion (`DELETE` → `410 Gone` while audit stays accessible), and rate limiting (`429 RATE_LIMITED`).
2. **v1.0 exit gate** — Unsafe package rejection (`422`), rejected bundle `403`, registry audit log, valid v1.1.0 publish & `409` immutability, **lazy offscreen `IntersectionObserver` mounting** (`data-mounted="placeholder"` vs `"live"`), WS unapproved-mount refusal (`PACKAGE_NOT_APPROVED`), nested Shadow DOM inspection (`card › status-pill › pill-label`), pin alignment `< 8px` for **both** `eyebrow` and nested `pill-label` across resize, zoom, pan, and scroll, repeated check deduplication & triage resolve with reason (`Measured:`, `Expected:`, `Limits:`) surviving re-runs, explicit **upgrade preview modal** showing `#eyebrow` detached target before confirm + `.stale` marker + reattach to `badge`, and **isolated share links** reproducing comments, replies, and resolved findings (`403` on unpinned v1.1.0 bundle, `403` on export/operations, filtered `/api/packages`, `401` after revocation, no edit/triage controls).
3. **Three-user collaboration & reconnect** — Owner, editor, and commenter sync reset, width, Shadow DOM overlay persisting across token switch, `slate` theme, pins, replies, clear `localStorage` + reload from SQLite, disconnect/reconnect via `routeWebSocket` with unsent-edit buffer flush, and zero lost accepted changes.
4. **Transient presence** — Peer cursor and nested `#pill-label` selection badge and disconnect cleanup.
5. **Server-side permission matrix & production gate** — All 4 roles (`owner`, `editor`, `commenter`, `viewer`) enforced across **both** direct HTTP (incl. `GET /history` requiring `owner`/`editor`, `x-craft-user-id` anti-spoofing) and direct WebSocket requests (viewer mutating ops rejected, commenter `move-instance` rejected while `add-pin`/`triage-finding` allowed), plus production preview (`4187`) returning `401`.
6. **Check runner failure isolation** — Simulated `getComputedStyle` crash on `.surface` shows recoverable `[data-testid="check-error"]` banner with zero uncaught `pageerror`s while editing, commenting, and live WebSocket collaboration continue uninterrupted; restoring and clicking **Retry checks** clears the error and persists findings.
7. **Component behavior (Chromium + WebKit verified; Firefox pending `firefox-1589`)** — `tests/e2e/component-behavior.spec.ts` checks Shadow Root overlays + token persistence + `Escape` dismissal, `shadowRoot.activeElement` + Spacebar shortcut yielding, `Inter` computed font, `Paper`/`Sage`/`Slate` tokens, `240px`/`360px`/`560px` zero-overflow layout, and `remove-instance` cleanup with zero leaked overlays or `pageerror`s.

## Automated recovery drill (`scripts/recovery-drill.mjs`)

Run `npm run test:recovery` to verify:
1. Durable DO SQLite state (move, resize, pin, finding, revision, history, audit) survives a dev Worker `SIGTERM` restart.
2. Accidental reset recovers cleanly via `POST /api/boards/:id/restore`.
3. Tampered backups are rejected with `400`, and valid SHA-256 backups import cleanly via `POST /api/boards/:id/import`.
4. Unconfigured production preview returns `401` across board, package, and dev-auth routes.

## Remaining release gates

See [BETA_CHECKLIST.md](./BETA_CHECKLIST.md) and [OPS.md](./OPS.md) for the 8-gate v1.0 release-candidate scorecard, Firefox binary status, Auth0/Cloudflare staging deployment, and invited-team beta pilot checklist. The enforced 100% coverage metric applies strictly to `src/lib/**/*.ts`.
