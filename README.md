# Craft & Critique — v0.5 Review Beta

SolidStart + Cloudflare Workers collaborative spatial design and component critique canvas backed by **two SQLite Durable Objects** (`BoardRoom` and `ComponentRegistry`), **immutable approved Web Component packages**, **nested open Shadow Root inspection**, **transform-aware pin alignment**, **automated checks with persisted findings**, and **server-enforced revocable read-only share links**.

## Quick Start

```sh
npm install
npm run dev
```

Open `http://127.0.0.1:5173/` and sign in as a seeded development member (for example, **Ada Lovelace** as `owner` or **Grace Hopper** as `editor`). Open a second browser context to collaborate in real time, or click **Copy review link** to generate a revocable read-only share link for an unauthenticated viewer.

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Starts Vite dev server on `127.0.0.1` with Cloudflare Workers SSR runtime |
| `npm run check` | Runs strict TypeScript type checking (`tsc --noEmit`) |
| `npm run test:unit` | Runs Vitest unit tests with enforced 100% V8 coverage on `src/lib/**/*.ts` |
| `npm run test:e2e` | Runs Playwright E2E tests against dev (`5187`) and production preview (`4187`) |
| `npm run build` | Builds client assets and Cloudflare Workers SSR bundle |
| `npm run verify` | Runs `check`, `test:unit`, `test:e2e`, and `build` |

## What v0.5 Implements

### Component Manifest, Registry & Publication Checks (`src/lib/registry.ts`, `src/registry.ts`)
- Dedicated SQLite-backed `ComponentRegistry` Durable Object storing manifests, publication reports, SHA-256 content integrity hashes, and entry sources.
- **12 publication checks** executed on every `POST /api/packages`: Solid compatibility, design-system compatibility, allowlisted dependencies with bounded semver ranges, unsafe global API detection (`eval`, `new Function`, `localStorage`, `document.body`, `fetch`, global listeners, etc.), open Shadow Root mount contract + critique IDs, `disconnectedCallback` unmount, scoped overlays, visible focus styling, semantic keyboard controls, container-safe sizing (rejecting `vw`/`vh`/`min-h-screen`), `:host` `font-family` baseline + scoped CSS properties, and paired listener/timer cleanup.
- **Immutability & conflict protection:** Approved `(packageName, version)` entries return `409 Conflict` on re-publish; colliding `tagName`s across approved packages return `409 Conflict`.
- **Bundle serving:** Approved bundles serve from immutable URLs (`/api/packages/<encodedPkg>/<version>/bundle.js`) with `Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`. Rejected or missing packages return `403` / `404` and **cannot be mounted** via direct HTTP or WebSocket operations (`BoardRoom` verifies every `add-instance` and `upgrade-instance` against `ComponentRegistry` via `/internal/verify`).
- Seeded approved packages: `@craft/welcome-card@1.0.0` (with nested open Shadow Root `<critique-status-pill-1-0-0>`) and `@craft/welcome-card@2.0.0` (removes `eyebrow` and adds `badge` for upgrade/reattachment review).

### Versioned v3 Schemas & Migrations (`src/lib/board.ts`, `src/lib/protocol.ts`)
- `Board` (`schemaVersion: 3`) with `findings: CheckFinding[]`, `ComponentInstance` (`schemaVersion: 2`) recording `bundleUrl`, `integrity`, and `state`, `Pin` (`schemaVersion: 3`) recording hierarchical `targetPath` and `needsReattachment`, and `Operation` (`schemaVersion: 3`) with 12 validated operation types.
- `migrateBoard()` automatically upgrades legacy v1 and v2 Durable Object boards on startup.

### Recursive Shadow DOM Inspection & Coordinate Transform (`src/lib/inspector.ts`, `src/lib/coordinates.ts`)
- Walks open Shadow Roots recursively (`MAX_SHADOW_DEPTH = 16`), resolving outer-to-inner `targetPath` arrays from `event.composedPath()` (e.g., `card › status-pill › pill-label`).
- Explicit screen ↔ board ↔ artboard transforms matching CSS `scale(zoom) translate(panX, panY)` keep selection boxes and pin markers aligned across **pan** (`Space` + drag on empty canvas), **zoom** (`50%–200%`), **scroll**, and **artboard resize** (`240px–600px`).
- Upgrading a package version automatically evaluates pin attachments and flags missing targets as **Needs reattachment** until re-anchored to a new element.

### Automated Checks & Persisted Findings (`src/lib/checks.ts`)
- Right-panel **Checks** tab runs 5 checks across mounted instances: `text-contrast` (WCAG 2.1), `accessible-name`, `keyboard-focus`, `horizontal-overflow`, and `token-deviation`.
- Findings persist in SQLite via `record-findings` with `packageVersion`, `viewportWidth`, `theme`, `state`, `target`, `rule`, `severity`, `measured`, and `expected` values. Automated findings are presented as **checks**, not a full accessibility certification.

### Collaboration, Permissions & Server-Enforced Share Links (`src/room.ts`, `src/worker.ts`, `src/lib/share.ts`)
- Roles: `owner`, `editor`, `commenter`, and `viewer`, enforced server-side on HTTP and WebSocket routes with anti-spoofing `x-craft-*` header stripping.
- `POST /api/boards/:id/share-links` creates a revocable, expiring (7-day default) SHA-256-hashed share token (`/?board=<id>&share=<token>`). Unauthenticated guests can load the live board, comments, and findings from the server, cannot mutate the board (`403` / `FORBIDDEN`), and lose access immediately on owner revocation (`DELETE /api/boards/:id/share-links/:linkId` → `401` and closes active share WebSockets).
- **SQLite is the source of truth;** `localStorage` is used solely as a temporary per-`(boardId, userId)` unsent-edit buffer during offline disconnects.

### API Surface

| Endpoint | Methods | Notes |
| --- | --- | --- |
| `/api/auth/me`, `/session`, `/logout` | `GET`, `POST` | Dev-only seeded sessions (`401` on deployed hosts without Auth0) |
| `/api/packages` | `GET`, `POST` | List registry packages or publish a manifest (`owner`/`editor` only) |
| `/api/packages/:pkg/:version/bundle.js` | `GET` | Immutable ESM bundle (`403` for rejected packages) |
| `/api/boards/:id` or `/snapshot` | `GET` / `WS` | Snapshot + revision + active presence, or WebSocket room with `?since=` replay |
| `/api/boards/:id/operations` | `GET`, `POST` | Ordered revision replay (`?since=`) or validated operation submit |
| `/api/boards/:id/members` | `GET`, `PUT` | List members or update board role overrides (`owner` only) |
| `/api/boards/:id/share-links` | `GET`, `POST`, `DELETE /:linkId` | Manage revocable read-only share links |

## Verification & Security Gate

See [TESTING.md](./TESTING.md) for the full unit (11 suites, 66 tests, 100% coverage on `src/lib/**/*.ts`) and Playwright E2E (5 suites) matrix. Auth0 OAuth/PKCE + JWKS verification remains required before production deployment; deployed environments without `SESSION_SECRET` continue to return `401` on all board, package, and dev-auth routes.
