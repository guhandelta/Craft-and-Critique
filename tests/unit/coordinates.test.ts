import { describe, expect, it } from "vitest";
import {
  artboardToBoard,
  boardRectToViewportRect,
  boardToArtboard,
  boardToScreen,
  computePinAnchor,
  screenRectToBoardRect,
  screenToBoard,
  type CanvasTransform,
} from "../../src/lib/coordinates";

const transform: CanvasTransform = {
  panX: 40,
  panY: -20,
  zoom: 1.5,
  scrollLeft: 100,
  scrollTop: 50,
  viewportLeft: 215,
  viewportTop: 132,
};

describe("canvas coordinate transforms", () => {
  it("round-trips screen <-> board across pan, zoom, scroll, and viewport offsets", () => {
    const screen = { x: 640, y: 410 };
    const board = screenToBoard(screen, transform);
    const back = boardToScreen(board, transform);
    expect(back.x).toBeCloseTo(screen.x, 6);
    expect(back.y).toBeCloseTo(screen.y, 6);
  });

  it("guards against zero or negative zoom", () => {
    const zero = { ...transform, zoom: 0 };
    expect(screenToBoard({ x: 215, y: 132 }, zero)).toEqual({
      x: 100 - 40,
      y: 50 + 20,
    });
  });

  it("converts board <-> artboard coordinates", () => {
    const origin = { x: 170, y: 125 };
    const local = boardToArtboard({ x: 250, y: 200 }, origin);
    expect(local).toEqual({ x: 80, y: 75 });
    expect(artboardToBoard(local, origin)).toEqual({ x: 250, y: 200 });
  });

  it("transforms rects between screen, board, and viewport spaces", () => {
    const screenRect = { left: 400, top: 300, width: 150, height: 60 };
    const boardRect = screenRectToBoardRect(screenRect, transform);
    expect(boardRect.width).toBeCloseTo(100, 6);
    expect(boardRect.height).toBeCloseTo(40, 6);

    const vpRect = boardRectToViewportRect(boardRect, transform);
    expect(vpRect.width).toBeCloseTo(150, 6);
    expect(vpRect.height).toBeCloseTo(60, 6);
  });

  it("computes anchored and fallback pin positions", () => {
    const anchored = computePinAnchor(
      { left: 400, top: 300, width: 150, height: 60 },
      { x: 170, y: 125 },
      { x: 10, y: 20 },
      transform,
    );
    expect(anchored.anchored).toBe(true);
    const boardRect = screenRectToBoardRect({ left: 400, top: 300, width: 150, height: 60 }, transform);
    expect(anchored.x).toBeCloseTo(boardRect.left + boardRect.width, 6);
    expect(anchored.y).toBeCloseTo(boardRect.top, 6);

    const fallback = computePinAnchor(null, { x: 170, y: 125 }, { x: 10, y: 20 }, transform);
    expect(fallback).toEqual({ x: 180, y: 145, anchored: false });
  });
});
