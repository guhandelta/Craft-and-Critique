# Craft & Critique

**Collaborative Spatial Design & Component Critique Canvas**

A real-time workspace where UI teams place live, approved components on a shared canvas, compare them across viewport sizes and states, pin threaded critiques to stable element IDs, run accessibility and layout checks, and share reproducible read-only review links. Review links preserve the component version, design tokens, viewport, interaction state, comments, and findings needed to reproduce a review.

> **Security boundary:** Craft & Critique renders **approved components as Web Components with Shadow DOM**. It does **not** execute arbitrary pasted JavaScript or promise DOM inspection of arbitrary websites. Shadow DOM scopes styles and DOM markup, but it does **not** isolate JavaScript globals. Package approval is therefore required before any component code runs in an editor or a read-only review page.

---

## Core Workflow

1. **Submit** — A developer submits a versioned component package to the team registry.
2. **Validate** — Publication checks build and exercise the component against the canvas contract.
3. **Compose** — A teammate places approved instances on a shared board at multiple viewport sizes.
4. **Critique** — Reviewers interact with live components and pin threaded critiques to stable element IDs.
5. **Verify & Share** — The team runs checks and shares a read-only link that reproduces the recorded review.

---

## Application Architecture & Design Specification

### Component Contract & Artboard Context

Each published package supplies:

- A **versioned ESM entry point**
- A **custom element name**
- **Supported properties and states**
- **Design-token inputs**
- Stable **`data-critique-id`** values for critique anchoring
- A **dependency manifest**

The contract also provides an **artboard context** containing:

- Shadow Root
- Portal mount container
- Focus scope
- Event scope
- Viewport dimensions
- Active token values
- Cleanup lifecycle

Approved design-system wrappers consume this context instead of assuming `document.body` or the browser `window` represents the component's viewport.

### Artboard Rendering & Interaction

Each component instance mounts inside its own Shadow Root with scoped style sheets, design tokens, and a local overlay container.

- **Portals and overlays:** The design-system Portal wrapper mounts modals, dropdowns, and tooltips into the artboard's Shadow Root. Publication tests exercise each overlay for styling, positioning, focus behavior, and dismissal. Components requiring a browser top-layer primitive receive an explicit compatibility review because the top layer is not confined to the artboard.
- **DOM queries and focus:** Component code queries its own Shadow Root or uses element references. Focus handling reads the active element through the relevant Shadow Root. Outside-click handling inspects `event.composedPath()` so event retargeting at the Shadow boundary does not misidentify an inside click. Duplicate IDs across artboards are permitted only when queries remain scoped.
- **Events and timers:** Component wrappers register keyboard, pointer, and timer work through an instance scope that cleans up on removal. Canvas shortcuts yield while focus is inside an interactive artboard (for example, Spacebar-to-pan must not hijack typing or button activation). Publication checks flag direct global listeners and timers for review.
- **Inheritance and tokens:** The artboard host sets an explicit baseline for fonts, color, line height, cursor, and other inherited properties, then applies the selected design tokens. Any host reset is tested against token inheritance and accessibility settings rather than applied blindly.
- **Responsive sizing:** Artboard width drives container-based layouts (`container-type: inline-size` and container queries) where supported. Publication checks flag `vw`, `vh`, `min-h-screen`, and similar viewport-dependent rules, then test components at artboard sizes that differ from the browser window. Components requiring real browser viewport semantics are marked incompatible with side-by-side artboards until adapted.
- **Fonts and registered CSS properties:** Publication checks collect `@font-face` and `@property` definitions, verify them across supported browsers, and install required document-level definitions through a controlled registry. Names are scoped or renamed to prevent collisions between packages rather than assuming every at-rule behaves consistently inside Shadow Root style sheets.

### Package Loading, Compatibility & Runtime Safety

- **Immutable module URLs:** Approved packages are built into immutable, fully resolved module URLs and dynamically imported (`import()`) when an instance becomes visible. This avoids mutating import maps during a session; any import map used by the app is restricted to stable application dependencies.
- **Runtime compatibility & side-by-side versions:** Registry ingestion checks each package's Solid and design-system compatibility range, rejecting or rebuilding incompatible runtimes before publication. The registry tests two versions side by side—including their styles, tokens, events, and overlays.
- **Failure boundaries & publication gates:** Each artboard wraps rendering in an error boundary with a visible failure state for recoverable errors. Because JavaScript globals and the event loop are shared, an error boundary cannot contain a synchronous infinite loop or memory leak. Prepublication browser tests therefore enforce execution and memory budgets, run mount/unmount cycles, and reject packages that hang or leak. This is treated as a publication gate, not a guarantee that every future runtime failure can be contained.

### Canvas Coordinates & Inspection

- **Coordinate mapping:** The canvas maintains an explicit mapping between screen, board, artboard, and component coordinates. Critique pins persist a component instance ID, a stable element ID, and a local fallback position. Screen coordinates are recalculated dynamically from the current pan/zoom transform and never stored permanently.
- **Transform-aware bounds:** The inspector converts transformed bounding rectangles through the canvas transform before positioning selection boxes or pins. Simple divide-by-zoom math is used only when the transform is known to be uniform scale and translation. Tests cover zoom levels, pan offsets, scrolling, and resized artboards.
- **Recursive Shadow DOM inspection:** Inspection walks open Shadow Roots recursively, including nested roots inside design-system components. Closed Shadow Roots must expose equivalent critique targets through the component contract. Stable target paths are verified after component updates; missing targets are flagged as needing reattachment.

### Collaboration, Persistence & Storage

- **SolidStart** serves the board UI, authentication, server functions, and read-only review pages.
- **Cloudflare Durable Objects** coordinate one WebSocket room per board, ordered edits, presence, and persisted board state.
- **Transient vs. durable state:** Cursor positions and active selections remain transient; artboard placement, comments, token choices, findings, and review decisions are persisted.
- **Immutable references:** Boards reference immutable package versions instead of copying executable code into board data.
- **On-demand mounting:** Visible artboards mount lazily. Performance testing covers dense boards with active previews, overlays, inspectors, and multiplayer cursors.

### Critique Threads & Automated Checks

Each critique thread records:

- Component instance ID & package version
- Target element ID (marked for reattachment if removed in a newer package version)
- Viewport, theme, and interaction state
- Author, replies, and resolution status

Automated checks execute against rendered states (selected widths, themes, and interactions). The initial check suite covers:

- Color contrast
- Accessible names
- Keyboard focus
- Overflow
- Viewport-dependent layout rules
- Design-token deviations

Every finding stores measured evidence and reproduction settings. Fast checks run in the reviewer's browser, while repeatable publication and review checks run in a controlled browser session. Automated findings are presented as **checks**, not as a complete accessibility certification.

### Read-Only Review Links

Read-only pages load pinned package versions and reproduce the saved board state. SolidStart can stream the page shell and review data while approved interactive components load in the browser. A saved summary of comments and findings remains readable even if a component fails to load. Read-only access prevents board mutations, yet it still runs approved component code—so the same publication gate applies to stakeholder review links.

---

## First Release Scope & Acceptance Criteria

The first release targets:

- Approved component packages
- Shared placement and presence
- Three viewport presets
- Token switching
- Element-anchored comments
- Contrast and overflow checks
- Reproducible read-only review links

### Pre-Release Verification Checklist

- [ ] A modal, dropdown, and tooltip stay styled and usable inside each artboard.
- [ ] Two instances with duplicate internal IDs do not interfere with each other.
- [ ] Removing an artboard cleans up its listeners, timers, and overlays.
- [ ] Canvas shortcuts work without hijacking component interactions.
- [ ] Components behave correctly when artboard and browser viewport sizes differ.
- [ ] Fonts and registered CSS properties work in the supported browsers.
- [ ] Two approved package versions render side by side.
- [ ] Pins and selection boxes stay aligned through pan, zoom, resize, and nested Shadow Roots.
- [ ] A package that hangs during publication testing is rejected.
- [ ] A read-only link reproduces the reviewed versions and findings.

*Deferred for later releases:* Spatial audio and broader component ingestion will be prioritized after observing real team review workflows.

---

## Boilerplate Setup

This repository is a **local starter prototype** built with SolidStart (SolidJS v2) and Cloudflare Workers. It demonstrates the core Shadow DOM artboard, `composedPath()` element inspection, zoom/drag/resize canvas mechanics, local critique threads, and a read-only UI toggle.

### Tech Stack

| Layer | Package / Runtime | Version | Purpose |
| --- | --- | --- | --- |
| UI & Reactivity | `solid-js`, `@solidjs/web` | `^2.0.6` | SolidJS v2 components, stores, signals, and SSR hydration |
| Framework Plugin | `@solidjs/vite-plugin` | `^3.0.1` | Configured with `solid({ start: true, ssr: true })` |
| Edge / SSR Runtime | `@cloudflare/vite-plugin` | `^2.0.1` | Configured with `cloudflare({ viteEnvironment: { name: "ssr" } })` |
| Build & Tooling | `vite`, `typescript`, `wrangler` | `^8.0.0`, `^5.9.0`, `^4.0.0` | Bundling, strict type checking, and Cloudflare Workers tooling |
| Node.js | Node runtime | `>=22` (verified on `v22.18.0`) | Runs Vite via `node --experimental-strip-types` |

### Quick Start

```sh
npm install
npm run dev
```

Open the local URL printed by Vite (bound to `127.0.0.1`).

### Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the Vite dev server on `127.0.0.1` with the Cloudflare SSR environment |
| `npm run check` | Runs TypeScript type checking (`tsc --noEmit`) |
| `npm run build` | Builds the client assets and Cloudflare Workers SSR bundle |
| `npm run preview` | Previews the production build locally on `127.0.0.1` |

### Project Structure

```text
.
├── cloudflare.config.ts        # Cloudflare Workers deployment config (cf/config)
├── vite.config.ts              # Vite config combining Cloudflare SSR and SolidStart plugins
├── tsconfig.json               # Strict TypeScript config targeting ES2022 with @solidjs/web JSX
├── package.json                # Dependencies and npm scripts
├── public/                     # Static public assets directory
└── src/
    ├── Document.tsx            # HTML5 SSR document shell and HydrationScript
    ├── App.tsx                 # Workspace UI, canvas controls, inspection, and critique threads
    ├── style.css               # 3-column responsive workspace styling and artboard chrome
    ├── lib/
    │   └── board.ts            # Board and Pin types, initialBoard state, and storage key
    └── components/
        └── sample-card.ts      # Approved sample Web Component (<critique-sample-card>)
```

### Configuration & Source Reference

- **`cloudflare.config.ts`** — Exports `defineConfig` from `cf/config` for worker `"craft-and-critique"` using entrypoint `"virtual:solid-ssr-handler"`, `compatibilityDate: "2026-12-20"`, and `compatibilityFlags: ["nodejs_compat"]`.
- **`vite.config.ts`** — Configures `cloudflare({ viteEnvironment: { name: "ssr" } })` alongside `solid({ start: true, ssr: true })`.
- **`tsconfig.json`** — Uses `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `jsx: "preserve"`, `jsxImportSource: "@solidjs/web"`, `strict: true`, `noEmit: true`, `skipLibCheck: true`, `lib: ["ES2022", "DOM", "DOM.Iterable"]`, and `types: ["vite/client"]`.
- **`src/Document.tsx`** — Renders the SSR HTML shell (`<html lang="en">`), viewport and theme-color metadata (`#f4f1eb`), title (`Craft & Critique`), and `<HydrationScript />`.
- **`src/lib/board.ts`** — Defines `Pin` (`{ id, target, text, author, resolved }`) and `Board` (`{ x, y, width, zoom, pins }`), exports `initialBoard` (`{ x: 170, y: 125, width: 360, zoom: 1, pins: [] }`), and `storageKey` (`"craft-critique-board-v1"`).
- **`src/components/sample-card.ts`** — Defines the `SampleCard` custom element (`<critique-sample-card>`), attaches an open Shadow Root, injects scoped styles via a constructable `CSSStyleSheet` (`adoptedStyleSheets`), defines a `:host` baseline, supports the `--preview-surface` CSS token, uses container-query typography (`clamp(20px, 5cqw, 28px)`), exposes stable `data-critique-id` targets (`card`, `eyebrow`, `heading`, `description`, `primary-action`, `secondary-action`, `overlay`), mounts a transient status overlay inside `#overlay-root` with a `2800ms` auto-dismiss timer cleared in `disconnectedCallback`, and augments `@solidjs/web` `JSX.IntrinsicElements`.
- **`src/App.tsx`** — Implements the interactive workspace shell using SolidJS `createSignal`, `createStore`, `For`, `Show`, and `onSettled`.
- **`src/style.css`** — Styles the 3-column desktop grid (`210px minmax(0, 1fr) 300px`), responsive breakpoints (`1000px` and `700px`), dotted stage viewport, draggable artboard header, zoom control pill, and right-hand critique panel.

### How the Starter Prototype Works

- **SSR-safe custom element registration:** `App.tsx` dynamically imports `./components/sample-card` inside `onSettled` and calls `registerSampleCard()`, ensuring Web Component registration runs only in the browser.
- **Shadow DOM inspection:** Clicking inside `.artboard-content` walks `event.composedPath()` to locate the nearest `HTMLElement` carrying a `data-critique-id` attribute and selects it in the Critique panel.
- **Uniform-scale canvas math:** The stage renders at `transform: scale(${board.zoom})` with `transform-origin: 0 0`. Dragging uses pointer capture on `.artboard-heading` and divides screen deltas by `board.zoom`. Artboard width steps by `40px` within `240px–600px`; zoom steps by `10%` within `50%–200%`.
- **Container-driven responsiveness:** `<critique-sample-card>` is mounted with `container-type: inline-size`, allowing the component heading (`5cqw`) to respond to the artboard width rather than the browser viewport.
- **Local persistence & read-only mode:** Board position, width, zoom, and critique threads persist to `localStorage` under `craft-critique-board-v1`. Clicking **Copy review link** appends `?review=1` and copies the URL; loading with `?review` disables dragging, resizing, pinning, resolving, and board reset in the UI.

---

## Boilerplate vs. Production Roadmap

| Subsystem | Current Boilerplate | Target Production Architecture |
| --- | --- | --- |
| **Rendering** | Single local `<critique-sample-card>` in an open Shadow Root with scoped overlay | Approved components with full artboard context, portal wrapper, focus/event scopes, font & `@property` registry, and error boundaries |
| **Package Registry** | Local dynamic import inside `src/components/sample-card.ts` | Versioned, immutable ESM URLs; compatibility-range checks; side-by-side version testing; execution & memory publication gates |
| **Canvas & Inspection** | Single artboard, uniform zoom/drag, flat `data-critique-id` selection | Multi-artboard pan/zoom transforms, viewport presets, token switching, recursive open Shadow Root inspection, fallback pin coordinates |
| **Collaboration & Storage** | Browser-only `localStorage` (`craft-critique-board-v1`) | SolidStart auth + server functions paired with Cloudflare Durable Objects (one WebSocket room per board, ordered edits, presence, durable state) |
| **Critique & Checks** | Single-author threads with resolve/reopen; **Checks** tab disabled | Multi-reply threads bound to version/viewport/theme/state with reattachment tracking; automated contrast, a11y, focus, overflow, viewport-unit, and token checks |
| **Review Links** | `?review=1` query flag toggling client UI read-only mode (data stays local) | Streaming SolidStart read-only pages loading pinned package versions and persisted board state with readable fallback summaries |

---

## Security Reminder

Do not import arbitrary URLs or paste executable code snippets into the shared runtime. Always gate component packages through the publication and compatibility review workflow before rendering them in editor or read-only review sessions.
