# v1.0 Release Candidate Acceptance Scorecard & Beta Checklist

This document tracks all eight v1.0 release-candidate acceptance gates, separating **locally verified automated evidence** from **external browser/deployment/human sign-offs**.

## 8-Gate Release Candidate Scorecard

| # | Gate | Status | Evidence & Notes |
| --- | --- | --- | --- |
| 1 | **Shared state** | Verified locally | `tests/e2e/board.spec.ts` (3 signed-in reviewers: `owner`, `editor`, `commenter`) verifies concurrent edits, comments, replies, reload from SQLite after `localStorage.clear()`, disconnect/reconnect with unsent-edit buffer flush, and zero lost accepted changes. Unit coverage in `protocol.test.ts`, `conflicts.test.ts`, `unsent-buffer.test.ts`. |
| 2 | **Permissions** | Verified locally | Direct HTTP and direct WebSocket tests across all 4 roles (`owner`, `editor`, `commenter`, `viewer`) in `tests/e2e/board.spec.ts`. Fixed `GET /api/boards/:id/history` in `src/room.ts` to require `owner`/`editor` (matching UI & docs). Anti-spoofing `x-craft-*` stripping verified; unconfigured production fails closed with `401`. |
| 3 | **Review fidelity** | Verified locally | Unauthenticated share-link guest test verifies pinned `v2.0.0` board, comments + replies, and persisted findings with exact version (`v1.0.0`), `viewportWidth` (`400px`), `theme` (`paper`), `state` (`default`), `Measured:`, `Expected:`, `resolved` status, and triage reason—while blocking edits, triage, exports, and unpinned bundles (`403`) and returning `401` after revocation. |
| 4 | **Component behavior** | Partially verified locally (Chromium + WebKit pass; Firefox pending matching binary) | `tests/e2e/component-behavior.spec.ts` passes on **Chromium** and **WebKit** (`webkit-2370/pw_run.sh`): Shadow Root overlays + token persistence + `Escape` dismissal, `shadowRoot.activeElement` + Spacebar shortcut yielding, `Inter` font, `Paper`/`Sage`/`Slate` tokens, `240px`/`360px`/`560px` zero-overflow sizing, and `remove-instance` cleanup with zero leaked overlays or `pageerror`s. The `firefox` project is configured in `playwright.config.ts`; locally cached `firefox-1555` has a Juggler protocol mismatch with `@playwright/test@1.66.1` (expects `firefox-1589`) and fails even on `data:text/html,<h1>Hi</h1>`. Run `npx playwright install firefox` in CI or on a host with network access to close Firefox verification. |
| 5 | **Pin accuracy** | Verified locally | Outer (`eyebrow`) and nested Shadow Root (`pill-label`) pin markers verified within `< 8px` (`dx` and `dy`) across resize, zoom (`120%`), pan (`Space` + drag), and `.stage-viewport` scroll (`scrollLeft=40, scrollTop=30`). Removed target after `v2.0.0` upgrade renders `.stale` marker and `Needs reattachment` banner until reattached. |
| 6 | **Checks** | Verified locally | Every finding shows `Measured:`, `Expected:`, `Limits:`, version, width, theme, state, status, and triage reason, plus per-finding **Reproduce settings**. `runChecks()` now uses `Promise.allSettled` + `summarizeCheckRunOutcome()`; simulated `getComputedStyle` crash renders `[data-testid="check-error"]` with zero uncaught `pageerror`s while editing, commenting, and WebSocket sync continue uninterrupted. Recovery via **Retry checks** verified. |
| 7 | **Recovery** | Verified locally | `npm run test:recovery` (`scripts/recovery-drill.mjs`) passed end-to-end: dev Worker writes board/pins/findings → `SIGTERM` room restart → full SQLite recovery verified → accidental reset → history restore (`POST /restore`) → tamper rejection (`400`) → verified SHA-256 backup import (`POST /import`) → unconfigured production preview fail-closed `401`. |
| 8 | **Beta evidence** | Pending external / human sign-off | Requires real invited design & engineering teams completing end-to-end reviews against a deployed staging environment (with Auth0 + Cloudflare Durable Objects). Use the pilot runbook below to record evidence. |

## Verification Commands Summary

- `npm run check` — strict TypeScript check (`tsc --noEmit`)
- `npm run test:unit` — 19 Vitest suites, 82 tests, **100% statements / branches / functions / lines** across all 20 `src/lib/**/*.ts` modules
- `npm run test:e2e` — 7 Chromium Playwright E2E tests (gates 1–6)
- `npm run test:e2e:browsers` — `tests/e2e/component-behavior.spec.ts` across Chromium, Firefox, and WebKit (on macOS pass `PLAYWRIGHT_WEBKIT_EXECUTABLE=.../webkit-2370/pw_run.sh`; install `firefox-1589` via `npx playwright install firefox` for Firefox)
- `npm run test:recovery` — automated room-restart, history restore, tamper rejection, backup import, and fail-closed `401` drill
- `npm run verify` — runs `check`, `test:unit`, `test:e2e`, and `build`

## External Prerequisites Before Broad GA

- [ ] Provision Auth0 tenant/API with Authorization Code + PKCE and Worker-side JWKS verification (replacing dev-only seeded sessions).
- [ ] Run Cloudflare staging deployment, migration rehearsal, rollback drill, and live observability check.
- [ ] Execute `npx playwright install firefox && npm run test:e2e:browsers` in CI or matching host environment to close Firefox verification.
- [ ] Enable controlled headless-browser publication runner for CPU/memory hang & leak enforcement.
- [ ] Complete invited-team beta reviews below with zero unresolved workflow-blocking issues.

## Invited-Team Beta Pilot Runbook

Each participating team (at least 1 designer + 1 developer + 1 reviewer/stakeholder) completes one real review cycle:

1. **Publish & approve:** Submit a real component manifest in **Components → Publish Manifest**, confirm publication checks pass (and one intentionally unsafe manifest is rejected).
2. **Place & resize:** Place the approved package on a shared board and inspect it at narrow, default, and wide widths across `Paper`, `Sage`, and `Slate` tokens.
3. **Collaborate:** With 2+ teammates connected, pan/zoom/scroll, place pins on both outer and nested Shadow Root elements, reply in threads, and disconnect/reconnect once to verify recovery.
4. **Checks & triage:** Run **Checks**, inspect `Measured`/`Expected`/`Limits`, triage one finding with a reason, re-run **Reproduce settings**, and confirm deduplication preserves triage state.
5. **Upgrade & share:** Preview an upgrade to a newer component version, verify detached-pin warnings, reattach pins, generate a read-only share link, and open it in a signed-out browser session.
6. **Recovery check:** Export a JSON backup and verify **History & Ops → Restore** recovers from an accidental board reset.

### Issue Severity & Blocker Rubric

| Severity | Definition | Release Impact |
| --- | --- | --- |
| **P0 — Blocker** | Data loss, permission bypass, broken review link, or crash blocking a review cycle | Blocks v1.0 GA |
| **P1 — Repeated friction** | Workflow bug hit by 2+ teams or requiring a manual workaround during critique/checks | Blocks v1.0 GA until fixed |
| **P2 — Minor** | Visual polish or ergonomic improvement with no workflow interruption | Track for v1.1 |

### Pilot Sign-Off Log

| Team | Date | Reviewers | Workflow Completed? | Open P0/P1 Issues | Sign-Off |
| --- | --- | --- | --- | --- | --- |
| _Team A_ | _YYYY-MM-DD_ | _Names / Roles_ | `[ ]` | _None / IDs_ | `[ ]` |
| _Team B_ | _YYYY-MM-DD_ | _Names / Roles_ | `[ ]` | _None / IDs_ | `[ ]` |
| _Team C_ | _YYYY-MM-DD_ | _Names / Roles_ | `[ ]` | _None / IDs_ | `[ ]` |
