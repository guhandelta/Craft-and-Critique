# Craft & Critique — v0.1 development room

The SolidStart app now uses a Cloudflare Durable Object room for its local shared board. Open `http://127.0.0.1:5173/` in two tabs to see edits, critique threads, and presence sync. The room stores accepted board edits in SQLite-backed Durable Object storage. The sample approved Web Component still mounts directly in an open Shadow Root.

## Run

```sh
npm install
npm run dev
```

Run `npm run check` for TypeScript and `npm run build` for the Workers build. The development room is named `welcome-card`. The local Cloudflare simulator retains its state in generated development files; clearing those files resets the room.

## Implemented in this step

- One Durable Object per board ID, with SQLite-backed snapshots and deduplicated operations.
- WebSocket sync for placement, width, comments, resolution, reset, and transient cursor presence.
- Reconnection with backoff and snapshot reload. Editing controls disable while disconnected.
- Local read-only UI link that loads the same room state.
- Auth0 public configuration placeholders in `.env.example` and a production board-access gate.

## Auth0 and production access

**OAuth is not connected yet.** The board API works only in local Vite development on `localhost` or `127.0.0.1`. On a deployed host it returns `401`. Do not remove this gate until the Worker validates Auth0-issued access tokens, board membership, and roles for both snapshot and WebSocket requests. Configure an Auth0 SPA with Authorization Code + PKCE and an API audience; put only public domain, client ID, and audience values in `.env` using `.env.example` as a guide. Keep secrets out of `VITE_` variables.

The read-only query parameter currently changes the UI only. Server-enforced viewer roles and expiring share links remain part of the Auth0 and permissions milestone.

## Further work before team use

Add workspace and board membership, Auth0 login and token validation, server-enforced roles, operation history and recovery, component registry approval, browser-based checks, and production monitoring. The local room supports the shared-state development workflow, but it is not a secure team release.

## Verification

See [TESTING.md](./TESTING.md) for unit and browser test cases, measured coverage, and remaining release gates. Run `npm run verify` after installing Chromium with `npx playwright install chromium`.
