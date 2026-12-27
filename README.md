# Craft & Critique — v1.0 Team-Ready Release

SolidStart + Cloudflare Workers collaborative spatial design and component critique canvas backed by **two SQLite Durable Objects** (`BoardRoom` and `ComponentRegistry`), **deterministic conflict handling**, **revision history & checksummed backups**, **audit logs & telemetry**, **immutable approved Web Component packages**, **nested open Shadow Root inspection**, **queued deduplicated checks with triage**, **lazy preview mounting**, and **isolated revocable read-only share links**.

## Quick Start

```sh
npm install
npm run dev
```

Open `http://127.0.0.1:5173/` and sign in as a seeded development member (for example, **Ada Lovelace** as `owner` or **Grace Hopper** as `editor`).

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Starts Vite dev server on `127.0.0.1` with Cloudflare Workers SSR runtime |
| `npm run check` | Runs strict TypeScript type checking (`tsc --noEmit`) |
| `npm run test:unit` | Runs Vitest unit tests with enforced 100% V8 coverage on `src/lib/**/*.ts` |
| `npm run test:e2e` | Runs Playwright Chromium E2E tests (7 tests) against dev (`5187`) and production preview (`4187`) |
| `npm run test:e2e:browsers` | Runs `tests/e2e/component-behavior.spec.ts` across Chromium, Firefox, and WebKit |
| `npm run test:recovery` | Runs automated room-restart, history restore, backup import, and fail-closed `401` drill |
| `npm run build` | Builds client assets and Cloudflare Workers SSR bundle |
| `npm run verify` | Runs `check`, `test:unit`, `test:e2e`, and `build` |

## What v1.0 Delivers

- **Collaboration & data durability** — Versioned `v4` schemas (`v1`/`v2`/`v3` auto-migration), `baseRevision` conflict detection (`server-order-lww` and `delete-wins`), SQLite revision history (`MAX_HISTORY_SNAPSHOTS = 200`) with forward restore (`POST /restore`), SHA-256 checksummed JSON export/import (`GET /export`, `POST /import`), sliding-window rate limiting (`429 RATE_LIMITED`), reconnect-loop detection, and structured room telemetry (`GET /metrics`).
- **Access, sharing & audit** — `owner`/`editor`/`commenter`/`viewer` enforced across HTTP, WebSocket, package, history, export, delete, audit, and metrics routes; anti-spoofing `x-craft-*` header stripping; expiring, revocable share links strictly isolated to pinned approved packages (`403` on unpinned/unpublished bundles, no member leakage); soft deletion (`410 Gone`); and audit logs (`GET /api/boards/:id/audit`, `GET /api/packages/audit`).
- **Component reliability** — Published compatibility matrix (`GET /api/compatibility`), immutable approved bundles with SHA-256 integrity, expanded publication checks (incl. closed Shadow Root, unreviewed top-layer `.showModal`/`popover`, positive `tabindex` focus traps, outside-click `composedPath()`, and undeclared `@property` definitions), recoverable artboard error states with **Retry mount**, and explicit **Upgrade preview** showing detached critique targets before confirming.
- **Check quality & triage** — Concurrency-capped non-blocking check queue (`createCheckQueue(2)`), `Promise.allSettled` failure isolation with recoverable error banner (`Retry checks`), rule catalog with explicit coverage and limits, `Measured`/`Expected`/`Limits` evidence, per-finding **Reproduce settings**, and deduplicated `v2` findings preserving prior **resolved / dismissed** status and reason across re-runs.
- **Performance & usability** — Lazy `IntersectionObserver` preview mounting (off-screen instances stay `data-mounted="placeholder"`), performance budget tracking (`src/lib/perf-budget.ts`), `Space`+drag pan, trackpad pinch-zoom, keyboard shortcuts (`+`/`-`/`0`/`Escape`), and clear offline/conflict/reconnect-loop/package-failed states.

## API Surface

| Endpoint | Methods | Access |
| --- | --- | --- |
| `/api/compatibility` | `GET` | Public compatibility matrix |
| `/api/auth/me`, `/session`, `/logout` | `GET`, `POST` | Dev-only seeded sessions (`401` on deployed hosts without Auth0) |
| `/api/packages`, `/api/packages/audit` | `GET`, `POST` | Publish/audit: `owner`/`editor`; share viewers filtered to pinned approved only |
| `/api/packages/:pkg/:version/bundle.js` | `GET` | Approved immutable ESM bundle (`403` for rejected or unpinned share access) |
| `/api/boards/:id` or `/snapshot` | `GET`, `DELETE`, `WS` | Read/WS by role or share; `DELETE` soft-delete (`owner` only) |
| `/api/boards/:id/operations` | `GET`, `POST` | Replay (`?since=`) or validated operation with rate limiting & conflict detection |
| `/api/boards/:id/history`, `/restore` | `GET`, `POST` | Revision history & restore (`owner`/`editor`) |
| `/api/boards/:id/export`, `/import` | `GET`, `POST` | Checksummed backup export (`owner`/`editor`) & verified import (`owner`) |
| `/api/boards/:id/members`, `/share-links`, `/audit`, `/metrics` | `GET`, `PUT`, `POST`, `DELETE` | Role overrides, revocable share links, audit logs, and room health |

## Documentation

- [BETA_CHECKLIST.md](./BETA_CHECKLIST.md) — 8-gate v1.0 release-candidate scorecard and invited-team beta pilot runbook.
- [OPS.md](./OPS.md) — Staging/production setup, migration rehearsal, rollback, recovery, monitoring, and performance budgets.
- [TESTING.md](./TESTING.md) — Full unit (19 suites, 82 tests, 100% coverage on `src/lib/**/*.ts`), Playwright E2E (7 Chromium tests + WebKit component behavior), and recovery drill matrix.
- [PLAN.md](./PLAN.md) — Milestone history and remaining production rollout gates.
