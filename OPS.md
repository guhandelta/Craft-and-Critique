# Operations, Recovery & Release Runbook (v1.0)

## Environments

| Environment | Auth Mode | Config / Secret | Notes |
| --- | --- | --- | --- |
| Local dev (`127.0.0.1:5173`) | Seeded dev sessions (`POST /api/auth/session`) | Fallback local secret when `import.meta.env.DEV` is true | Isolated local Durable Object SQLite in `.cloudflare/state` |
| Staging | Auth0 SPA + API (`SESSION_SECRET` / JWKS) | Worker secret `SESSION_SECRET` required | Rehearse migrations & backups against copied DO data |
| Production | Auth0 required | Returns `401` on all board/package/dev-auth routes if unset | `observability.enabled` and `observability.traces.enabled` set to `true` |

## Pre-Release Verification Gate

Before promoting any build to staging or production, run:

```sh
npm run verify
npm run test:recovery
npm run test:e2e:browsers
```

- `npm run verify` runs strict TypeScript checking (`tsc --noEmit`), Vitest unit tests with enforced **100% statements, branches, functions, and lines** across all 20 `src/lib/**/*.ts` modules (19 suites, 82 tests), the Chromium Playwright E2E suite (7 tests covering publication-to-review, permissions, pin accuracy, and check-runner isolation), and the client + Workers SSR production build.
- `npm run test:recovery` executes `scripts/recovery-drill.mjs` to verify DO SQLite persistence across a room restart, history restore, SHA-256 backup tamper rejection (`400`), valid backup import, and unconfigured production fail-closed `401`.
- `npm run test:e2e:browsers` runs `tests/e2e/component-behavior.spec.ts` across Chromium, Firefox, and WebKit (on macOS with cached WebKit, pass `PLAYWRIGHT_WEBKIT_EXECUTABLE=.../webkit-2370/pw_run.sh`; install `firefox-1589` via `npx playwright install firefox` if a cached Firefox binary has a Juggler mismatch).

See [BETA_CHECKLIST.md](./BETA_CHECKLIST.md) for the live 8-gate v1.0 release-candidate scorecard and invited-team beta pilot runbook.

## Schema Migrations & Compatibility

- `BoardRoom` auto-migrates legacy SQLite board rows (`v1`, `v2`, `v3` → `v4`) inside `blockConcurrencyWhile` on startup.
- `ComponentRegistry` seeds `@craft/welcome-card@1.0.0` and `@craft/welcome-card@2.0.0` idempotently using `INSERT OR IGNORE` and computes SHA-256 content integrity on write.
- **Rehearsal procedure:** export a board backup via `GET /api/boards/:id/export` before deploying schema changes to staging, deploy the release, verify snapshot/pins/findings load cleanly, and validate backup checksum integrity.

## Rollback & Recovery Procedure

1. **Application rollback:** redeploy the previous known-good Worker bundle tag via `cf` / `wrangler` (`wrangler rollback` when using Wrangler deployments).
2. **Board-level recovery (accidental edit/reset):**
   - Open **History & Ops → History** (owner/editor) or call `GET /api/boards/:id/history`.
   - Call `POST /api/boards/:id/restore` with `{ "targetRevision": <rev> }`. This creates a forward `restore-snapshot` operation, broadcasts to connected clients, and records `board.restored` in `audit_log`.
3. **Backup restore (tamper-verified):**
   - Export regularly via `GET /api/boards/:id/export` (SHA-256 checksummed JSON containing `board`, `history`, and `auditLog`).
   - Restore via `POST /api/boards/:id/import` (owner-only). Tampered or schema-invalid payloads are rejected with `400 INVALID_BACKUP`.
4. **Deleted board forensics:**
   - `DELETE /api/boards/:id` performs a soft delete (`board_meta.deleted_at`), returns `410 Gone` to reads/writes/WebSockets, and closes active sockets with code `4010`.
   - Owners can still inspect `GET /api/boards/:id/audit` and `GET /api/boards/:id/metrics` after deletion.

## Monitoring & Error Reporting

- `cloudflare.config.ts` enables Workers Logs and Traces (`observability: { enabled: true, traces: { enabled: true } }`).
- `BoardRoom` emits structured JSON logs `{ service: "BoardRoom", level, code, message, actorId, ts }` for errors, conflicts, and rate-limit hits.
- Owners can query `GET /api/boards/:id/metrics` for:
  - `failedWrites`, `roomErrors`, `rateLimitHits`, `conflicts`, `reconnects`, `activeSockets`, `totalOps`, `lastErrorCode`, `lastErrorAt`, and the latest 50 `room_events`.
- Registry publish/reject activity is recorded in `GET /api/packages/audit` (`owner`/`editor`).

## Performance Budgets

Defined in `src/lib/perf-budget.ts`:

| Metric | Budget | Warn (>1x) | Exceeded (>1.5x) |
| --- | --- | --- | --- |
| Component mount (`mountMs`) | `250 ms` | `251–375 ms` | `> 375 ms` |
| Check run (`checkRunMs`) | `500 ms` | `501–750 ms` | `> 750 ms` |
| Replay apply (`replayApplyMs`) | `100 ms` | `101–150 ms` | `> 150 ms` |
| Concurrent check runs | `2` | — | enforced via `createCheckQueue(2)` |
| Actor operation rate limit | `60 ops / 10s` | — | enforced (`429 RATE_LIMITED`) |

## Compatibility Matrix

Published live at `GET /api/compatibility` (see `src/lib/compatibility.ts`):

- **Solid:** `^2.0.0` (current `2.0.6`)
- **Design System:** `^1.0.0` (current `1.0.0`)
- **Browsers:** Chromium `>=120`, Firefox `>=121`, Safari / WebKit `>=17.4`
- **Approved capabilities:** `open-shadow-dom`, `scoped-overlays`, `container-queries`, `design-tokens`, `nested-shadow-roots`, `top-layer-reviewed`

## Limited-Beta Readiness Checklist

- [ ] Auth0 tenant/API configured with Authorization Code + PKCE and Worker JWKS verification.
- [ ] Staging migration rehearsal completed with verified backups and rollback drill.
- [x] Local automated room-restart, history restore, backup import, and fail-closed `401` drill (`npm run test:recovery`).
- [x] Cross-browser component-behavior pass on Chromium and WebKit (`webkit-2370/pw_run.sh`).
- [ ] Cross-browser component-behavior pass on Firefox (`npx playwright install firefox` for `@playwright/test@1.66.1` / `firefox-1589`).
- [ ] Controlled headless-browser publication runner active for CPU/memory hang & leak gates.
- [ ] Representative dense-board load test recorded against the performance budgets above.
- [ ] Invited-team beta reviews completed in [BETA_CHECKLIST.md](./BETA_CHECKLIST.md) with zero unresolved P0/P1 blockers.
