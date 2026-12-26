const css = `
  :host { display:block; box-sizing:border-box; font-family:Inter,ui-sans-serif,system-ui,sans-serif; color:var(--preview-ink,#17221c); cursor:default; }
  *, *::before, *::after { box-sizing:border-box; }
  .surface { min-height:270px; background:var(--preview-surface,#fff); border:1px solid var(--preview-border,#e0e5dd); border-radius:18px; padding:22px; box-shadow:0 14px 32px #183e2512; position:relative; color:var(--preview-ink,#17221c); transition:background-color .16s ease,color .16s ease,border-color .16s ease; }
  .eyebrow { color:var(--preview-accent,#4a8060); font-size:11px; font-weight:800; letter-spacing:.13em; text-transform:uppercase; }
  h2 { font-size:clamp(20px,5cqw,28px); letter-spacing:-.045em; margin:13px 0 8px; line-height:1.1; color:var(--preview-ink,#17221c); }
  p { color:var(--preview-muted,#607168); font-size:13px; line-height:1.5; margin:0 0 22px; }
  .actions { display:flex; gap:8px; flex-wrap:wrap; }
  button { border:0; border-radius:9px; padding:10px 14px; font:inherit; font-size:12px; font-weight:700; cursor:pointer; }
  .primary { background:var(--preview-accent,#255b39); color:#fff; }
  .secondary { color:var(--preview-accent,#255b39); background:var(--preview-accent-soft,#e8f1e9); }
  button:focus-visible { outline:3px solid #ecab46; outline-offset:2px; }
  .overlay { position:absolute; right:14px; bottom:14px; padding:12px; border-radius:10px; background:#173a28; color:white; font-size:12px; box-shadow:0 8px 20px #0003; }
`;

export class SampleCard extends HTMLElement {
  private root: ShadowRoot;
  private overlayTimer: number | undefined;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    this.root.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.root.innerHTML = `<section class="surface" data-critique-id="card"><div class="eyebrow" data-critique-id="eyebrow">New release</div><h2 data-critique-id="heading">A calmer way to plan your day.</h2><p data-critique-id="description">Bring your notes, tasks, and ideas into one focused place.</p><div class="actions"><button class="primary" data-critique-id="primary-action">Get started</button><button class="secondary" data-critique-id="secondary-action">Learn more</button></div><div id="overlay-root"></div></section>`;
    this.root.querySelector(".secondary")?.addEventListener("click", this.showOverlay);
  }

  disconnectedCallback() {
    this.root.querySelector(".secondary")?.removeEventListener("click", this.showOverlay);
    if (this.overlayTimer !== undefined) {
      window.clearTimeout(this.overlayTimer);
      this.overlayTimer = undefined;
    }
  }

  private showOverlay = () => {
    const mount = this.root.getElementById("overlay-root");
    if (!mount) return;
    mount.innerHTML = `<div class="overlay" role="status" data-critique-id="overlay">An overlay mounted inside this artboard.</div>`;
    if (this.overlayTimer !== undefined) window.clearTimeout(this.overlayTimer);
    this.overlayTimer = window.setTimeout(() => {
      if (mount.isConnected) mount.replaceChildren();
    }, 2800);
  };
}

export function registerSampleCard() {
  if (!customElements.get("critique-sample-card")) {
    customElements.define("critique-sample-card", SampleCard);
  }
}

declare module "@solidjs/web" {
  namespace JSX {
    interface IntrinsicElements {
      "critique-sample-card": HTMLAttributes<HTMLElement>;
    }
  }
}
