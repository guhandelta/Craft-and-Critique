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

The Playwright suite starts both a development Worker and a production preview. If Chromium is already installed elsewhere, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable path.

## Automated unit cases

`tests/unit/protocol.test.ts` covers all branches of `src/lib/protocol.ts`:

- Reset creates a fresh initial board.
- Field updates do not mutate the previous board.
- Pin insertion is idempotent, and resolution targets one pin.
- Malformed envelopes, IDs, field names, numbers, widths, and pin properties are rejected.
- Valid operations are accepted.

Measured V8 coverage for this module: **100% statements, branches, functions, and lines**. The threshold is enforced in `vitest.config.ts`. This percentage does not include the UI, Worker routing, Durable Object lifecycle, or custom element code.

## Automated browser cases

`tests/e2e/board.spec.ts` verifies:

- Two browser contexts connect to the same room and receive a width edit.
- Element inspection selects an element inside an open Shadow Root.
- A component overlay stays inside its Shadow Root.
- Presence appears in another browser context.
- A critique pin appears in the other context and survives reload.
- The read-only UI disables editing controls and shows the saved thread.
- Reset propagates to the second context.
- Duplicate operation IDs do not increment the room revision twice.
- Malformed operations and invalid board IDs do not alter stored state.
- A production preview returns `401` for board data until Auth0 is integrated.

## Remaining release gates

No test suite can establish that an application has no possible failure points. The current 100% figure applies only to the protocol module. Before team use, add and pass tests for Auth0 token verification, workspace and board roles, WebSocket authorization, network interruption and reconnect, concurrent edits, Durable Object restart and data recovery, browser compatibility, package approval, and check-runner failures. The `?review=1` route currently enforces read-only behavior in the UI only; server-enforced viewer permissions remain required.
