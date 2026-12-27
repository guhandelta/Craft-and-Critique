# Craft & Critique work plan

## Current milestone: `feat(v1.0)` — Team-ready release

**Goal:** harden collaboration, conflict resolution, recovery, access isolation, auditability, component reliability, queued/deduplicated check quality, lazy preview mounting, and release operations on top of v0.5.

**Status (verified locally):** implemented and passing `npm run verify` and `npm run test:recovery` — **19 unit test suites (82 tests, 100% statements/branches/functions/lines across all 20 `src/lib/**/*.ts` modules)**, **7 Chromium Playwright E2E tests**, **WebKit component-behavior E2E pass** (`webkit-2370/pw_run.sh`), automated DO room-restart & restore drill, strict TypeScript checking, and production Cloudflare Workers build. See [BETA_CHECKLIST.md](./BETA_CHECKLIST.md) for the full 8-gate release-candidate scorecard.

### Delivered scope across milestones

- **v0.1:** SolidStart + Cloudflare Workers SQLite Durable Object room prototype with WebSocket sync and Shadow DOM artboard.
- **v0.2:** Versioned schemas, workspace/board roles (`owner`, `editor`, `commenter`, `viewer`), ordered revision replay, `localStorage` temporary unsent-edit buffer, and transient cursor/selection presence with 15s expiry.
- **v0.5:** SQLite `ComponentRegistry` DO, 12 publication checks, immutable bundle URLs, nested open Shadow Root inspection + reattachment, transform-aware coordinate alignment across pan/zoom/scroll/resize, automated checks with persisted findings, and server-enforced revocable read-only share links.
- **v1.0:**
  - Deterministic concurrent edit ordering (`baseRevision`, `server-order-lww`, `delete-wins`) with conflict notices.
  - Revision history (`board_snapshots`, capped at 200), forward restore, SHA-256 checksummed JSON export/import with tamper rejection, and soft board deletion (`410 Gone`).
  - Audit logging (`audit_log` on both `BoardRoom` and `ComponentRegistry`), structured telemetry & room metrics (`GET /metrics`), sliding-window rate limiting (`429 RATE_LIMITED`), and reconnect-loop detection.
  - Tightened share-link isolation (pinned approved packages only; `403` on unpinned/unpublished bundles and ops endpoints; no member email exposure).
  - Compatibility matrix (`GET /api/compatibility`), expanded publication checks (closed Shadow Root, unreviewed top-layer, positive `tabindex`, outside-click `composedPath()`, undeclared `@property`), recoverable error state with retry, and explicit upgrade detached-pin preview.
  - Concurrency-capped non-blocking check queue (`createCheckQueue(2)`), rule coverage/limits catalog, deduplicated `v2` findings with resolve/dismiss reasons preserved across re-runs, lazy `IntersectionObserver` preview mounting, performance budgets, trackpad pinch-zoom, and keyboard shortcuts.
  - Operations & recovery runbook in [OPS.md](./OPS.md).

### External rollout gates before broad team GA

1. Provision Auth0 tenant/API with Authorization Code + PKCE and Worker-side JWKS verification (replacing dev-only seeded sessions on deployed hosts).
2. Complete staging migration rehearsal and backup/rollback drill with real stored Durable Object rooms.
3. Run controlled headless-browser CPU/memory publication checks for hanging loops/leaks and cross-browser E2E passes on Firefox and WebKit alongside Chromium.
4. Complete limited beta with target design/dev teams and address repeated workflow feedback.

See [README.md](./README.md), [TESTING.md](./TESTING.md), and [OPS.md](./OPS.md) for full details.
