# Craft & Critique — v0.2 Collaborative Room

SolidStart + Cloudflare Workers collaborative component-review canvas backed by **SQLite Durable Object rooms**, **versioned schemas**, **role-based permissions**, **revision replay**, **transient cursor & selection presence**, and a **temporary `localStorage` unsent-edit buffer**.

## Quick Start

```sh
npm install
npm run dev
```

Open `http://127.0.0.1:5173/` in two browser contexts and sign in as two seeded development members (for example, **Ada Lovelace** as `owner` and **Grace Hopper** as `editor`) to collaborate in real time.

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Starts Vite dev server on `127.0.0.1` with Cloudflare Workers SSR runtime |
| `npm run check` | Runs strict TypeScript type checking (`tsc --noEmit`) |
| `npm run test:unit` | Runs Vitest unit tests with enforced 100% V8 coverage on `src/lib/**/*.ts` |
| `npm run test:e2e` | Runs Playwright E2E tests against dev (`5187`) and production preview (`4187`) |
| `npm run build` | Builds client assets and Cloudflare Workers bundle |
| `npm run verify` | Runs `check`, `test:unit`, `test:e2e`, and `build` |

## What v0.2 Implements

### Versioned Schemas & Safe Migration (`src/lib/board.ts`, `src/lib/protocol.ts`)
- `Board` (`schemaVersion: 2`), `ComponentInstance` (`schemaVersion: 1`), `Pin` (`schemaVersion: 2`) with replies, and `Operation` (`schemaVersion: 2`).
- Token presets (`paper`, `sage`, `slate`) applied to CSS custom properties inside `<critique-sample-card>`'s open Shadow Root without unmounting overlays.
- Safe migration (`migrateBoard`) upgrades existing v0.1 Durable Object SQLite rooms cleanly on startup while clamping bounds and deduplicating legacy pins.

### Workspace Membership & Board Permissions (`src/lib/permissions.ts`)
- Four roles: `owner`, `editor`, `commenter`, and `viewer`, with board-level role overrides taking precedence over workspace roles.
- Operation matrix enforced server-side on **both** HTTP and WebSocket paths (re-reading effective role from SQLite on every WebSocket message):
  - `viewer`: read-only; all edit/comment operations return `403` / `FORBIDDEN`.
  - `commenter`: allowed `add-pin`, `reply-pin`, `resolve-pin` only; layout/token/reset return `403` / `FORBIDDEN`.
  - `editor`: full board editing and commenting.
  - `owner`: full access plus member role management (`PUT /api/boards/:id/members`), with last-owner demotion/removal protection (`400`).
- Incoming `x-craft-*` headers are stripped at the Worker boundary before forwarding verified actor headers to `BoardRoom`.

### Endpoints & Durable Object Room (`src/worker.ts`, `src/room.ts`)
- `GET /api/auth/me` — returns session state and (in local dev only) seeded development users.
- `POST /api/auth/session` — issues an HMAC-SHA256 signed `HttpOnly` session cookie (local dev only; returns `401` on deployed hosts).
- `POST /api/auth/logout` — clears the session cookie.
- `GET /api/boards/:id` or `GET /api/boards/:id/snapshot` — returns latest snapshot + revision + active presence, or upgrades to WebSocket (with optional `?since=<rev>` replay).
- `GET /api/boards/:id/operations?since=<rev>` — returns up to 500 stored operations strictly after `since` in revision order (`truncated` indicates more).
- `POST /api/boards/:id/operations` — validates payload size (`<= 16 KB`), schema, and role; deduplicates by `op.id`; persists atomically in SQLite; broadcasts `applied`.
- `GET / PUT /api/boards/:id/members` — lists workspace/board members and updates board role overrides (owner-only).

### Sync, Presence & Reconnect Recovery
- **SQLite is the source of truth.** Clearing `localStorage` and reloading recovers the exact durable state from the room.
- **`localStorage` is only a temporary unsent-edit buffer** (`src/lib/unsent-buffer.ts`), scoped per `(boardId, userId)` and cleared automatically once operations are acknowledged (`applied`) or rejected (`error`).
- **Reconnect recovery** loads the latest snapshot, replays missed operations after the client's last known revision, and flushes queued unsent ops in order.
- **Transient presence** (`src/lib/presence.ts`) broadcasts cursor coordinates and selected Shadow DOM target (`#heading`, etc.) with client throttling (60ms, bypassed on selection changes), server throttling (30ms), WebSocket attachment storage, disconnect cleanup, and Durable Object `alarm()` expiry (15s TTL).

### Observability & Security Gate
- `cloudflare.config.ts` enables Workers logs and traces (`observability: { enabled: true, traces: { enabled: true } }`).
- **OAuth/Auth0 is not connected yet.** Deployed environments without a configured signing secret return `401` for all board and dev-auth endpoints. See `.env.example` for public Auth0 configuration placeholders. Keep secrets out of `VITE_` variables.

## Verification

See [TESTING.md](./TESTING.md) for the full unit and Playwright E2E test matrix, measured 100% coverage details, and remaining post-v0.2 release gates.

## Work plan

See [PLAN.md](./PLAN.md) for the v0.2 scope, verified status, remaining release gates, and next milestones.
