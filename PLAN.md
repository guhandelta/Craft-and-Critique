# Craft & Critique work plan

## Current milestone: `feat(v0.2)`

**Goal:** move the v0.1 shared development room to a versioned, permission-aware collaboration model that can recover missed edits and expire stale presence.

**Status (verified locally):** the feature work listed below is present. `npm run verify` passes: 39 unit tests, 4 browser tests, TypeScript, and the production build. Vitest reports 100% statements, branches, functions, and lines for the seven files included under `src/lib/**/*.ts`; it does not measure full application coverage.

### Delivered scope

| Workstream | Implemented behavior | Acceptance evidence |
| --- | --- | --- |
| Versioned schemas | Board, component instance, pin, reply, and operation versions; validation and migration of older stored boards | Migration, bounds, corruption, and operation tests |
| Room permissions | Owner, editor, commenter, viewer; board overrides; server-side checks on HTTP and WebSocket edits; last-owner protection | Role matrix unit tests and direct-request browser tests |
| Replay sync | Ordered operation log, duplicate operation IDs, revision-based replay, snapshot fallback, and an unsent local buffer | Two-user disconnect/reconnect browser flow and replay tests |
| Presence expiry | Cursor and selection presence with throttling, socket attachments, disconnect cleanup, and a 15-second expiry | Presence unit tests and two-user browser test |
| Tests and observability | Strict type check, production build, unit coverage gate for `src/lib`, browser workflows, Worker logs and traces | `npm run verify` |

### v0.2 release gates still open

1. **Auth0 production identity:** replace development-only seeded sessions with Auth0 Authorization Code + PKCE. Verify API access-token signature, issuer, audience, expiry, and permissions at the Worker boundary. Map a stable Auth0 subject to workspace membership. Reject unauthenticated HTTP and WebSocket access. Until this is complete, deployed board access stays closed.
2. **Read-only links:** replace the UI-only `?review=1` convention with server-enforced viewer access and revocable or expiring link grants.
3. **Migration rehearsal:** back up a v0.1 room, deploy the v0.2 schema migration to staging, verify old boards and threads, then test rollback and recovery with actual stored data.
4. **Operational testing:** exercise long disconnects, concurrent edits, Durable Object restart, presence expiry after an unclean disconnect, and a room with representative board and participant counts. Record latency, replay size, memory, and failure rates.
5. **Browser coverage:** run the review workflow in each browser the product will support. The current Playwright gate uses Chromium.

### Order of remaining work

Auth0 tenant/API configuration → token validation and membership mapping → server-enforced review access → staging migration rehearsal → load and recovery tests → supported-browser pass → v0.2 release decision.

Do not describe v0.2 as a production team release until the gates above pass. The currently verified implementation is suitable for local development and an internal technical review.

## Next product milestones

- **v0.5 review beta:** approved versioned component registry, publication checks, precise critique anchors across component updates, and repeatable accessibility/layout checks.
- **v1.0 team release:** recovery and audit controls, supported-browser and performance budgets, reliable read-only sharing, and beta feedback fixes. Add Hono if the API surface has grown enough to benefit from a separate router.

See [README.md](./README.md) for the current behavior and [TESTING.md](./TESTING.md) for the detailed test matrix.
