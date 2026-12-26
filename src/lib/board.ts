export const BOARD_SCHEMA_VERSION = 2;
export const INSTANCE_SCHEMA_VERSION = 1;
export const PIN_SCHEMA_VERSION = 2;
export const OPERATION_SCHEMA_VERSION = 2;

export const MIN_INSTANCE_WIDTH = 240;
export const MAX_INSTANCE_WIDTH = 600;
export const MAX_COORD = 100_000;
export const MAX_PIN_TEXT_LENGTH = 2_000;
export const MAX_REPLIES_PER_PIN = 200;

export const TOKEN_PRESET_IDS = ["paper", "sage", "slate"] as const;
export type TokenPresetId = (typeof TOKEN_PRESET_IDS)[number];

export type TokenTheme = {
  id: TokenPresetId;
  label: string;
  vars: Record<string, string>;
};

export const TOKEN_THEMES: Record<TokenPresetId, TokenTheme> = {
  paper: {
    id: "paper",
    label: "Paper",
    vars: {
      "--preview-surface": "#ffffff",
      "--preview-ink": "#17221c",
      "--preview-muted": "#607168",
      "--preview-border": "#e0e5dd",
      "--preview-accent": "#255b39",
      "--preview-accent-soft": "#e8f1e9",
    },
  },
  sage: {
    id: "sage",
    label: "Sage",
    vars: {
      "--preview-surface": "#edf4ed",
      "--preview-ink": "#17221c",
      "--preview-muted": "#4b6154",
      "--preview-border": "#cbdccc",
      "--preview-accent": "#1d4b30",
      "--preview-accent-soft": "#d7e7d8",
    },
  },
  slate: {
    id: "slate",
    label: "Slate",
    vars: {
      "--preview-surface": "#18221e",
      "--preview-ink": "#f2f6f3",
      "--preview-muted": "#a7bab0",
      "--preview-border": "#2c3d35",
      "--preview-accent": "#5ab87e",
      "--preview-accent-soft": "#24362d",
    },
  },
};

export type ComponentInstance = {
  schemaVersion: typeof INSTANCE_SCHEMA_VERSION;
  id: string;
  tagName: string;
  packageName: string;
  packageVersion: string;
  title: string;
  x: number;
  y: number;
  width: number;
  tokenPreset: TokenPresetId;
};

export type PinReply = {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: number;
};

export type Pin = {
  schemaVersion: typeof PIN_SCHEMA_VERSION;
  id: string;
  instanceId: string;
  target: string;
  fallbackX: number;
  fallbackY: number;
  text: string;
  authorId: string;
  authorName: string;
  createdAt: number;
  resolved: boolean;
  resolvedBy: string | null;
  replies: PinReply[];
};

export type Board = {
  schemaVersion: typeof BOARD_SCHEMA_VERSION;
  id: string;
  workspaceId: string;
  title: string;
  instances: ComponentInstance[];
  pins: Pin[];
};

export const DEFAULT_BOARD_ID = "welcome-card";
export const DEFAULT_WORKSPACE_ID = "default-workspace";
export const DEFAULT_INSTANCE_ID = "welcome-card-1";

export function createInitialBoard(
  boardId = DEFAULT_BOARD_ID,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Board {
  return {
    schemaVersion: BOARD_SCHEMA_VERSION,
    id: boardId,
    workspaceId,
    title: "Component review / Welcome card",
    instances: [
      {
        schemaVersion: INSTANCE_SCHEMA_VERSION,
        id: DEFAULT_INSTANCE_ID,
        tagName: "critique-sample-card",
        packageName: "@craft/welcome-card",
        packageVersion: "1.0.0",
        title: "Welcome card",
        x: 170,
        y: 125,
        width: 360,
        tokenPreset: "paper",
      },
    ],
    pins: [],
  };
}

export const initialBoard: Board = createInitialBoard();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function isTokenPreset(value: unknown): value is TokenPresetId {
  return typeof value === "string" && (TOKEN_PRESET_IDS as readonly string[]).includes(value);
}

export function isComponentInstance(value: unknown): value is ComponentInstance {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === INSTANCE_SCHEMA_VERSION &&
    isNonEmptyString(value.id, 80) &&
    isNonEmptyString(value.tagName, 100) &&
    isNonEmptyString(value.packageName, 120) &&
    isNonEmptyString(value.packageVersion, 40) &&
    isNonEmptyString(value.title, 120) &&
    isBoundedNumber(value.x, -MAX_COORD, MAX_COORD) &&
    isBoundedNumber(value.y, -MAX_COORD, MAX_COORD) &&
    isBoundedNumber(value.width, MIN_INSTANCE_WIDTH, MAX_INSTANCE_WIDTH) &&
    isTokenPreset(value.tokenPreset)
  );
}

export function isPinReply(value: unknown): value is PinReply {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.id, 80) &&
    isNonEmptyString(value.authorId, 100) &&
    isNonEmptyString(value.authorName, 100) &&
    isNonEmptyString(value.text, MAX_PIN_TEXT_LENGTH) &&
    isBoundedNumber(value.createdAt, 0, Number.MAX_SAFE_INTEGER)
  );
}

export function isPin(value: unknown): value is Pin {
  if (!isRecord(value)) return false;
  if (
    value.schemaVersion !== PIN_SCHEMA_VERSION ||
    !isNonEmptyString(value.id, 80) ||
    !isNonEmptyString(value.instanceId, 80) ||
    !isNonEmptyString(value.target, 100) ||
    !isBoundedNumber(value.fallbackX, -MAX_COORD, MAX_COORD) ||
    !isBoundedNumber(value.fallbackY, -MAX_COORD, MAX_COORD) ||
    !isNonEmptyString(value.text, MAX_PIN_TEXT_LENGTH) ||
    !isNonEmptyString(value.authorId, 100) ||
    !isNonEmptyString(value.authorName, 100) ||
    !isBoundedNumber(value.createdAt, 0, Number.MAX_SAFE_INTEGER) ||
    typeof value.resolved !== "boolean" ||
    !(value.resolvedBy === null || isNonEmptyString(value.resolvedBy, 100)) ||
    !Array.isArray(value.replies) ||
    value.replies.length > MAX_REPLIES_PER_PIN
  ) {
    return false;
  }
  return value.replies.every(isPinReply);
}

export function isBoard(value: unknown): value is Board {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === BOARD_SCHEMA_VERSION &&
    isNonEmptyString(value.id, 80) &&
    isNonEmptyString(value.workspaceId, 80) &&
    isNonEmptyString(value.title, 160) &&
    Array.isArray(value.instances) &&
    value.instances.length > 0 &&
    value.instances.every(isComponentInstance) &&
    Array.isArray(value.pins) &&
    value.pins.every(isPin)
  );
}

function migrateLegacyPin(raw: unknown, instanceId: string): Pin | null {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyString(raw.id, 80) || !isNonEmptyString(raw.target, 100) || !isNonEmptyString(raw.text, MAX_PIN_TEXT_LENGTH)) {
    return null;
  }
  const authorName = isNonEmptyString(raw.author, 100) ? raw.author : "Legacy reviewer";
  const resolved = typeof raw.resolved === "boolean" ? raw.resolved : false;
  return {
    schemaVersion: PIN_SCHEMA_VERSION,
    id: raw.id,
    instanceId,
    target: raw.target,
    fallbackX: 0,
    fallbackY: 0,
    text: raw.text,
    authorId: "legacy",
    authorName,
    createdAt: 0,
    resolved,
    resolvedBy: resolved ? "legacy" : null,
    replies: [],
  };
}

export function migrateBoard(
  raw: unknown,
  boardId = DEFAULT_BOARD_ID,
  workspaceId = DEFAULT_WORKSPACE_ID,
): Board {
  if (isBoard(raw)) {
    return {
      ...structuredClone(raw),
      id: boardId,
      workspaceId,
    };
  }
  if (isRecord(raw) && ("x" in raw || "y" in raw || "width" in raw || Array.isArray(raw.pins))) {
    const base = createInitialBoard(boardId, workspaceId);
    const instance = base.instances[0];
    instance.x = clamp(raw.x, -MAX_COORD, MAX_COORD, instance.x);
    instance.y = clamp(raw.y, -MAX_COORD, MAX_COORD, instance.y);
    instance.width = clamp(raw.width, MIN_INSTANCE_WIDTH, MAX_INSTANCE_WIDTH, instance.width);
    const legacyPins = Array.isArray(raw.pins) ? raw.pins : [];
    const seen = new Set<string>();
    const migratedPins: Pin[] = [];
    for (const entry of legacyPins) {
      const pin = migrateLegacyPin(entry, instance.id);
      if (pin && !seen.has(pin.id)) {
        seen.add(pin.id);
        migratedPins.push(pin);
      }
    }
    base.pins = migratedPins;
    return base;
  }
  return createInitialBoard(boardId, workspaceId);
}
