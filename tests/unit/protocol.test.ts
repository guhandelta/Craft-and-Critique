import { describe, expect, it } from "vitest";
import { applyOperation, isOperation, type Operation } from "../../src/lib/protocol";
import { initialBoard, type Pin } from "../../src/lib/board";

const pin: Pin = { id: "p1", target: "heading", text: "Please revise", author: "Ada", resolved: false };

describe("board operations", () => {
  it("resets to an independent initial state", () => {
    const next = applyOperation({ ...initialBoard, x: 900, pins: [pin] }, { id: "r", type: "reset" });
    expect(next).toEqual(initialBoard);
    expect(next).not.toBe(initialBoard);
  });
  it("sets an artboard field without mutating the previous board", () => {
    const next = applyOperation(initialBoard, { id: "s", type: "set", field: "width", value: 480 });
    expect(next.width).toBe(480);
    expect(initialBoard.width).toBe(360);
  });
  it("adds one pin and ignores its duplicate", () => {
    const op: Operation = { id: "a", type: "add-pin", pin };
    const next = applyOperation(initialBoard, op);
    expect(next.pins).toEqual([pin]);
    expect(applyOperation(next, op)).toBe(next);
  });
  it("resolves only the selected pin", () => {
    const second = { ...pin, id: "p2" };
    const next = applyOperation({ ...initialBoard, pins: [pin, second] }, { id: "v", type: "resolve-pin", pinId: "p1", resolved: true });
    expect(next.pins.map((item) => item.resolved)).toEqual([true, false]);
  });
});

describe("operation validation", () => {
  it("rejects absent and malformed envelopes", () => {
    for (const value of [null, 1, "x", {}, { id: 7, type: "reset" }, { id: "", type: "reset" }, { id: "x".repeat(81), type: "reset" }, { id: "x", type: "unknown" }]) expect(isOperation(value)).toBe(false);
  });
  it("accepts reset and bounded field updates", () => {
    expect(isOperation({ id: "r", type: "reset" })).toBe(true);
    for (const field of ["x", "y", "width"]) expect(isOperation({ id: "s", type: "set", field, value: 300 })).toBe(true);
    for (const value of [NaN, Infinity, 100000, -100000, "400"]) expect(isOperation({ id: "s", type: "set", field: "x", value })).toBe(false);
    for (const value of [239, 601]) expect(isOperation({ id: "s", type: "set", field: "width", value })).toBe(false);
    expect(isOperation({ id: "s", type: "set", field: "zoom", value: 1 })).toBe(false);
  });
  it("validates pin resolution", () => {
    expect(isOperation({ id: "v", type: "resolve-pin", pinId: "p1", resolved: true })).toBe(true);
    expect(isOperation({ id: "v", type: "resolve-pin", pinId: 2, resolved: true })).toBe(false);
    expect(isOperation({ id: "v", type: "resolve-pin", pinId: "", resolved: true })).toBe(false);
    expect(isOperation({ id: "v", type: "resolve-pin", pinId: "p".repeat(81), resolved: true })).toBe(false);
    expect(isOperation({ id: "v", type: "resolve-pin", pinId: "p1", resolved: "yes" })).toBe(false);
  });
  it("validates new pins", () => {
    expect(isOperation({ id: "a", type: "add-pin", pin })).toBe(true);
    for (const bad of [undefined, { ...pin, id: 1 }, { ...pin, id: "" }, { ...pin, id: "x".repeat(81) }, { ...pin, target: 2 }, { ...pin, target: "" }, { ...pin, target: "x".repeat(101) }, { ...pin, text: " " }, { ...pin, text: "x".repeat(2001) }, { ...pin, author: 1 }, { ...pin, author: "" }, { ...pin, author: "x".repeat(101) }, { ...pin, resolved: "no" }]) expect(isOperation({ id: "a", type: "add-pin", pin: bad })).toBe(false);
  });
});
