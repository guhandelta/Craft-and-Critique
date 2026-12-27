import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { AuditEntry } from "./lib/audit";
import type { AuthUser } from "./lib/auth";
import {
  createInitialBoard,
  DEFAULT_BOARD_ID,
  INSTANCE_SCHEMA_VERSION,
  MAX_INSTANCE_WIDTH,
  MIN_INSTANCE_WIDTH,
  OPERATION_SCHEMA_VERSION,
  TOKEN_PRESET_IDS,
  TOKEN_THEMES,
  type Board,
  type ComponentInstance,
  type Pin,
  type TokenPresetId,
} from "./lib/board";
import { createCheckQueue } from "./lib/check-queue";
import {
  CHECK_RULE_CATALOG,
  CHECK_RULE_IDS,
  evaluateAccessibleName,
  evaluateHorizontalOverflow,
  evaluateKeyboardFocus,
  evaluateTextContrast,
  evaluateTokenDeviation,
  summarizeCheckRunOutcome,
  type CheckContext,
  type CheckFinding,
  type FindingStatus,
} from "./lib/checks";
import {
  boardToArtboard,
  computePinAnchor,
  screenRectToBoardRect,
  screenToBoard,
  type CanvasTransform,
  type Rect,
} from "./lib/coordinates";
import { previewUpgradeDetachedPins, type HistoryEntry } from "./lib/history";
import {
  collectShadowTargets,
  findTargetInShadowTree,
  resolveTargetFromComposedPath,
  type InspectableNode,
} from "./lib/inspector";
import { evaluatePerfBudget, type BudgetResult } from "./lib/perf-budget";
import {
  BOARD_ROLES,
  canCommentOnBoard,
  canCreateShareLinks,
  canEditBoard,
  canExportBoard,
  canManageMembers,
  canPerformOperation,
  canPublishPackages,
  canViewAudit,
  type BoardRole,
  type MemberSummary,
} from "./lib/permissions";
import {
  PRESENCE_THROTTLE_MS,
  pruneExpiredPresence,
  removePresence,
  shouldThrottlePresence,
  upsertPresence,
  type PresenceEntry,
} from "./lib/presence";
import { applyOperation, applyReplay, type Operation, type RoomMessage } from "./lib/protocol";
import {
  isImmutableBundleUrl,
  SAMPLE_REJECTED_PUBLISH_MANIFEST,
  SAMPLE_VALID_PUBLISH_MANIFEST,
  type PublicationReport,
  type RegistryPackage,
} from "./lib/registry";
import { isShareToken } from "./lib/share";
import { recordReconnect, type RoomMetrics } from "./lib/telemetry";
import {
  clearUnsentOps,
  enqueueUnsentOp,
  loadUnsentOps,
  removeUnsentOp,
  unsentBufferKey,
} from "./lib/unsent-buffer";
import "./style.css";

type SeededUserOption = { userId: string; name: string; email: string; role: BoardRole };
type AuthMeResponse = {
  authenticated: boolean;
  user: AuthUser | null;
  devAuthEnabled: boolean;
  seededUsers?: SeededUserOption[];
};
type SelectedTarget = { instanceId: string; target: string; path: string[] };
type UpgradePreview = { pkg: RegistryPackage; instance: ComponentInstance; attached: Pin[]; detached: Pin[] };

const DRAG_SEND_INTERVAL_MS = 50;
const BOARD_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const loadedBundles = new Map<string, Promise<void>>();
const checkQueue = createCheckQueue(2);

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

async function loadApprovedBundle(
  bundleUrl: string,
  shareToken: string | null,
  boardId: string,
): Promise<void> {
  if (!isImmutableBundleUrl(bundleUrl)) {
    throw new Error("Blocked non-immutable or unapproved bundle URL");
  }
  const existing = loadedBundles.get(bundleUrl);
  if (existing) return existing;
  const importUrl = shareToken
    ? `${bundleUrl}?board=${encodeURIComponent(boardId)}&share=${encodeURIComponent(shareToken)}`
    : bundleUrl;
  const task = import(/* @vite-ignore */ importUrl).then(() => undefined);
  loadedBundles.set(bundleUrl, task);
  try {
    await task;
  } catch (err) {
    loadedBundles.delete(bundleUrl);
    throw err;
  }
}

function resolveEffectiveBackground(el: Element): string {
  let node: Node | null = el;
  while (node) {
    if (node instanceof Element) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") return bg;
    }
    node = node instanceof ShadowRoot ? node.host : node.parentNode;
  }
  return "rgb(255, 255, 255)";
}

function hasFocusRuleInRoot(root: ShadowRoot | null): boolean {
  if (!root) return false;
  try {
    for (const sheet of root.adoptedStyleSheets ?? []) {
      for (const rule of sheet.cssRules) {
        if (rule.cssText.includes(":focus-visible") || rule.cssText.includes(":focus")) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

function ArtboardComponentHost(props: {
  instance: ComponentInstance;
  boardId: string;
  shareToken: string | null;
  getViewport: () => HTMLElement | undefined;
  onMounted: (el: HTMLElement | null) => void;
  onPerf: (result: BudgetResult) => void;
}) {
  let wrapper!: HTMLDivElement;
  let container!: HTMLDivElement;
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [visible, setVisible] = createSignal(false);
  const [retryTick, setRetryTick] = createSignal(0);
  let activeEl: HTMLElement | null = null;
  let mountedKey = "";

  const applyTokens = (el: HTMLElement | null, preset: TokenPresetId) => {
    if (!el) return;
    for (const [k, v] of Object.entries(TOKEN_THEMES[preset].vars)) {
      el.style.setProperty(k, v);
    }
  };

  onSettled(() => {
    if (typeof IntersectionObserver === "undefined" || !wrapper) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: props.getViewport() ?? null, rootMargin: "120px" },
    );
    observer.observe(wrapper);
    return () => {
      observer.disconnect();
      activeEl = null;
      mountedKey = "";
      props.onMounted(null);
    };
  });

  const bundleKey = createMemo(() => {
    if (!visible()) return "";
    return `${props.instance.tagName}|${props.instance.bundleUrl}|${props.shareToken ?? ""}|${retryTick()}`;
  });

  createEffect(bundleKey, (key) => {
    if (!key) return;
    if (mountedKey === key && activeEl && activeEl.isConnected) {
      applyTokens(activeEl, props.instance.tokenPreset);
      return;
    }
    const [tag, url, share] = key.split("|");
    let cancelled = false;
    const t0 = performance.now();
    setLoading(true);
    setError(null);

    void loadApprovedBundle(url, share || null, props.boardId)
      .then(() => {
        if (cancelled || !container) return;
        if (mountedKey === key && activeEl && activeEl.isConnected) {
          applyTokens(activeEl, props.instance.tokenPreset);
          setLoading(false);
          return;
        }
        const el = document.createElement(tag);
        el.style.display = "block";
        el.style.containerType = "inline-size";
        applyTokens(el, props.instance.tokenPreset);
        container.replaceChildren(el);
        activeEl = el;
        mountedKey = key;
        props.onMounted(el);
        props.onPerf(evaluatePerfBudget("mountMs", performance.now() - t0));
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load component bundle");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  });

  createEffect(
    () => props.instance.tokenPreset,
    (preset) => {
      applyTokens(activeEl, preset);
    },
  );

  return (
    <div
      class="artboard-host"
      ref={wrapper}
      data-mounted={!visible() ? "placeholder" : error() ? "error" : loading() ? "loading" : "live"}
    >
      <Show when={!visible()}>
        <div class="bundle-placeholder">Off-screen preview — scroll into view to mount</div>
      </Show>
      <Show when={visible() && loading() && !error()}>
        <div class="bundle-loading">Loading v{props.instance.packageVersion}…</div>
      </Show>
      <Show when={error()}>
        {(msg) => (
          <div class="bundle-error" role="alert">
            <strong>Component failed to load</strong>
            <small>{msg()}</small>
            <button class="resolve" onClick={() => setRetryTick((n) => n + 1)}>
              Retry mount
            </button>
          </div>
        )}
      </Show>
      <div ref={container} class="artboard-mount" />
    </div>
  );
}

export default function App() {
  const [boardId, setBoardId] = createSignal(DEFAULT_BOARD_ID);
  const [shareToken, setShareToken] = createSignal<string | null>(null);
  const [shareError, setShareError] = createSignal<string | null>(null);
  const [lastShare, setLastShare] = createSignal<{ id: string; url: string } | null>(null);

  const [authLoaded, setAuthLoaded] = createSignal(false);
  const [devAuthEnabled, setDevAuthEnabled] = createSignal(false);
  const [seededUsers, setSeededUsers] = createSignal<SeededUserOption[]>([]);
  const [user, setUser] = createSignal<AuthUser | null>(null);
  const [role, setRole] = createSignal<BoardRole | null>(null);
  const [members, setMembers] = createSignal<MemberSummary[]>([]);
  const [showMembers, setShowMembers] = createSignal(false);

  const [board, setBoard] = createSignal<Board>(createInitialBoard(DEFAULT_BOARD_ID));
  const [revision, setRevision] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [panX, setPanX] = createSignal(0);
  const [panY, setPanY] = createSignal(0);
  const [review, setReview] = createSignal(false);
  const [connected, setConnected] = createSignal(false);
  const [reconnectLoop, setReconnectLoop] = createSignal(false);
  const [unsentCount, setUnsentCount] = createSignal(0);
  const [lastPerf, setLastPerf] = createSignal<BudgetResult | null>(null);

  const [rightTab, setRightTab] = createSignal<"critique" | "checks">("critique");
  const [showComponents, setShowComponents] = createSignal(false);
  const [showOps, setShowOps] = createSignal(false);
  const [opsTab, setOpsTab] = createSignal<"history" | "backup" | "audit">("history");
  const [historyList, setHistoryList] = createSignal<HistoryEntry[]>([]);
  const [auditList, setAuditList] = createSignal<AuditEntry[]>([]);
  const [metrics, setMetrics] = createSignal<RoomMetrics | null>(null);

  const [packages, setPackages] = createSignal<RegistryPackage[]>([]);
  const [upgradePreview, setUpgradePreview] = createSignal<UpgradePreview | null>(null);
  const [manifestDraft, setManifestDraft] = createSignal(
    JSON.stringify(SAMPLE_VALID_PUBLISH_MANIFEST, null, 2),
  );
  const [publishReport, setPublishReport] = createSignal<PublicationReport | null>(null);
  const [publishStatus, setPublishStatus] = createSignal<string | null>(null);

  const [selected, setSelected] = createSignal<SelectedTarget | null>(null);
  const [selectedInstanceId, setSelectedInstanceId] = createSignal<string | null>(null);
  const [reattachingPinId, setReattachingPinId] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [replyDrafts, setReplyDrafts] = createSignal<Record<string, string>>({});
  const [triageReasons, setTriageReasons] = createSignal<Record<string, string>>({});
  const [checkError, setCheckError] = createSignal<string | null>(null);
  const [checksRunning, setChecksRunning] = createSignal(false);
  const [peers, setPeers] = createSignal<Record<string, PresenceEntry>>({});
  const [toast, setToast] = createSignal<string | null>(null);
  const [overlayTick, setOverlayTick] = createSignal(0);

  // Plain JS mirrors to avoid async signal flush races in SolidJS v2.
  let currentBoardId = DEFAULT_BOARD_ID;
  let currentShareToken: string | null = null;
  let currentUser: AuthUser | null = null;
  let currentRole: BoardRole | null = null;
  let currentBoard: Board = createInitialBoard(DEFAULT_BOARD_ID);
  let currentRevision = 0;
  let currentPeers: Record<string, PresenceEntry> = {};
  let currentSelected: SelectedTarget | null = null;
  let currentSelectedInstanceId: string | null = null;
  let currentReview = false;
  let currentZoom = 1;
  let currentPanX = 0;
  let currentPanY = 0;
  let currentReattachingPinId: string | null = null;
  let reconnectTimestamps: number[] = [];

  const hostElements = new Map<string, HTMLElement>();

  const bumpOverlay = () => setOverlayTick((n) => n + 1);
  const scheduleOverlayMeasure = () => {
    bumpOverlay();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(bumpOverlay);
  };

  const writeBoardId = (next: string) => { currentBoardId = next; setBoardId(next); };
  const writeShareToken = (next: string | null) => { currentShareToken = next; setShareToken(next); };
  const writeUser = (next: AuthUser | null) => { currentUser = next; setUser(next); };
  const writeRole = (next: BoardRole | null) => { currentRole = next; setRole(next); };
  const writeBoard = (next: Board) => { currentBoard = next; setBoard(next); scheduleOverlayMeasure(); };
  const writeRevision = (next: number) => { currentRevision = next; setRevision(next); };
  const writePeers = (next: Record<string, PresenceEntry>) => { currentPeers = next; setPeers(next); };
  const writeSelected = (next: SelectedTarget | null) => {
    currentSelected = next;
    setSelected(next);
    if (next) {
      currentSelectedInstanceId = next.instanceId;
      setSelectedInstanceId(next.instanceId);
    }
    bumpOverlay();
  };
  const writeReview = (next: boolean) => { currentReview = next; setReview(next); };
  const writeZoom = (next: number) => { currentZoom = next; setZoom(next); scheduleOverlayMeasure(); };
  const writePan = (x: number, y: number) => { currentPanX = x; currentPanY = y; setPanX(x); setPanY(y); scheduleOverlayMeasure(); };
  const writeReattaching = (pinId: string | null) => { currentReattachingPinId = pinId; setReattachingPinId(pinId); };

  let socket: WebSocket | undefined;
  let reconnectTimer: number | undefined;
  let expiryTimer: number | undefined;
  let toastTimer: number | undefined;
  let resizeObserver: ResizeObserver | undefined;
  let retry = 0;
  let disposed = false;
  let hasConnectedOnce = false;
  let clientId = "";
  let stage: HTMLDivElement | undefined;
  let lastPresenceAt = 0;
  let lastPointer = { x: 0, y: 0 };
  let lastDragSentAt = 0;
  let spaceHeld = false;
  let panning: { startX: number; startY: number; originX: number; originY: number } | null = null;
  let dragging: {
    instanceId: string;
    startX: number;
    startY: number;
    left: number;
    top: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null = null;

  const instanceIds = createMemo(() => board().instances.map((item) => item.id));
  const activeInstance = createMemo<ComponentInstance | undefined>(() => {
    const selId = selectedInstanceId();
    const list = board().instances;
    return list.find((item) => item.id === selId) ?? list[0];
  });
  const canEdit = createMemo(() => !review() && !shareToken() && canEditBoard(role()));
  const canComment = createMemo(() => !review() && !shareToken() && canCommentOnBoard(role()));
  const isOwner = createMemo(() => !review() && !shareToken() && canManageMembers(role()));
  const canPublish = createMemo(() => !review() && !shareToken() && canPublishPackages(role()));
  const canShare = createMemo(() => !review() && !shareToken() && canCreateShareLinks(role()));
  const canOps = createMemo(() => !review() && !shareToken() && canExportBoard(role()));
  const canAudit = createMemo(() => !review() && !shareToken() && canViewAudit(role()));

  const getTransform = (): CanvasTransform => {
    const rect = stage?.getBoundingClientRect();
    return {
      panX: currentPanX,
      panY: currentPanY,
      zoom: currentZoom,
      scrollLeft: stage?.scrollLeft ?? 0,
      scrollTop: stage?.scrollTop ?? 0,
      viewportLeft: rect?.left ?? 0,
      viewportTop: rect?.top ?? 0,
    };
  };

  const pinAnchors = createMemo(() => {
    overlayTick();
    const t = getTransform();
    const current = board();
    return current.pins.map((pin) => {
      const inst = current.instances.find((item) => item.id === pin.instanceId);
      const host = inst ? hostElements.get(inst.id) : undefined;
      const targetEl =
        host && !pin.needsReattachment
          ? findTargetInShadowTree(host as unknown as InspectableNode, pin.target, pin.targetPath)
          : null;
      const rect = targetEl?.getBoundingClientRect?.() ?? null;
      const anchor = computePinAnchor(
        rect,
        { x: inst?.x ?? 0, y: inst?.y ?? 0 },
        { x: pin.fallbackX, y: pin.fallbackY },
        t,
      );
      return { pin, x: anchor.x, y: anchor.y, anchored: anchor.anchored };
    });
  });

  const selectionBox = createMemo<Rect | null>(() => {
    overlayTick();
    const sel = selected();
    if (!sel) return null;
    const host = hostElements.get(sel.instanceId);
    if (!host) return null;
    const targetEl = findTargetInShadowTree(host as unknown as InspectableNode, sel.target, sel.path);
    const rect = targetEl?.getBoundingClientRect?.();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return screenRectToBoardRect(rect, getTransform());
  });

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(null), 3500);
  };

  const apiQuery = () =>
    currentShareToken
      ? `?board=${encodeURIComponent(currentBoardId)}&share=${encodeURIComponent(currentShareToken)}`
      : "";

  const bufferKey = (targetUser: AuthUser | null = currentUser) => {
    if (!targetUser || currentShareToken) return null;
    return unsentBufferKey(currentBoardId, targetUser.id);
  };

  const refreshUnsentCount = (targetUser: AuthUser | null = currentUser) => {
    const key = bufferKey(targetUser);
    setUnsentCount(key ? loadUnsentOps(safeLocalStorage(), key).length : 0);
  };

  const applyServerSnapshot = (message: Extract<RoomMessage, { type: "snapshot" }>) => {
    writeBoard(message.board);
    writeRevision(message.revision);
    writeRole(message.role);
    setMembers(message.members);
    if (message.shareMode) writeReview(true);
    const nextPeers: Record<string, PresenceEntry> = {};
    for (const entry of message.presence) {
      if (entry.clientId !== clientId) nextPeers[entry.clientId] = entry;
    }
    writePeers(nextPeers);
  };

  const applyPendingBufferLocally = (ops: Operation[]) => {
    if (ops.length === 0) return;
    let next = currentBoard;
    for (const op of ops) next = applyOperation(next, op);
    writeBoard(next);
  };

  const flushUnsentOps = () => {
    const key = bufferKey();
    if (!key || socket?.readyState !== WebSocket.OPEN) return;
    const pending = loadUnsentOps(safeLocalStorage(), key);
    setUnsentCount(pending.length);
    for (const op of pending) {
      socket.send(JSON.stringify({ type: "operation", op }));
    }
  };

  const fetchSnapshot = async (): Promise<Extract<RoomMessage, { type: "snapshot" }> | null> => {
    try {
      const response = await fetch(`/api/boards/${currentBoardId}/snapshot${apiQuery()}`, { cache: "no-store" });
      if (response.status === 410) {
        setShareError("This board has been deleted by its owner.");
        disconnectRoom();
        return null;
      }
      if (response.status === 401) {
        if (currentShareToken) {
          setShareError("This share link is invalid, expired, or has been revoked.");
        } else {
          writeUser(null);
          writeRole(null);
        }
        disconnectRoom();
        return null;
      }
      if (!response.ok) return null;
      return (await response.json()) as Extract<RoomMessage, { type: "snapshot" }>;
    } catch {
      return null;
    }
  };

  const fetchReplay = async (sinceRevision: number): Promise<void> => {
    try {
      const sep = currentShareToken ? `&share=${encodeURIComponent(currentShareToken)}` : "";
      const response = await fetch(`/api/boards/${currentBoardId}/operations?since=${sinceRevision}${sep}`, {
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = (await response.json()) as Extract<RoomMessage, { type: "replay" }>;
      if (data.operations.length > 0) {
        const result = applyReplay(currentBoard, currentRevision, data.operations);
        writeBoard(result.board);
        writeRevision(result.revision);
      }
    } catch {
      /* offline */
    }
  };

  const fetchPackages = async () => {
    try {
      const response = await fetch(`/api/packages${apiQuery()}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as { packages: RegistryPackage[] };
      setPackages(data.packages);
    } catch {
      /* transient error */
    }
  };

  const fetchOpsData = async () => {
    try {
      const histRes = await fetch(`/api/boards/${currentBoardId}/history`, { cache: "no-store" });
      if (histRes.ok) {
        const h = (await histRes.json()) as { history: HistoryEntry[] };
        setHistoryList(h.history);
      }
      if (canAudit()) {
        const [auditRes, metricsRes] = await Promise.all([
          fetch(`/api/boards/${currentBoardId}/audit`, { cache: "no-store" }),
          fetch(`/api/boards/${currentBoardId}/metrics`, { cache: "no-store" }),
        ]);
        if (auditRes.ok) {
          const a = (await auditRes.json()) as { entries: AuditEntry[] };
          setAuditList(a.entries);
        }
        if (metricsRes.ok) {
          const m = (await metricsRes.json()) as { metrics: RoomMetrics };
          setMetrics(m.metrics);
        }
      }
    } catch {
      /* ignore */
    }
  };

  const restoreHistory = async (targetRevision: number) => {
    try {
      const res = await fetch(`/api/boards/${currentBoardId}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRevision }),
      });
      if (res.ok) {
        showToast(`Restored board to revision ${targetRevision}`);
        void fetchOpsData();
      } else {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(err.error || "Unable to restore revision");
      }
    } catch {
      showToast("Network error while restoring revision");
    }
  };

  const exportBackup = async () => {
    try {
      const res = await fetch(`/api/boards/${currentBoardId}/export`, { cache: "no-store" });
      if (!res.ok) {
        showToast("Unable to export backup");
        return;
      }
      const backup = (await res.json()) as { sha256: string; revision: number };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${currentBoardId}-rev-${backup.revision}-backup.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported verified backup (${backup.sha256.slice(0, 10)})`);
    } catch {
      showToast("Network error while exporting backup");
    }
  };

  const disconnectRoom = () => {
    if (reconnectTimer !== undefined) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try { socket.close(); } catch { /* already closed */ }
      socket = undefined;
    }
    setConnected(false);
    writePeers({});
  };

  const connectRoom = async (expectedUser: AuthUser | null = currentUser) => {
    if (disposed || (!currentShareToken && (!expectedUser || currentUser?.id !== expectedUser.id))) return;
    disconnectRoom();

    const snap = await fetchSnapshot();
    if (disposed) return;
    if (!currentShareToken && (!expectedUser || currentUser?.id !== expectedUser.id)) return;
    if (currentShareToken && !snap) return;

    const key = bufferKey(expectedUser);
    const pendingBeforeOpen = key ? loadUnsentOps(safeLocalStorage(), key) : [];
    setUnsentCount(pendingBeforeOpen.length);

    if (snap) {
      if (hasConnectedOnce && snap.revision > currentRevision) {
        await fetchReplay(currentRevision);
        if (snap.revision > currentRevision) applyServerSnapshot(snap);
      } else {
        applyServerSnapshot(snap);
      }
      applyPendingBufferLocally(pendingBeforeOpen);
    }

    const url = new URL(`/api/boards/${currentBoardId}`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("client", clientId);
    url.searchParams.set("since", String(currentRevision));
    if (hasConnectedOnce) url.searchParams.set("reconnect", "1");
    if (currentShareToken) url.searchParams.set("share", currentShareToken);

    const ws = new WebSocket(url);
    socket = ws;

    ws.onopen = () => {
      retry = 0;
      hasConnectedOnce = true;
      setConnected(true);
      setReconnectLoop(false);
      flushUnsentOps();
    };

    ws.onmessage = (event) => {
      let message: RoomMessage;
      try {
        message = JSON.parse(event.data as string) as RoomMessage;
      } catch {
        return;
      }
      if (message.type === "snapshot") {
        applyServerSnapshot(message);
        const currentKey = bufferKey();
        if (currentKey) {
          const pending = loadUnsentOps(safeLocalStorage(), currentKey);
          setUnsentCount(pending.length);
          applyPendingBufferLocally(pending);
        }
        return;
      }
      if (message.type === "replay") {
        const replayed = applyReplay(currentBoard, currentRevision, message.operations);
        writeBoard(replayed.board);
        writeRevision(replayed.revision);
        return;
      }
      if (message.type === "applied") {
        const currentKey = bufferKey();
        if (currentKey) {
          const remaining = removeUnsentOp(safeLocalStorage(), currentKey, message.op.id);
          setUnsentCount(remaining.length);
        }
        writeBoard(applyOperation(currentBoard, message.op));
        if (message.revision > currentRevision) writeRevision(message.revision);
        if (message.conflict) showToast(message.conflict.message);
        return;
      }
      if (message.type === "presence") {
        if (message.entry.clientId !== clientId) {
          writePeers(upsertPresence(currentPeers, message.entry));
        }
        return;
      }
      if (message.type === "presence-left") {
        writePeers(removePresence(currentPeers, message.clientId));
        return;
      }
      if (message.type === "members-updated") {
        setMembers(message.members);
        writeRole(message.role);
        return;
      }
      if (message.type === "error") {
        if (message.opId) {
          const currentKey = bufferKey();
          if (currentKey) {
            const remaining = removeUnsentOp(safeLocalStorage(), currentKey, message.opId);
            setUnsentCount(remaining.length);
          }
          void fetchSnapshot().then((latest) => {
            if (latest) applyServerSnapshot(latest);
          });
        }
        showToast(message.message);
      }
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      setConnected(false);
      writePeers({});
      if (!disposed && (currentUser || currentShareToken)) {
        const loop = recordReconnect(reconnectTimestamps, Date.now());
        reconnectTimestamps = loop.nextTimestamps;
        if (loop.loopDetected) setReconnectLoop(true);
        const delay = Math.min(10_000, 500 * 2 ** retry++) + Math.random() * 250;
        reconnectTimer = window.setTimeout(() => void connectRoom(currentUser), delay);
      }
    };
  };

  const loadSession = async () => {
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store" });
      const data = (await response.json()) as AuthMeResponse;
      setDevAuthEnabled(data.devAuthEnabled);
      setSeededUsers(data.seededUsers ?? []);
      writeUser(data.user);
      if (data.user) {
        await connectRoom(data.user);
        void fetchPackages();
      }
    } catch {
      writeUser(null);
    } finally {
      setAuthLoaded(true);
    }
  };

  const signIn = async (userId: string) => {
    try {
      const response = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        showToast(body?.error || "Sign-in failed");
        return;
      }
      const data = (await response.json()) as { user: AuthUser };
      hasConnectedOnce = false;
      reconnectTimestamps = [];
      setReconnectLoop(false);
      writeUser(data.user);
      refreshUnsentCount(data.user);
      await connectRoom(data.user);
      void fetchPackages();
    } catch {
      showToast("Unable to reach authentication endpoint");
    }
  };

  const signOut = async () => {
    disconnectRoom();
    const key = bufferKey();
    if (key) clearUnsentOps(safeLocalStorage(), key);
    setUnsentCount(0);
    writeSelected(null);
    writeReattaching(null);
    setShowMembers(false);
    setShowComponents(false);
    setShowOps(false);
    setUpgradePreview(null);
    setLastShare(null);
    writeRole(null);
    setMembers([]);
    writeUser(null);
    writeBoard(createInitialBoard(currentBoardId));
    writeRevision(0);
    try { await fetch("/api/auth/logout", { method: "POST" }); } catch { /* ignore */ }
  };

  const dispatch = (op: Operation) => {
    if (currentReview || currentShareToken || !canPerformOperation(currentRole, op)) return;
    const stamped: Operation = { ...op, baseRevision: currentRevision };
    const key = bufferKey();
    if (key) {
      const next = enqueueUnsentOp(safeLocalStorage(), key, stamped);
      setUnsentCount(next.length);
    }
    writeBoard(applyOperation(currentBoard, stamped));
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "operation", op: stamped }));
    }
  };

  const sendPresence = (x: number, y: number, selectionChanged = false) => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (shouldThrottlePresence(lastPresenceAt, now, selectionChanged, PRESENCE_THROTTLE_MS)) return;
    lastPresenceAt = now;
    socket.send(
      JSON.stringify({
        type: "presence",
        x,
        y,
        selectedInstanceId: currentSelected?.instanceId ?? null,
        selectedTarget: currentSelected?.target ?? null,
      }),
    );
  };

  const onWindowPanMove = (event: PointerEvent) => {
    if (!panning) return;
    const dx = (event.clientX - panning.startX) / currentZoom;
    const dy = (event.clientY - panning.startY) / currentZoom;
    writePan(Math.round(panning.originX + dx), Math.round(panning.originY + dy));
  };

  const endPan = () => {
    if (!panning) return;
    panning = null;
    window.removeEventListener("pointermove", onWindowPanMove);
    window.removeEventListener("pointerup", endPan);
    window.removeEventListener("pointercancel", endPan);
  };

  const onStagePointerDown = (event: PointerEvent) => {
    if (!stage) return;
    const wantsPan = (spaceHeld && event.button === 0) || event.button === 1;
    if (!wantsPan) return;
    const insideArtboard = event
      .composedPath()
      .some((node) => node instanceof HTMLElement && node.classList.contains("artboard"));
    if (insideArtboard) return;
    event.preventDefault();
    panning = { startX: event.clientX, startY: event.clientY, originX: currentPanX, originY: currentPanY };
    try { stage.setPointerCapture(event.pointerId); } catch { /* synthetic event */ }
    window.addEventListener("pointermove", onWindowPanMove);
    window.addEventListener("pointerup", endPan);
    window.addEventListener("pointercancel", endPan);
  };

  const onStagePointerMove = (event: PointerEvent) => {
    if (!stage) return;
    if (panning) {
      onWindowPanMove(event);
      return;
    }
    const point = screenToBoard({ x: event.clientX, y: event.clientY }, getTransform());
    lastPointer = point;
    sendPresence(point.x, point.y, false);
  };

  const onStageWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const delta = event.deltaY < 0 ? 0.1 : -0.1;
    writeZoom(Math.min(2, Math.max(0.5, +(currentZoom + delta).toFixed(1))));
  };

  const startDrag = (instance: ComponentInstance, event: PointerEvent) => {
    if (!canEdit()) return;
    currentSelectedInstanceId = instance.id;
    setSelectedInstanceId(instance.id);
    dragging = {
      instanceId: instance.id,
      startX: event.clientX,
      startY: event.clientY,
      left: instance.x,
      top: instance.y,
      lastX: instance.x,
      lastY: instance.y,
      moved: false,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent) => {
    if (!dragging) return;
    const nextX = Math.round(dragging.left + (event.clientX - dragging.startX) / currentZoom);
    const nextY = Math.round(dragging.top + (event.clientY - dragging.startY) / currentZoom);
    dragging.lastX = nextX;
    dragging.lastY = nextY;
    dragging.moved = true;
    const now = performance.now();
    if (now - lastDragSentAt < DRAG_SEND_INTERVAL_MS) return;
    lastDragSentAt = now;
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "move-instance",
      instanceId: dragging.instanceId,
      x: nextX,
      y: nextY,
    });
  };

  const endDrag = () => {
    if (!dragging) return;
    const finished = dragging;
    dragging = null;
    if (finished.moved) {
      dispatch({
        schemaVersion: OPERATION_SCHEMA_VERSION,
        id: crypto.randomUUID(),
        type: "move-instance",
        instanceId: finished.instanceId,
        x: finished.lastX,
        y: finished.lastY,
      });
    }
  };

  const inspect = (instance: ComponentInstance, event: MouseEvent) => {
    const resolved = resolveTargetFromComposedPath(event.composedPath());
    if (!resolved) return;
    const reattachId = currentReattachingPinId;
    if (reattachId && canComment()) {
      const targetRect = resolved.element.getBoundingClientRect?.();
      const boardPoint = targetRect
        ? screenToBoard({ x: targetRect.left + targetRect.width, y: targetRect.top }, getTransform())
        : lastPointer;
      const local = boardToArtboard(boardPoint, { x: instance.x, y: instance.y });
      dispatch({
        schemaVersion: OPERATION_SCHEMA_VERSION,
        id: crypto.randomUUID(),
        type: "reattach-pin",
        pinId: reattachId,
        target: resolved.id,
        targetPath: resolved.path,
        fallbackX: Math.round(local.x),
        fallbackY: Math.round(local.y),
      });
      writeReattaching(null);
      showToast(`Pin reattached to #${resolved.id}`);
      return;
    }
    writeSelected({ instanceId: instance.id, target: resolved.id, path: resolved.path });
    sendPresence(lastPointer.x, lastPointer.y, true);
  };

  const resizeActive = (delta: number) => {
    const inst = activeInstance();
    if (!inst || !canEdit()) return;
    const width = Math.min(MAX_INSTANCE_WIDTH, Math.max(MIN_INSTANCE_WIDTH, inst.width + delta));
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "resize-instance",
      instanceId: inst.id,
      width,
    });
  };

  const setTokenPreset = (preset: TokenPresetId) => {
    const inst = activeInstance();
    if (!inst || !canEdit()) return;
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "set-token",
      instanceId: inst.id,
      tokenPreset: preset,
    });
  };

  const placePackageOnBoard = (pkg: RegistryPackage) => {
    if (!canEdit() || pkg.status !== "approved") return;
    const count = currentBoard.instances.length;
    const inst: ComponentInstance = {
      schemaVersion: INSTANCE_SCHEMA_VERSION,
      id: `inst-${crypto.randomUUID().slice(0, 8)}`,
      tagName: pkg.tagName,
      packageName: pkg.packageName,
      packageVersion: pkg.version,
      bundleUrl: pkg.bundleUrl,
      integrity: pkg.integrity,
      state: "default",
      title: pkg.title,
      x: 170 + count * 420,
      y: 125,
      width: 360,
      tokenPreset: "paper",
    };
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "add-instance",
      instance: inst,
    });
    currentSelectedInstanceId = inst.id;
    setSelectedInstanceId(inst.id);
    showToast(`Placed ${pkg.packageName}@${pkg.version}`);
  };

  const requestUpgradeActive = (pkg: RegistryPackage) => {
    const inst = activeInstance();
    if (!inst || !canEdit() || pkg.status !== "approved") return;
    const { attached, detached } = previewUpgradeDetachedPins(currentBoard.pins, inst.id, pkg.critiqueIds);
    setUpgradePreview({ pkg, instance: inst, attached, detached });
  };

  const confirmUpgrade = () => {
    const preview = upgradePreview();
    if (!preview || !canEdit()) return;
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "upgrade-instance",
      instanceId: preview.instance.id,
      packageName: preview.pkg.packageName,
      packageVersion: preview.pkg.version,
      tagName: preview.pkg.tagName,
      bundleUrl: preview.pkg.bundleUrl,
      integrity: preview.pkg.integrity,
      presentCritiqueIds: preview.pkg.critiqueIds,
    });
    setUpgradePreview(null);
    showToast(`Upgraded ${preview.instance.title} to v${preview.pkg.version}`);
  };

  const publishManifest = async () => {
    setPublishReport(null);
    setPublishStatus(null);
    let parsed: unknown;
    try { parsed = JSON.parse(manifestDraft()); } catch {
      setPublishStatus("Invalid JSON in manifest editor");
      return;
    }
    try {
      const response = await fetch("/api/packages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manifest: parsed }),
      });
      const data = (await response.json()) as { package?: RegistryPackage; error?: string };
      if (data.package?.report) setPublishReport(data.package.report);
      if (response.ok) {
        setPublishStatus(`Approved & published ${data.package?.packageName}@${data.package?.version}`);
        void fetchPackages();
      } else {
        setPublishStatus(data.error || `Rejected (${response.status})`);
      }
    } catch {
      setPublishStatus("Network error while publishing package");
    }
  };

  const runChecks = (targetInstanceIds?: readonly string[]) => {
    if (!canComment()) return;
    const now = Date.now();
    const t0 = performance.now();
    const targetSet = targetInstanceIds ? new Set(targetInstanceIds) : null;
    const instances = targetSet
      ? currentBoard.instances.filter((inst) => targetSet.has(inst.id))
      : currentBoard.instances;
    setCheckError(null);
    setChecksRunning(true);
    const tasks = instances.map((inst) =>
      checkQueue.enqueue(() => {
        const host = hostElements.get(inst.id);
        if (!host) return;
        const targets = collectShadowTargets({ children: [host as unknown as InspectableNode] });
        const findings: CheckFinding[] = [];
        const baseCtx = (target: string, suffix: string): CheckContext => ({
          id: `${inst.id}:${target}:${suffix}`,
          instanceId: inst.id,
          packageName: inst.packageName,
          packageVersion: inst.packageVersion,
          viewportWidth: inst.width,
          theme: inst.tokenPreset,
          state: inst.state,
          target,
          checkedAt: now,
        });
        const surfaceEl = host.shadowRoot?.querySelector(".surface") as HTMLElement | null;
        if (surfaceEl) {
          findings.push(
            evaluateHorizontalOverflow(baseCtx("card", "overflow"), {
              scrollWidth: surfaceEl.scrollWidth,
              clientWidth: surfaceEl.clientWidth,
            }),
          );
          findings.push(
            evaluateTokenDeviation(baseCtx("card", "token"), {
              actualSurface: getComputedStyle(surfaceEl).backgroundColor,
              expectedSurface: TOKEN_THEMES[inst.tokenPreset].vars["--preview-surface"],
            }),
          );
        }
        const focusStyled = hasFocusRuleInRoot(host.shadowRoot);
        for (const entry of targets) {
          const el = entry.element as unknown as HTMLElement;
          if (!(el instanceof HTMLElement)) continue;
          const style = getComputedStyle(el);
          const text = (el.textContent ?? "").trim();
          if (text && ["h2", "p", "div", "span", "button"].includes(entry.tagName)) {
            findings.push(
              evaluateTextContrast(baseCtx(entry.id, "contrast"), {
                fgColor: style.color,
                bgColor: resolveEffectiveBackground(el),
                fontSizePx: parseFloat(style.fontSize) || 14,
                fontWeight: parseInt(style.fontWeight, 10) || 400,
              }),
            );
          }
          if (entry.tagName === "button") {
            const ariaLabel = el.getAttribute("aria-label") ?? "";
            findings.push(
              evaluateAccessibleName(baseCtx(entry.id, "name"), {
                tagName: el.tagName,
                accessibleName: ariaLabel || text,
              }),
            );
            findings.push(
              evaluateKeyboardFocus(baseCtx(entry.id, "focus"), {
                tabIndex: el.tabIndex,
                disabled: (el as HTMLButtonElement).disabled ?? false,
                outlineStyle: focusStyled ? "solid" : style.outlineStyle,
                boxShadow: style.boxShadow,
              }),
            );
          }
        }
        dispatch({
          schemaVersion: OPERATION_SCHEMA_VERSION,
          id: crypto.randomUUID(),
          type: "record-findings",
          instanceId: inst.id,
          findings,
        });
      }),
    );
    void Promise.allSettled(tasks).then((settled) => {
      const outcome = summarizeCheckRunOutcome(settled);
      setLastPerf(evaluatePerfBudget("checkRunMs", performance.now() - t0));
      setChecksRunning(false);
      setRightTab("checks");
      if (outcome.failed > 0) {
        setCheckError(outcome.errorMessage);
        showToast("Checks finished with errors — collaboration unaffected");
      } else {
        setCheckError(null);
        showToast("Checks completed and saved");
      }
    });
  };

  const reproduceFinding = (finding: CheckFinding) => {
    if (!canComment()) return;
    let changed = false;
    if (canEdit()) {
      const inst = currentBoard.instances.find((item) => item.id === finding.instanceId);
      if (inst) {
        if (inst.width !== finding.viewportWidth) {
          dispatch({
            schemaVersion: OPERATION_SCHEMA_VERSION,
            id: crypto.randomUUID(),
            type: "resize-instance",
            instanceId: inst.id,
            width: finding.viewportWidth,
          });
          changed = true;
        }
        if (inst.tokenPreset !== finding.theme) {
          dispatch({
            schemaVersion: OPERATION_SCHEMA_VERSION,
            id: crypto.randomUUID(),
            type: "set-token",
            instanceId: inst.id,
            tokenPreset: finding.theme,
          });
          changed = true;
        }
      }
    }
    const trigger = () => runChecks([finding.instanceId]);
    if (changed && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(trigger));
    } else {
      trigger();
    }
  };

  const triageFinding = (finding: CheckFinding, status: FindingStatus) => {
    if (!canComment()) return;
    const reason = (triageReasons()[finding.id] ?? "").trim();
    if (status !== "open" && !reason) {
      showToast("Enter a reason before resolving or dismissing a finding");
      return;
    }
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "triage-finding",
      findingId: finding.id,
      status,
      reason: status === "open" ? "" : reason,
    });
    setTriageReasons((current) => ({ ...current, [finding.id]: "" }));
  };

  const addPin = () => {
    const text = draft().trim();
    const sel = currentSelected;
    if (!text || !sel || !currentUser || !canComment()) return;
    const inst = currentBoard.instances.find((item) => item.id === sel.instanceId);
    const local = inst ? boardToArtboard(lastPointer, { x: inst.x, y: inst.y }) : { x: 0, y: 0 };
    const pin: Pin = {
      schemaVersion: 3,
      id: crypto.randomUUID(),
      instanceId: sel.instanceId,
      target: sel.target,
      targetPath: sel.path,
      needsReattachment: false,
      fallbackX: Math.round(local.x),
      fallbackY: Math.round(local.y),
      text,
      authorId: currentUser.id,
      authorName: currentUser.name,
      createdAt: Date.now(),
      resolved: false,
      resolvedBy: null,
      replies: [],
    };
    dispatch({ schemaVersion: OPERATION_SCHEMA_VERSION, id: crypto.randomUUID(), type: "add-pin", pin });
    setDraft("");
  };

  const addReply = (pinId: string) => {
    const text = (replyDrafts()[pinId] ?? "").trim();
    if (!text || !currentUser || !canComment()) return;
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "reply-pin",
      pinId,
      reply: { id: crypto.randomUUID(), authorId: currentUser.id, authorName: currentUser.name, text, createdAt: Date.now() },
    });
    setReplyDrafts((current) => ({ ...current, [pinId]: "" }));
  };

  const toggleResolve = (pin: Pin) => {
    if (!currentUser || !canComment()) return;
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "resolve-pin",
      pinId: pin.id,
      resolved: !pin.resolved,
      resolvedBy: !pin.resolved ? currentUser.id : null,
    });
  };

  const updateMemberRole = async (targetUserId: string, nextRole: BoardRole | "remove") => {
    try {
      const response = await fetch(`/api/boards/${currentBoardId}/members`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: targetUserId, role: nextRole }),
      });
      const data = (await response.json()) as { members?: MemberSummary[]; role?: BoardRole; error?: string };
      if (!response.ok) { showToast(data.error || "Unable to update role"); return; }
      if (data.members) setMembers(data.members);
      if (data.role) writeRole(data.role);
      showToast("Member permission updated");
    } catch {
      showToast("Network error while updating member role");
    }
  };

  const createShareLink = async () => {
    try {
      const response = await fetch(`/api/boards/${currentBoardId}/share-links`, { method: "POST" });
      const data = (await response.json()) as { id?: string; url?: string; error?: string };
      if (!response.ok || !data.url || !data.id) { showToast(data.error || "Unable to create share link"); return; }
      setLastShare({ id: data.id, url: data.url });
      try { await navigator.clipboard.writeText(data.url); } catch { /* clipboard unavailable */ }
      showToast("Reproducible read-only share link created");
    } catch {
      showToast("Network error while creating share link");
    }
  };

  const revokeLastShare = async () => {
    const share = lastShare();
    if (!share) return;
    try {
      const response = await fetch(`/api/boards/${currentBoardId}/share-links/${share.id}`, { method: "DELETE" });
      if (response.ok) { setLastShare(null); showToast("Share link revoked"); }
    } catch {
      showToast("Network error while revoking share link");
    }
  };

  onSettled(() => {
    const params = new URLSearchParams(location.search);
    const paramBoard = params.get("board");
    if (paramBoard && BOARD_ID_PATTERN.test(paramBoard)) writeBoardId(paramBoard);
    const paramShare = params.get("share");
    if (paramShare && isShareToken(paramShare)) {
      writeShareToken(paramShare);
      writeReview(true);
    } else if (params.has("review")) {
      writeReview(true);
    }

    try {
      clientId = sessionStorage.getItem("craft-client-id") || crypto.randomUUID();
      sessionStorage.setItem("craft-client-id", clientId);
    } catch {
      clientId = crypto.randomUUID();
    }

    const onOnline = () => {
      if ((currentUser || currentShareToken) && !connected()) void connectRoom(currentUser);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        writeReattaching(null);
        setUpgradePreview(null);
        setShowComponents(false);
        setShowMembers(false);
        setShowOps(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(target.tagName) ||
          target.isContentEditable ||
          target.closest(".artboard") !== null);
      if (typing) return;
      const insideArtboard = event
        .composedPath()
        .some((node) => node instanceof HTMLElement && node.classList.contains("artboard"));
      if (insideArtboard) return;
      if (event.code === "Space") {
        event.preventDefault();
        spaceHeld = true;
      } else if (event.key === "=" || event.key === "+") {
        writeZoom(Math.min(2, +(currentZoom + 0.1).toFixed(1)));
      } else if (event.key === "-") {
        writeZoom(Math.max(0.5, +(currentZoom - 0.1).toFixed(1)));
      } else if (event.key === "0") {
        writePan(0, 0);
        writeZoom(1);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") spaceHeld = false;
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("resize", bumpOverlay);
    if (typeof ResizeObserver !== "undefined") resizeObserver = new ResizeObserver(bumpOverlay);

    expiryTimer = window.setInterval(() => {
      const { active, expiredClientIds } = pruneExpiredPresence(currentPeers, Date.now());
      if (expiredClientIds.length > 0) writePeers(active);
    }, 2000);

    if (currentShareToken) {
      setAuthLoaded(true);
      void connectRoom(null);
      void fetchPackages();
    } else {
      void loadSession();
    }

    return () => {
      disposed = true;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", bumpOverlay);
      resizeObserver?.disconnect();
      endPan();
      checkQueue.cancelPending();
      if (expiryTimer !== undefined) window.clearInterval(expiryTimer);
      if (toastTimer !== undefined) window.clearTimeout(toastTimer);
      disconnectRoom();
    };
  });

  const showWorkspace = () => authLoaded() && (Boolean(user()) || (Boolean(shareToken()) && !shareError()));

  return (
    <Show
      when={showWorkspace()}
      fallback={
        <div class="auth-shell">
          <div class="auth-card">
            <div class="brand">
              <span class="brand-mark">✳</span>
              <span>craft<span class="brand-light">&amp;</span>critique</span>
            </div>
            <Show
              when={!shareError()}
              fallback={
                <>
                  <h1>Unavailable</h1>
                  <p class="auth-copy">{shareError()}</p>
                </>
              }
            >
              <Show when={authLoaded()} fallback={<p class="auth-copy">Checking workspace session…</p>}>
                <h1>Sign in to review</h1>
                <p class="auth-copy">
                  <Show when={devAuthEnabled()} fallback="Auth0 authentication is required on deployed environments.">
                    Choose a seeded development member to enter the shared Durable Object board room.
                  </Show>
                </p>
                <Show when={devAuthEnabled()}>
                  <div class="auth-list">
                    <For each={seededUsers()}>
                      {(member) => (
                        <button class="auth-user-button" onClick={() => void signIn(member.userId)}>
                          <span class="avatar">{member.name.slice(0, 1)}</span>
                          <span class="auth-user-meta">
                            <strong>{member.name}</strong>
                            <small>{member.email}</small>
                          </span>
                          <span class={`role-pill role-${member.role}`}>{member.role}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </Show>
          </div>
          <Show when={toast()}><div class="toast" role="status">{toast()}</div></Show>
        </div>
      }
    >
      <div class="app">
        <header class="topbar">
          <div class="brand">
            <span class="brand-mark">✳</span>
            <span>craft<span class="brand-light">&amp;</span>critique</span>
          </div>
          <span class="top-divider" />
          <div class="project-name"><span class="project-dot" /> {board().title}</div>
          <div class="top-spacer" />
          <Show when={unsentCount() > 0}>
            <span class="unsent-badge" data-testid="unsent-badge">{unsentCount()} unsent</span>
          </Show>
          <Show when={reconnectLoop()}>
            <span class="severity-pill severity-fail">RECONNECT LOOP</span>
          </Show>
          <Show when={shareToken()}><span class="share-pill">SHARED REVIEW</span></Show>
          <Show when={role()}>{(r) => <span class={`role-pill role-${r()}`}>{r().toUpperCase()}</span>}</Show>
          <span class={`local-badge ${connected() ? "online" : "offline"}`}>
            {connected() ? "LIVE ROOM" : "OFFLINE"}
          </span>
          <Show when={canOps()}>
            <button
              class="secondary-button"
              onClick={() => { setShowOps((open) => !open); void fetchOpsData(); }}
            >
              History &amp; Ops
            </button>
          </Show>
          <Show when={isOwner()}>
            <button class="secondary-button" onClick={() => setShowMembers((open) => !open)}>Members</button>
          </Show>
          <Show when={canShare()}>
            <button class="share-button" data-last-share-url={lastShare()?.url ?? ""} onClick={() => void createShareLink()}>
              ↗ <span>Copy review link</span>
            </button>
          </Show>
          <Show when={user()}>
            <button class="secondary-button" onClick={() => void signOut()}>Sign out</button>
          </Show>
        </header>

        <Show when={lastShare() && canShare()}>
          <div class="share-banner" data-testid="share-banner">
            <span>Read-only link:</span>
            <code>{lastShare()?.url}</code>
            <Show when={isOwner()}><button class="resolve" onClick={() => void revokeLastShare()}>Revoke</button></Show>
            <button class="resolve" onClick={() => setLastShare(null)}>Dismiss</button>
          </div>
        </Show>

        <Show when={upgradePreview()}>
          {(preview) => (
            <div class="upgrade-modal" role="dialog" aria-label="Upgrade preview">
              <div class="members-header">
                <strong>Upgrade {preview().instance.title} → v{preview().pkg.version}</strong>
                <button class="resolve" onClick={() => setUpgradePreview(null)}>Cancel</button>
              </div>
              <p class="checks-note">
                <strong>{preview().attached.length}</strong> critique(s) stay attached ·{" "}
                <strong>{preview().detached.length}</strong> critique(s) will need reattachment.
              </p>
              <Show when={preview().detached.length > 0}>
                <ul class="check-report">
                  <For each={preview().detached}>
                    {(pin) => (
                      <li class="check-fail">Detached target: <strong>#{pin.target}</strong> — {pin.text}</li>
                    )}
                  </For>
                </ul>
              </Show>
              <div class="package-actions">
                <button class="pin-button" onClick={confirmUpgrade}>Confirm upgrade</button>
                <button class="secondary-button" onClick={() => setUpgradePreview(null)}>Cancel</button>
              </div>
            </div>
          )}
        </Show>

        <Show when={showOps() && canOps()}>
          <div class="ops-drawer" role="region" aria-label="History and operations">
            <div class="members-header">
              <strong>Board History &amp; Operations</strong>
              <button class="resolve" onClick={() => setShowOps(false)}>Close</button>
            </div>
            <div class="ops-tabs">
              <button class={opsTab() === "history" ? "active" : ""} onClick={() => setOpsTab("history")}>History</button>
              <button class={opsTab() === "backup" ? "active" : ""} onClick={() => setOpsTab("backup")}>Backup</button>
              <Show when={canAudit()}>
                <button class={opsTab() === "audit" ? "active" : ""} onClick={() => setOpsTab("audit")}>Audit &amp; Health</button>
              </Show>
            </div>
            <Show when={opsTab() === "history"}>
              <div class="packages-list">
                <For each={historyList()}>
                  {(entry) => (
                    <div class="package-card">
                      <div class="package-top">
                        <strong>rev {entry.revision}</strong>
                        <small>{entry.actorName}</small>
                      </div>
                      <small>{entry.summary}</small>
                      <Show when={entry.revision !== revision()}>
                        <div class="package-actions">
                          <button class="secondary-button" onClick={() => void restoreHistory(entry.revision)}>
                            Restore
                          </button>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <Show when={opsTab() === "backup"}>
              <p class="checks-note">Exports board state, history, and audit log with a SHA-256 integrity checksum.</p>
              <button class="pin-button" onClick={() => void exportBackup()}>Export JSON backup</button>
            </Show>
            <Show when={opsTab() === "audit" && canAudit()}>
              <Show when={metrics()}>
                {(m) => (
                  <div class="metrics-grid">
                    <span>Ops: {m().totalOps}</span>
                    <span>Conflicts: {m().conflicts}</span>
                    <span>Rate limits: {m().rateLimitHits}</span>
                    <span>Failed writes: {m().failedWrites}</span>
                    <span>Room errors: {m().roomErrors}</span>
                    <span>Sockets: {m().activeSockets}</span>
                  </div>
                )}
              </Show>
              <ul class="check-report">
                <For each={auditList()}>
                  {(entry) => (
                    <li class="check-pass">
                      <strong>{entry.action}</strong> ({entry.actorName}) — {entry.target}: {entry.detail}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </Show>

        <Show when={showMembers() && isOwner()}>
          <div class="members-drawer" role="region" aria-label="Board permissions">
            <div class="members-header">
              <strong>Workspace &amp; Board Members</strong>
              <button class="resolve" onClick={() => setShowMembers(false)}>Close</button>
            </div>
            <div class="members-list">
              <For each={members()}>
                {(member) => (
                  <div class="member-row">
                    <div><strong>{member.name}</strong><small>{member.email}</small></div>
                    <select
                      aria-label={`Role for ${member.name}`}
                      value={member.effectiveRole}
                      onChange={(event) => void updateMemberRole(member.userId, event.currentTarget.value as BoardRole)}
                    >
                      <For each={BOARD_ROLES}>{(r) => <option value={r}>{r}</option>}</For>
                    </select>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={showComponents()}>
          <div class="components-drawer" role="region" aria-label="Component registry">
            <div class="members-header">
              <strong>Approved Component Registry</strong>
              <button class="resolve" onClick={() => setShowComponents(false)}>Close</button>
            </div>
            <div class="packages-list">
              <For each={packages()}>
                {(pkg) => (
                  <div class="package-card" data-package={`${pkg.packageName}@${pkg.version}`}>
                    <div class="package-top">
                      <strong>{pkg.packageName}@{pkg.version}</strong>
                      <span class={`status-pill status-${pkg.status}`}>{pkg.status}</span>
                    </div>
                    <small>{pkg.tagName}</small>
                    <Show when={pkg.status === "approved" && canEdit()}>
                      <div class="package-actions">
                        <button class="secondary-button" onClick={() => placePackageOnBoard(pkg)}>Place on board</button>
                        <button class="secondary-button" onClick={() => requestUpgradeActive(pkg)}>Upgrade active</button>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            <Show when={canPublish()}>
              <div class="publish-section">
                <div class="members-header">
                  <strong>Publish Manifest</strong>
                  <div class="preset-btns">
                    <button class="resolve" onClick={() => setManifestDraft(JSON.stringify(SAMPLE_VALID_PUBLISH_MANIFEST, null, 2))}>Valid v1.1</button>
                    <button class="resolve" onClick={() => setManifestDraft(JSON.stringify(SAMPLE_REJECTED_PUBLISH_MANIFEST, null, 2))}>Unsafe</button>
                  </div>
                </div>
                <textarea class="manifest-input" aria-label="Component manifest JSON" value={manifestDraft()} onInput={(e) => setManifestDraft(e.currentTarget.value)} />
                <button class="pin-button" onClick={() => void publishManifest()}>Run publication checks &amp; publish</button>
                <Show when={publishStatus()}><p class="publish-status">{publishStatus()}</p></Show>
                <Show when={publishReport()}>
                  {(report) => (
                    <ul class="check-report">
                      <For each={report().checks}>
                        {(check) => <li class={check.passed ? "check-pass" : "check-fail"}><strong>{check.id}</strong>: {check.message}</li>}
                      </For>
                    </ul>
                  )}
                </Show>
              </div>
            </Show>
          </div>
        </Show>

        <div class="workspace">
          <aside class="left-rail">
            <div class="rail-title">WORKSPACE</div>
            <button class={showComponents() ? "rail-item" : "rail-item active"} onClick={() => setShowComponents(false)}><span>▦</span> Canvas</button>
            <button class={showComponents() ? "rail-item active" : "rail-item"} onClick={() => { setShowComponents((o) => !o); void fetchPackages(); }}><span>◫</span> Components</button>
            <button class="rail-item" disabled><span>◉</span> Tokens <small>soon</small></button>
            <div class="rail-rule" />
            <div class="rail-title">THIS BOARD</div>
            <For each={board().instances}>
              {(inst) => (
                <button
                  class={activeInstance()?.id === inst.id ? "board-tree active" : "board-tree"}
                  onClick={() => { currentSelectedInstanceId = inst.id; setSelectedInstanceId(inst.id); }}
                >
                  <span>▣</span> {inst.title} <span class="tree-count">v{inst.packageVersion}</span>
                </button>
              )}
            </For>
            <div class="rail-bottom">
              <span class="avatar">{(user()?.name ?? "S").slice(0, 1)}</span>
              <div>
                <strong>{user()?.name ?? "Shared Reviewer"}</strong>
                <small>rev {revision()} · {role() ?? "viewer"}</small>
              </div>
            </div>
          </aside>

          <main class="main">
            <div class="canvas-toolbar">
              <div>
                <strong>Component canvas</strong>
                <span>
                  <Show when={reattachingPinId()} fallback="Nested Shadow DOM inspection, tokens, Space+drag pan, pinch zoom, and checks.">
                    Reattach mode: click a target element inside the component (Esc to cancel).
                  </Show>
                </span>
              </div>
              <div class="toolbar-actions">
                <span class="mode-pill">
                  {shareToken() || review() ? "READ ONLY" : canEdit() ? "EDIT MODE" : canComment() ? "COMMENT ONLY" : "VIEWER"}
                </span>
                <div class="token-group" role="group" aria-label="Token presets">
                  <For each={TOKEN_PRESET_IDS}>
                    {(preset) => (
                      <button
                        class={activeInstance()?.tokenPreset === preset ? "token-btn active" : "token-btn"}
                        disabled={!canEdit()}
                        aria-pressed={activeInstance()?.tokenPreset === preset ? "true" : "false"}
                        onClick={() => setTokenPreset(preset)}
                      >
                        {TOKEN_THEMES[preset].label}
                      </button>
                    )}
                  </For>
                </div>
                <button disabled={!canEdit()} onClick={() => resizeActive(-40)}>Narrower</button>
                <button disabled={!canEdit()} onClick={() => resizeActive(40)}>Wider</button>
                <button onClick={() => { writePan(0, 0); writeZoom(1); if (stage) { stage.scrollLeft = 0; stage.scrollTop = 0; } }}>Reset view</button>
                <button disabled={!canEdit()} onClick={() => { dispatch({ schemaVersion: OPERATION_SCHEMA_VERSION, id: crypto.randomUUID(), type: "reset" }); writeSelected(null); }}>Reset board</button>
              </div>
            </div>

            <div
              class="stage-viewport"
              ref={stage}
              tabindex={0}
              onScroll={bumpOverlay}
              onWheel={onStageWheel}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={endPan}
              onPointerCancel={endPan}
            >
              <div class="stage-grid" style={{ transform: `scale(${zoom()}) translate(${panX()}px, ${panY()}px)`, "transform-origin": "0 0" }}>
                <div class="stage-label">
                  V1.0 REVIEW / REV {revision()} · PAN {panX()},{panY()}
                  <Show when={lastPerf()}>{(p) => ` · ${p().metric} ${p().measuredMs}ms (${p().status})`}</Show>
                </div>
                <For each={instanceIds()}>
                  {(instId) => {
                    const inst = () => board().instances.find((item) => item.id === instId);
                    const exists = createMemo(() => board().instances.some((item) => item.id === instId));
                    return (
                      <Show when={exists()}>
                        <div
                          class="artboard"
                          data-instance-id={inst()!.id}
                          data-package-version={inst()!.packageVersion}
                          data-token-preset={inst()!.tokenPreset}
                          style={{ left: `${inst()!.x}px`, top: `${inst()!.y}px`, width: `${inst()!.width}px` }}
                        >
                          <div
                            class="artboard-heading"
                            onPointerDown={(event) => { const c = inst(); if (c) startDrag(c, event); }}
                            onPointerMove={moveDrag}
                            onPointerUp={endDrag}
                            onPointerCancel={endDrag}
                          >
                            <span class="artboard-icon">◧</span>
                            <span>{inst()!.title}</span>
                            <span class="artboard-version">v{inst()!.packageVersion}</span>
                            <span class="drag-hint">⋮⋮</span>
                          </div>
                          <div class="artboard-content" onClick={(event) => { const c = inst(); if (c) inspect(c, event); }}>
                            <ArtboardComponentHost
                              instance={inst()!}
                              boardId={boardId()}
                              shareToken={shareToken()}
                              getViewport={() => stage}
                              onPerf={(res) => setLastPerf(res)}
                              onMounted={(el) => {
                                if (el) {
                                  hostElements.set(instId, el);
                                  resizeObserver?.observe(el);
                                  scheduleOverlayMeasure();
                                } else {
                                  const prev = hostElements.get(instId);
                                  if (prev) resizeObserver?.unobserve(prev);
                                  hostElements.delete(instId);
                                }
                              }}
                            />
                          </div>
                          <div class="artboard-footer">
                            <span>{inst()!.width} × auto</span>
                            <span>{TOKEN_THEMES[inst()!.tokenPreset].label.toUpperCase()} · OPEN SHADOW ROOT</span>
                          </div>
                        </div>
                      </Show>
                    );
                  }}
                </For>

                <Show when={selectionBox()}>
                  {(box) => (
                    <div class="selection-box" style={{ left: `${box().left}px`, top: `${box().top}px`, width: `${box().width}px`, height: `${box().height}px` }} />
                  )}
                </Show>

                <For each={pinAnchors()}>
                  {(item, index) => (
                    <div
                      class={item.pin.needsReattachment ? "pin-marker stale" : "pin-marker"}
                      data-pin-marker={item.pin.id}
                      data-anchored={item.anchored ? "true" : "false"}
                      style={{ left: `${item.x}px`, top: `${item.y}px`, transform: `translate(-50%, -50%) scale(${1 / zoom()})` }}
                      title={`${item.pin.target}: ${item.pin.text}`}
                    >
                      {index() + 1}
                    </div>
                  )}
                </For>
              </div>

              <For each={Object.values(peers())}>
                {(entry) => (
                  <div class="peer-cursor" data-peer-id={entry.userId} style={{ left: `${(entry.x + panX()) * zoom()}px`, top: `${(entry.y + panY()) * zoom()}px` }}>
                    ↖ <span>{entry.userName}</span>
                    <Show when={entry.selectedTarget}><em class="peer-selection">#{entry.selectedTarget}</em></Show>
                  </div>
                )}
              </For>

              <div class="zoom-control">
                <button onClick={() => writeZoom(Math.max(0.5, +(currentZoom - 0.1).toFixed(1)))}>−</button>
                <span>{Math.round(zoom() * 100)}%</span>
                <button onClick={() => writeZoom(Math.min(2, +(currentZoom + 0.1).toFixed(1)))}>+</button>
              </div>
            </div>
          </main>

          <aside class="right-panel">
            <div class="panel-tabs">
              <button class={rightTab() === "critique" ? "current" : ""} onClick={() => setRightTab("critique")}>Critique <span>{board().pins.length}</span></button>
              <button class={rightTab() === "checks" ? "current" : ""} onClick={() => setRightTab("checks")}>Checks <span>{board().findings.length}</span></button>
            </div>
            <div class="panel-body">
              <Show
                when={rightTab() === "critique"}
                fallback={
                  <>
                    <div class="panel-eyebrow">AUTOMATED CHECKS</div>
                    <Show when={canComment()}>
                      <div class="checks-actions">
                        <button class="pin-button" disabled={checksRunning()} onClick={() => runChecks()}>
                          {checksRunning() ? "Running…" : "Run checks"}
                        </button>
                        <button class="secondary-button" disabled={checksRunning()} onClick={() => runChecks()}>
                          Reproduce
                        </button>
                      </div>
                    </Show>
                    <Show when={checkError()}>
                      {(msg) => (
                        <div class="bundle-error check-error-banner" data-testid="check-error" role="alert">
                          <strong>Check runner error</strong>
                          <small>{msg()}</small>
                          <div class="package-actions">
                            <button class="resolve" disabled={checksRunning()} onClick={() => runChecks()}>
                              Retry checks
                            </button>
                            <button class="resolve" onClick={() => setCheckError(null)}>
                              Dismiss
                            </button>
                          </div>
                        </div>
                      )}
                    </Show>
                    <p class="checks-note">
                      Covers {CHECK_RULE_IDS.length} rules ({CHECK_RULE_IDS.map((id) => CHECK_RULE_CATALOG[id].title.split(" ")[0]).join(", ")}). Automated checks are evidence, not full accessibility certification.
                    </p>
                    <For each={board().findings}>
                      {(finding) => (
                        <div class={`finding-card finding-${finding.severity}`} data-finding-rule={finding.rule} data-finding-status={finding.status}>
                          <div class="thread-top">
                            <span class="thread-target">{finding.rule}</span>
                            <span class={`severity-pill severity-${finding.severity}`}>{finding.severity} · {finding.status}</span>
                          </div>
                          <p>{finding.message}</p>
                          <small class="finding-meta">#{finding.target} · v{finding.packageVersion} · {finding.viewportWidth}px · {finding.theme} · {finding.state}</small>
                          <small class="finding-meta">Measured: {finding.measured}</small>
                          <small class="finding-meta">Expected: {finding.expected}</small>
                          <small class="finding-meta">Limits: {CHECK_RULE_CATALOG[finding.rule].limits}</small>
                          <Show when={finding.resolutionReason}>
                            <small class="finding-reason">Reason ({finding.status}): {finding.resolutionReason}</small>
                          </Show>
                          <Show when={canComment()}>
                            <div class="finding-actions">
                              <button class="resolve" disabled={checksRunning()} onClick={() => reproduceFinding(finding)}>
                                Reproduce settings
                              </button>
                            </div>
                            <div class="reply-form">
                              <input
                                type="text"
                                aria-label={`Reason for ${finding.rule} on ${finding.target}`}
                                placeholder="Reason…"
                                value={triageReasons()[finding.id] ?? ""}
                                onInput={(e) => setTriageReasons((cur) => ({ ...cur, [finding.id]: e.currentTarget.value }))}
                              />
                              <button class="reply-button" onClick={() => triageFinding(finding, "resolved")}>Resolve</button>
                              <button class="reply-button" onClick={() => triageFinding(finding, "dismissed")}>Dismiss</button>
                            </div>
                          </Show>
                        </div>
                      )}
                    </For>
                    <Show when={board().findings.length === 0}><p class="no-threads">No findings recorded yet.</p></Show>
                  </>
                }
              >
                <div class="panel-eyebrow">PINNED FEEDBACK</div>
                <Show
                  when={selected()}
                  fallback={
                    <div class="empty-state">
                      <div class="empty-icon">⌖</div>
                      <h3>Select an element</h3>
                      <p>Click any element—including inside nested open Shadow Roots—to anchor feedback.</p>
                    </div>
                  }
                >
                  {(sel) => (
                    <>
                      <div class="selection-card">
                        <span>SELECTED ELEMENT</span>
                        <strong>{sel().target}</strong>
                        <small>{sel().path.join(" › ")} · {sel().instanceId}</small>
                      </div>
                      <Show when={canComment()}>
                        <label class="comment-label" for="comment">Add a critique</label>
                        <textarea id="comment" placeholder="What should the team consider?" value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} />
                        <button class="pin-button" onClick={addPin} disabled={!draft().trim()}>Pin comment →</button>
                      </Show>
                    </>
                  )}
                </Show>
                <div class="comments-heading">Threads <span>{board().pins.length}</span></div>
                <For each={board().pins}>
                  {(pin) => (
                    <div class="thread" data-pin-id={pin.id}>
                      <div class="thread-top">
                        <span class="thread-target">⌖ {pin.target}</span>
                        <span>{pin.resolved ? "Resolved" : "Open"}</span>
                      </div>
                      <Show when={pin.needsReattachment}>
                        <div class="reattach-banner">
                          <span>Needs reattachment</span>
                          <Show when={canComment()}>
                            <button class="resolve" onClick={() => writeReattaching(pin.id)}>
                              {reattachingPinId() === pin.id ? "Click target…" : "Reattach"}
                            </button>
                          </Show>
                        </div>
                      </Show>
                      <p>{pin.text}</p>
                      <div class="thread-author"><span class="avatar small">{pin.authorName.slice(0, 1)}</span>{pin.authorName}</div>
                      <Show when={pin.replies.length > 0}>
                        <div class="replies">
                          <For each={pin.replies}>
                            {(reply) => <div class="reply-item"><strong>{reply.authorName}</strong><p>{reply.text}</p></div>}
                          </For>
                        </div>
                      </Show>
                      <Show when={canComment()}>
                        <div class="reply-form">
                          <input
                            type="text"
                            aria-label={`Reply to ${pin.target}`}
                            placeholder="Reply…"
                            value={replyDrafts()[pin.id] ?? ""}
                            onInput={(e) => setReplyDrafts((cur) => ({ ...cur, [pin.id]: e.currentTarget.value }))}
                          />
                          <button class="reply-button" disabled={!(replyDrafts()[pin.id] ?? "").trim()} onClick={() => addReply(pin.id)}>Reply</button>
                        </div>
                        <button class="resolve" onClick={() => toggleResolve(pin)}>{pin.resolved ? "Reopen" : "Resolve"}</button>
                      </Show>
                    </div>
                  )}
                </For>
                <Show when={board().pins.length === 0}><p class="no-threads">No critique threads yet.</p></Show>
              </Show>
            </div>
            <div class="panel-note">v1.0 Team release: conflict ordering, history/backup, audit logs, queued checks, and lazy preview mounting.</div>
          </aside>
        </div>

        <Show when={toast()}><div class="toast" role="status">{toast()}</div></Show>
      </div>
    </Show>
  );
}
