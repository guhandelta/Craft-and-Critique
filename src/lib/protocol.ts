import { initialBoard, type Board, type Pin } from "./board";

export type BoardField = "x" | "y" | "width";
export type Operation =
  | { id: string; type: "set"; field: BoardField; value: number }
  | { id: string; type: "add-pin"; pin: Pin }
  | { id: string; type: "resolve-pin"; pinId: string; resolved: boolean }
  | { id: string; type: "reset" };
export type RoomMessage =
  | { type: "snapshot"; board: Board; revision: number }
  | { type: "applied"; op: Operation; revision: number }
  | { type: "presence"; clientId: string; x: number; y: number }
  | { type: "presence-left"; clientId: string }
  | { type: "error"; message: string };

export function applyOperation(board: Board, op: Operation): Board {
  if (op.type === "reset") return structuredClone(initialBoard);
  if (op.type === "set") return { ...board, [op.field]: op.value };
  if (op.type === "add-pin") return board.pins.some((pin) => pin.id === op.pin.id) ? board : { ...board, pins: [...board.pins, op.pin] };
  return { ...board, pins: board.pins.map((pin) => pin.id === op.pinId ? { ...pin, resolved: op.resolved } : pin) };
}

export function isOperation(input: unknown): input is Operation {
  if (!input || typeof input !== "object") return false;
  const op = input as Record<string, unknown>;
  if (typeof op.id !== "string" || op.id.length < 1 || op.id.length > 80) return false;
  if (op.type === "reset") return true;
  if (op.type === "set") return ["x", "y", "width"].includes(String(op.field)) && typeof op.value === "number" && Number.isFinite(op.value) && Math.abs(op.value) < 100000 && (op.field !== "width" || (op.value >= 240 && op.value <= 600));
  if (op.type === "resolve-pin") return typeof op.pinId === "string" && op.pinId.length > 0 && op.pinId.length <= 80 && typeof op.resolved === "boolean";
  if (op.type === "add-pin") {
    const pin = op.pin as Record<string, unknown> | undefined;
    return !!pin && typeof pin.id === "string" && pin.id.length > 0 && pin.id.length <= 80 && typeof pin.target === "string" && pin.target.length > 0 && pin.target.length <= 100 && typeof pin.text === "string" && pin.text.trim().length > 0 && pin.text.length <= 2000 && typeof pin.author === "string" && pin.author.length > 0 && pin.author.length <= 100 && typeof pin.resolved === "boolean";
  }
  return false;
}
