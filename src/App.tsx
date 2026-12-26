import { createSignal, createStore, For, onSettled, Show } from "solid-js";
import { initialBoard, storageKey, type Board, type Pin } from "./lib/board";
import "./style.css";

export default function App() {
  const [board, setBoard] = createStore<Board>(structuredClone(initialBoard));
  const [selected, setSelected] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [review, setReview] = createSignal(false);
  let dragging: { x: number; y: number; left: number; top: number } | null = null;

  onSettled(() => {
    void import("./components/sample-card").then(({ registerSampleCard }) => registerSampleCard());
    const params = new URLSearchParams(location.search);
    setReview(params.has("review"));
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) setBoard((state) => Object.assign(state, JSON.parse(saved) as Board));
    } catch { /* A corrupt local draft should not block the canvas. */ }
  });

  const persist = () => {
    try { localStorage.setItem(storageKey, JSON.stringify(board)); } catch { /* Storage may be unavailable. */ }
  };
  const update = (key: "x" | "y" | "width" | "zoom", value: number) => {
    setBoard((state) => { state[key] = value; });
    onSettled(persist);
  };
  const startDrag = (event: PointerEvent) => {
    if (review()) return;
    dragging = { x: event.clientX, y: event.clientY, left: board.x, top: board.y };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: PointerEvent) => {
    if (!dragging) return;
    update("x", dragging.left + (event.clientX - dragging.x) / board.zoom);
    update("y", dragging.top + (event.clientY - dragging.y) / board.zoom);
  };
  const inspect = (event: MouseEvent) => {
    if (review()) return;
    const target = event.composedPath().find((node) => node instanceof HTMLElement && node.hasAttribute("data-critique-id")) as HTMLElement | undefined;
    if (target) { event.preventDefault(); setSelected(target.dataset.critiqueId ?? null); }
  };
  const addPin = () => {
    const text = draft().trim();
    const target = selected();
    if (!text || !target) return;
    const pin: Pin = { id: crypto.randomUUID(), target, text, author: "You", resolved: false };
    setBoard((state) => { state.pins.push(pin); });
    setDraft("");
    onSettled(persist);
  };
  const share = async () => {
    const url = new URL(location.href);
    url.searchParams.set("review", "1");
    await navigator.clipboard.writeText(url.toString());
    alert("Review link copied. This starter stores boards locally; shared persistence is the next integration step.");
  };

  return (
    <div class="app">
      <header class="topbar">
        <div class="brand"><span class="brand-mark">✳</span><span>craft<span class="brand-light">&</span>critique</span></div>
        <span class="top-divider" />
        <div class="project-name"><span class="project-dot" /> Component review / Welcome card <span class="chevron">⌄</span></div>
        <div class="top-spacer" />
        <span class="local-badge">LOCAL DRAFT</span>
        <button class="share-button" onClick={share}>↗ <span>Copy review link</span></button>
      </header>
      <div class="workspace">
        <aside class="left-rail">
          <div class="rail-title">WORKSPACE</div>
          <button class="rail-item active"><span>▦</span> Canvas</button>
          <button class="rail-item" disabled><span>◫</span> Components <small>soon</small></button>
          <button class="rail-item" disabled><span>◉</span> Tokens <small>soon</small></button>
          <div class="rail-rule" />
          <div class="rail-title">THIS BOARD</div>
          <div class="board-tree"><span>▣</span> Welcome card <span class="tree-count">1</span></div>
          <div class="rail-bottom"><span class="avatar">Y</span><div><strong>Your workspace</strong><small>Starter project</small></div></div>
        </aside>
        <main class="main">
          <div class="canvas-toolbar"><div><strong>Component canvas</strong><span>Inspect a live component, then pin feedback to an element.</span></div><div class="toolbar-actions"><span class="mode-pill">{review() ? "READ ONLY" : "EDIT MODE"}</span><button onClick={() => update("width", Math.max(240, board.width - 40))} disabled={review()}>Narrower</button><button onClick={() => update("width", Math.min(600, board.width + 40))} disabled={review()}>Wider</button><button onClick={() => { setBoard((state) => Object.assign(state, structuredClone(initialBoard))); onSettled(persist); setSelected(null); }} disabled={review()}>Reset board</button></div></div>
          <div class="stage-viewport">
            <div class="stage-grid" style={{ transform: `scale(${board.zoom})`, "transform-origin": "0 0" }}>
              <div class="stage-label">DESIGN REVIEW / 001</div>
              <div class="artboard" style={{ left: `${board.x}px`, top: `${board.y}px`, width: `${board.width}px` }}>
                <div class="artboard-heading" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={() => dragging = null}>
                  <span class="artboard-icon">◧</span><span>Welcome card</span><span class="artboard-version">v1.0.0</span><span class="drag-hint">⋮⋮</span>
                </div>
                <div class="artboard-content" onClick={inspect}>
                  <critique-sample-card style={{ display: "block", "container-type": "inline-size" }} />
                </div>
                <div class="artboard-footer"><span>{board.width} × auto</span><span>OPEN SHADOW ROOT</span></div>
              </div>
            </div>
            <div class="zoom-control"><button onClick={() => update("zoom", Math.max(.5, +(board.zoom - .1).toFixed(1)))}>−</button><span>{Math.round(board.zoom * 100)}%</span><button onClick={() => update("zoom", Math.min(2, +(board.zoom + .1).toFixed(1)))}>+</button></div>
          </div>
        </main>
        <aside class="right-panel">
          <div class="panel-tabs"><button class="current">Critique <span>{board.pins.length}</span></button><button disabled>Checks</button></div>
          <div class="panel-body">
            <div class="panel-eyebrow">PINNED FEEDBACK</div>
            <Show when={selected()} fallback={<div class="empty-state"><div class="empty-icon">⌖</div><h3>Select an element</h3><p>Click a heading, paragraph, or button in the live component to anchor feedback.</p></div>}>
              <div class="selection-card"><span>SELECTED ELEMENT</span><strong>{selected()}</strong><small>Welcome card · v1.0.0</small></div>
              <Show when={!review()}><label class="comment-label" for="comment">Add a critique</label><textarea id="comment" placeholder="What should the team consider?" value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} /><button class="pin-button" onClick={addPin} disabled={!draft().trim()}>Pin comment →</button></Show>
            </Show>
            <div class="comments-heading">Threads <span>{board.pins.length}</span></div>
            <For each={board.pins}>{(pin) => <div class="thread"><div class="thread-top"><span class="thread-target">⌖ {pin.target}</span><span>{pin.resolved ? "Resolved" : "Open"}</span></div><p>{pin.text}</p><div class="thread-author"><span class="avatar small">Y</span>{pin.author}</div><Show when={!review()}><button class="resolve" onClick={() => { setBoard((state) => { const item = state.pins.find((entry) => entry.id === pin.id); if (item) item.resolved = !item.resolved; }); onSettled(persist); }}>{pin.resolved ? "Reopen" : "Resolve"}</button></Show></div>}</For>
            <Show when={board.pins.length === 0}><p class="no-threads">No critique threads yet.</p></Show>
          </div>
          <div class="panel-note">This starter saves to this browser. Collaboration, registry approval, and automated checks are integration milestones.</div>
        </aside>
      </div>
    </div>
  );
}
