import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { AuthUser } from "./lib/auth";
import {
  createInitialBoard,
  DEFAULT_BOARD_ID,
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
import {
  BOARD_ROLES,
  canCommentOnBoard,
  canEditBoard,
  canManageMembers,
  canPerformOperation,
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

const DRAG_SEND_INTERVAL_MS = 50;

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export default function App() {
  const boardId = DEFAULT_BOARD_ID;

  const [authLoaded, setAuthLoaded] = createSignal(false);
  const [devAuthEnabled, setDevAuthEnabled] = createSignal(false);
  const [seededUsers, setSeededUsers] = createSignal<SeededUserOption[]>([]);
  const [user, setUser] = createSignal<AuthUser | null>(null);
  const [role, setRole] = createSignal<BoardRole | null>(null);
  const [members, setMembers] = createSignal<MemberSummary[]>([]);
  const [showMembers, setShowMembers] = createSignal(false);

  const [board, setBoard] = createSignal<Board>(createInitialBoard(boardId));
  const [revision, setRevision] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [review, setReview] = createSignal(false);
  const [connected, setConnected] = createSignal(false);
  const [unsentCount, setUnsentCount] = createSignal(0);

  const [selected, setSelected] = createSignal<{ instanceId: string; target: string } | null>(null);
  const [draft, setDraft] = createSignal("");
  const [replyDrafts, setReplyDrafts] = createSignal<Record<string, string>>({});
  const [peers, setPeers] = createSignal<Record<string, PresenceEntry>>({});
  const [toast, setToast] = createSignal<string | null>(null);

  let currentUser: AuthUser | null = null;
  let currentRole: BoardRole | null = null;
  let currentBoard: Board = createInitialBoard(boardId);
  let currentRevision = 0;
  let currentPeers: Record<string, PresenceEntry> = {};
  let currentSelected: { instanceId: string; target: string } | null = null;
  let currentReview = false;

  const writeUser = (next: AuthUser | null) => {
    currentUser = next;
    setUser(next);
  };
  const writeRole = (next: BoardRole | null) => {
    currentRole = next;
    setRole(next);
  };
  const writeBoard = (next: Board) => {
    currentBoard = next;
    setBoard(next);
  };
  const writeRevision = (next: number) => {
    currentRevision = next;
    setRevision(next);
  };
  const writePeers = (next: Record<string, PresenceEntry>) => {
    currentPeers = next;
    setPeers(next);
  };
  const writeSelected = (next: { instanceId: string; target: string } | null) => {
    currentSelected = next;
    setSelected(next);
  };
  const writeReview = (next: boolean) => {
    currentReview = next;
    setReview(next);
  };

  let socket: WebSocket | undefined;
  let reconnectTimer: number | undefined;
  let expiryTimer: number | undefined;
  let toastTimer: number | undefined;
  let retry = 0;
  let disposed = false;
  let hasConnectedOnce = false;
  let clientId = "";
  let stage: HTMLDivElement | undefined;
  let lastPresenceAt = 0;
  let lastPointer = { x: 0, y: 0 };
  let lastDragSentAt = 0;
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
  const activeInstance = createMemo<ComponentInstance | undefined>(() => board().instances[0]);
  const canEdit = createMemo(() => !review() && canEditBoard(role()));
  const canComment = createMemo(() => !review() && canCommentOnBoard(role()));
  const isOwner = createMemo(() => !review() && canManageMembers(role()));

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(null), 3200);
  };

  const bufferKey = (targetUser: AuthUser | null = currentUser) => {
    return targetUser ? unsentBufferKey(boardId, targetUser.id) : null;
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
      const response = await fetch(`/api/boards/${boardId}/snapshot`, { cache: "no-store" });
      if (response.status === 401) {
        writeUser(null);
        writeRole(null);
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
      const response = await fetch(`/api/boards/${boardId}/operations?since=${sinceRevision}`, {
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
      /* offline during replay attempt */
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
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      socket = undefined;
    }
    setConnected(false);
    writePeers({});
  };

  const connectRoom = async (expectedUser: AuthUser | null = currentUser) => {
    if (disposed || !expectedUser || currentUser?.id !== expectedUser.id) return;
    disconnectRoom();

    const snap = await fetchSnapshot();
    if (disposed || currentUser?.id !== expectedUser.id) return;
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

    const since = currentRevision;
    const url = new URL(`/api/boards/${boardId}`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("client", clientId);
    url.searchParams.set("since", String(since));

    const ws = new WebSocket(url);
    socket = ws;

    ws.onopen = () => {
      retry = 0;
      hasConnectedOnce = true;
      setConnected(true);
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
      if (!disposed && currentUser) {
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
      writeUser(data.user);
      refreshUnsentCount(data.user);
      await connectRoom(data.user);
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
    setShowMembers(false);
    writeRole(null);
    setMembers([]);
    writeUser(null);
    writeBoard(createInitialBoard(boardId));
    writeRevision(0);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore network failure during sign-out */
    }
  };

  const dispatch = (op: Operation) => {
    if (currentReview || !canPerformOperation(currentRole, op)) return;
    const key = bufferKey();
    if (key) {
      const next = enqueueUnsentOp(safeLocalStorage(), key, op);
      setUnsentCount(next.length);
    }
    writeBoard(applyOperation(currentBoard, op));
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "operation", op }));
    }
  };

  const sendPresence = (x: number, y: number, selectionChanged = false) => {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (shouldThrottlePresence(lastPresenceAt, now, selectionChanged, PRESENCE_THROTTLE_MS)) {
      return;
    }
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

  const onStagePointerMove = (event: PointerEvent) => {
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const x = (event.clientX - rect.left + stage.scrollLeft) / zoom();
    const y = (event.clientY - rect.top + stage.scrollTop) / zoom();
    lastPointer = { x, y };
    sendPresence(x, y, false);
  };

  const startDrag = (instance: ComponentInstance, event: PointerEvent) => {
    if (!canEdit()) return;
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
    const nextX = Math.round(dragging.left + (event.clientX - dragging.startX) / zoom());
    const nextY = Math.round(dragging.top + (event.clientY - dragging.startY) / zoom());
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

  const inspect = (instanceId: string, event: MouseEvent) => {
    const target = event
      .composedPath()
      .find(
        (node) => node instanceof HTMLElement && node.hasAttribute("data-critique-id"),
      ) as HTMLElement | undefined;
    if (!target?.dataset.critiqueId) return;
    const next = { instanceId, target: target.dataset.critiqueId };
    writeSelected(next);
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

  const addPin = () => {
    const text = draft().trim();
    const sel = currentSelected;
    if (!text || !sel || !currentUser || !canComment()) return;
    const pin: Pin = {
      schemaVersion: 2,
      id: crypto.randomUUID(),
      instanceId: sel.instanceId,
      target: sel.target,
      fallbackX: Math.round(lastPointer.x),
      fallbackY: Math.round(lastPointer.y),
      text,
      authorId: currentUser.id,
      authorName: currentUser.name,
      createdAt: Date.now(),
      resolved: false,
      resolvedBy: null,
      replies: [],
    };
    dispatch({
      schemaVersion: OPERATION_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      type: "add-pin",
      pin,
    });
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
      reply: {
        id: crypto.randomUUID(),
        authorId: currentUser.id,
        authorName: currentUser.name,
        text,
        createdAt: Date.now(),
      },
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
      const response = await fetch(`/api/boards/${boardId}/members`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: targetUserId, role: nextRole }),
      });
      const data = (await response.json()) as {
        members?: MemberSummary[];
        role?: BoardRole;
        error?: string;
      };
      if (!response.ok) {
        showToast(data.error || "Unable to update role");
        return;
      }
      if (data.members) setMembers(data.members);
      if (data.role) writeRole(data.role);
      showToast("Member permission updated");
    } catch {
      showToast("Network error while updating member role");
    }
  };

  const share = async () => {
    const url = new URL(location.href);
    url.searchParams.set("review", "1");
    try {
      await navigator.clipboard.writeText(url.toString());
      showToast("Review link copied");
    } catch {
      showToast("Unable to access clipboard");
    }
  };

  onSettled(() => {
    void import("./components/sample-card").then(({ registerSampleCard }) => registerSampleCard());
    const params = new URLSearchParams(location.search);
    writeReview(params.has("review"));
    try {
      clientId = sessionStorage.getItem("craft-client-id") || crypto.randomUUID();
      sessionStorage.setItem("craft-client-id", clientId);
    } catch {
      clientId = crypto.randomUUID();
    }

    const onOnline = () => {
      if (currentUser && !connected()) void connectRoom(currentUser);
    };
    window.addEventListener("online", onOnline);

    expiryTimer = window.setInterval(() => {
      const { active, expiredClientIds } = pruneExpiredPresence(currentPeers, Date.now());
      if (expiredClientIds.length > 0) writePeers(active);
    }, 2000);

    void loadSession();

    return () => {
      disposed = true;
      window.removeEventListener("online", onOnline);
      if (expiryTimer !== undefined) window.clearInterval(expiryTimer);
      if (toastTimer !== undefined) window.clearTimeout(toastTimer);
      disconnectRoom();
    };
  });

  return (
    <Show
      when={authLoaded() && user()}
      fallback={
        <div class="auth-shell">
          <div class="auth-card">
            <div class="brand">
              <span class="brand-mark">✳</span>
              <span>
                craft<span class="brand-light">&amp;</span>critique
              </span>
            </div>
            <Show
              when={authLoaded()}
              fallback={<p class="auth-copy">Checking workspace session…</p>}
            >
              <h1>Sign in to review</h1>
              <p class="auth-copy">
                <Show
                  when={devAuthEnabled()}
                  fallback="Auth0 authentication is required on deployed environments."
                >
                  Choose a seeded development member to enter the shared Durable Object board room.
                </Show>
              </p>
              <Show when={devAuthEnabled()}>
                <div class="auth-list">
                  <For each={seededUsers()}>
                    {(member) => (
                      <button
                        class="auth-user-button"
                        onClick={() => void signIn(member.userId)}
                      >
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
          </div>
          <Show when={toast()}>
            <div class="toast" role="status">
              {toast()}
            </div>
          </Show>
        </div>
      }
    >
      <div class="app">
        <header class="topbar">
          <div class="brand">
            <span class="brand-mark">✳</span>
            <span>
              craft<span class="brand-light">&amp;</span>critique
            </span>
          </div>
          <span class="top-divider" />
          <div class="project-name">
            <span class="project-dot" /> {board().title}
          </div>
          <div class="top-spacer" />
          <Show when={unsentCount() > 0}>
            <span class="unsent-badge" data-testid="unsent-badge">
              {unsentCount()} unsent
            </span>
          </Show>
          <Show when={role()}>
            {(currentRole) => (
              <span class={`role-pill role-${currentRole()}`}>{currentRole().toUpperCase()}</span>
            )}
          </Show>
          <span class={`local-badge ${connected() ? "online" : "offline"}`}>
            {connected() ? "LIVE ROOM" : "OFFLINE"}
          </span>
          <Show when={isOwner()}>
            <button class="secondary-button" onClick={() => setShowMembers((open) => !open)}>
              Members
            </button>
          </Show>
          <button class="share-button" onClick={() => void share()}>
            ↗ <span>Copy review link</span>
          </button>
          <button class="secondary-button" onClick={() => void signOut()}>
            Sign out
          </button>
        </header>

        <Show when={showMembers() && isOwner()}>
          <div class="members-drawer" role="region" aria-label="Board permissions">
            <div class="members-header">
              <strong>Workspace &amp; Board Members</strong>
              <button class="resolve" onClick={() => setShowMembers(false)}>
                Close
              </button>
            </div>
            <div class="members-list">
              <For each={members()}>
                {(member) => (
                  <div class="member-row">
                    <div>
                      <strong>{member.name}</strong>
                      <small>{member.email}</small>
                    </div>
                    <select
                      aria-label={`Role for ${member.name}`}
                      value={member.effectiveRole}
                      onChange={(event) =>
                        void updateMemberRole(member.userId, event.currentTarget.value as BoardRole)
                      }
                    >
                      <For each={BOARD_ROLES}>
                        {(r) => <option value={r}>{r}</option>}
                      </For>
                    </select>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

        <div class="workspace">
          <aside class="left-rail">
            <div class="rail-title">WORKSPACE</div>
            <button class="rail-item active">
              <span>▦</span> Canvas
            </button>
            <button class="rail-item" disabled>
              <span>◫</span> Components <small>soon</small>
            </button>
            <button class="rail-item" disabled>
              <span>◉</span> Tokens <small>soon</small>
            </button>
            <div class="rail-rule" />
            <div class="rail-title">THIS BOARD</div>
            <div class="board-tree">
              <span>▣</span> Welcome card <span class="tree-count">{board().instances.length}</span>
            </div>
            <div class="rail-bottom">
              <span class="avatar">{user()?.name.slice(0, 1) ?? "U"}</span>
              <div>
                <strong>{user()?.name}</strong>
                <small>
                  rev {revision()} · {role() ?? "viewer"}
                </small>
              </div>
            </div>
          </aside>

          <main class="main">
            <div class="canvas-toolbar">
              <div>
                <strong>Component canvas</strong>
                <span>Inspect a live component, switch tokens, and pin threaded feedback.</span>
              </div>
              <div class="toolbar-actions">
                <span class="mode-pill">
                  {review() ? "READ ONLY" : canEdit() ? "EDIT MODE" : canComment() ? "COMMENT ONLY" : "VIEWER"}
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
                <button disabled={!canEdit()} onClick={() => resizeActive(-40)}>
                  Narrower
                </button>
                <button disabled={!canEdit()} onClick={() => resizeActive(40)}>
                  Wider
                </button>
                <button
                  disabled={!canEdit()}
                  onClick={() => {
                    dispatch({
                      schemaVersion: OPERATION_SCHEMA_VERSION,
                      id: crypto.randomUUID(),
                      type: "reset",
                    });
                    writeSelected(null);
                  }}
                >
                  Reset board
                </button>
              </div>
            </div>

            <div class="stage-viewport" ref={stage} onPointerMove={onStagePointerMove}>
              <div
                class="stage-grid"
                style={{ transform: `scale(${zoom()})`, "transform-origin": "0 0" }}
              >
                <div class="stage-label">DESIGN REVIEW / 002 · REV {revision()}</div>
                <For each={instanceIds()}>
                  {(instId) => {
                    const inst = () => board().instances.find((item) => item.id === instId);
                    const themeVars = () => {
                      const current = inst();
                      return current ? TOKEN_THEMES[current.tokenPreset].vars : TOKEN_THEMES.paper.vars;
                    };
                    return (
                      <Show when={inst()}>
                        {(current) => (
                          <div
                            class="artboard"
                            data-instance-id={current().id}
                            data-token-preset={current().tokenPreset}
                            style={{
                              left: `${current().x}px`,
                              top: `${current().y}px`,
                              width: `${current().width}px`,
                            }}
                          >
                            <div
                              class="artboard-heading"
                              onPointerDown={(event) => startDrag(current(), event)}
                              onPointerMove={moveDrag}
                              onPointerUp={endDrag}
                              onPointerCancel={endDrag}
                            >
                              <span class="artboard-icon">◧</span>
                              <span>{current().title}</span>
                              <span class="artboard-version">v{current().packageVersion}</span>
                              <span class="drag-hint">⋮⋮</span>
                            </div>
                            <div
                              class="artboard-content"
                              onClick={(event) => inspect(current().id, event)}
                            >
                              <critique-sample-card
                                style={{
                                  display: "block",
                                  "container-type": "inline-size",
                                  ...themeVars(),
                                }}
                              />
                            </div>
                            <div class="artboard-footer">
                              <span>{current().width} × auto</span>
                              <span>{TOKEN_THEMES[current().tokenPreset].label.toUpperCase()} · OPEN SHADOW ROOT</span>
                            </div>
                          </div>
                        )}
                      </Show>
                    );
                  }}
                </For>
              </div>
              <For each={Object.values(peers())}>
                {(entry) => (
                  <div
                    class="peer-cursor"
                    data-peer-id={entry.userId}
                    style={{
                      left: `${entry.x * zoom()}px`,
                      top: `${entry.y * zoom()}px`,
                    }}
                  >
                    ↖ <span>{entry.userName}</span>
                    <Show when={entry.selectedTarget}>
                      <em class="peer-selection">#{entry.selectedTarget}</em>
                    </Show>
                  </div>
                )}
              </For>
              <div class="zoom-control">
                <button onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(1)))}>
                  −
                </button>
                <span>{Math.round(zoom() * 100)}%</span>
                <button onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(1)))}>
                  +
                </button>
              </div>
            </div>
          </main>

          <aside class="right-panel">
            <div class="panel-tabs">
              <button class="current">
                Critique <span>{board().pins.length}</span>
              </button>
              <button disabled>Checks</button>
            </div>
            <div class="panel-body">
              <div class="panel-eyebrow">PINNED FEEDBACK</div>
              <Show
                when={selected()}
                fallback={
                  <div class="empty-state">
                    <div class="empty-icon">⌖</div>
                    <h3>Select an element</h3>
                    <p>Click a heading, paragraph, or button in the live component to anchor feedback.</p>
                  </div>
                }
              >
                {(sel) => (
                  <>
                    <div class="selection-card">
                      <span>SELECTED ELEMENT</span>
                      <strong>{sel().target}</strong>
                      <small>{sel().instanceId} · v1.0.0</small>
                    </div>
                    <Show when={canComment()}>
                      <label class="comment-label" for="comment">
                        Add a critique
                      </label>
                      <textarea
                        id="comment"
                        placeholder="What should the team consider?"
                        value={draft()}
                        onInput={(event) => setDraft(event.currentTarget.value)}
                      />
                      <button
                        class="pin-button"
                        onClick={addPin}
                        disabled={!draft().trim()}
                      >
                        Pin comment →
                      </button>
                    </Show>
                  </>
                )}
              </Show>
              <div class="comments-heading">
                Threads <span>{board().pins.length}</span>
              </div>
              <For each={board().pins}>
                {(pin) => (
                  <div class="thread" data-pin-id={pin.id}>
                    <div class="thread-top">
                      <span class="thread-target">⌖ {pin.target}</span>
                      <span>{pin.resolved ? "Resolved" : "Open"}</span>
                    </div>
                    <p>{pin.text}</p>
                    <div class="thread-author">
                      <span class="avatar small">{pin.authorName.slice(0, 1)}</span>
                      {pin.authorName}
                    </div>
                    <Show when={pin.replies.length > 0}>
                      <div class="replies">
                        <For each={pin.replies}>
                          {(reply) => (
                            <div class="reply-item">
                              <strong>{reply.authorName}</strong>
                              <p>{reply.text}</p>
                            </div>
                          )}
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
                          onInput={(event) =>
                            setReplyDrafts((current) => ({
                              ...current,
                              [pin.id]: event.currentTarget.value,
                            }))
                          }
                        />
                        <button
                          class="reply-button"
                          disabled={!(replyDrafts()[pin.id] ?? "").trim()}
                          onClick={() => addReply(pin.id)}
                        >
                          Reply
                        </button>
                      </div>
                      <button class="resolve" onClick={() => toggleResolve(pin)}>
                        {pin.resolved ? "Reopen" : "Resolve"}
                      </button>
                    </Show>
                  </div>
                )}
              </For>
              <Show when={board().pins.length === 0}>
                <p class="no-threads">No critique threads yet.</p>
              </Show>
            </div>
            <div class="panel-note">
              v0.2 Durable Object room: SQLite source of truth, revision replay, role-checked ops, and transient presence.
            </div>
          </aside>
        </div>

        <Show when={toast()}>
          <div class="toast" role="status">
            {toast()}
          </div>
        </Show>
      </div>
    </Show>
  );
}
