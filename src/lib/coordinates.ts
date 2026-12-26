export type Point = { x: number; y: number };
export type Rect = { left: number; top: number; width: number; height: number };

export type CanvasTransform = {
  panX: number;
  panY: number;
  zoom: number;
  scrollLeft: number;
  scrollTop: number;
  viewportLeft: number;
  viewportTop: number;
};

function safeZoom(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/**
 * Matches CSS: `transform-origin: 0 0; transform: scale(zoom) translate(panX, panY)`
 * inside a scrollable viewport at (viewportLeft, viewportTop).
 */
export function screenToBoard(point: Point, t: CanvasTransform): Point {
  const z = safeZoom(t.zoom);
  return {
    x: (point.x - t.viewportLeft + t.scrollLeft) / z - t.panX,
    y: (point.y - t.viewportTop + t.scrollTop) / z - t.panY,
  };
}

export function boardToScreen(point: Point, t: CanvasTransform): Point {
  const z = safeZoom(t.zoom);
  return {
    x: (point.x + t.panX) * z - t.scrollLeft + t.viewportLeft,
    y: (point.y + t.panY) * z - t.scrollTop + t.viewportTop,
  };
}

export function boardToArtboard(point: Point, artboardOrigin: Point): Point {
  return {
    x: point.x - artboardOrigin.x,
    y: point.y - artboardOrigin.y,
  };
}

export function artboardToBoard(point: Point, artboardOrigin: Point): Point {
  return {
    x: point.x + artboardOrigin.x,
    y: point.y + artboardOrigin.y,
  };
}

export function screenRectToBoardRect(rect: Rect, t: CanvasTransform): Rect {
  const z = safeZoom(t.zoom);
  const origin = screenToBoard({ x: rect.left, y: rect.top }, t);
  return {
    left: origin.x,
    top: origin.y,
    width: rect.width / z,
    height: rect.height / z,
  };
}

export function boardRectToViewportRect(rect: Rect, t: CanvasTransform): Rect {
  const z = safeZoom(t.zoom);
  return {
    left: (rect.left + t.panX) * z,
    top: (rect.top + t.panY) * z,
    width: rect.width * z,
    height: rect.height * z,
  };
}

export function computePinAnchor(
  targetScreenRect: Rect | null,
  artboardOrigin: Point,
  fallbackLocal: Point,
  t: CanvasTransform,
): { x: number; y: number; anchored: boolean } {
  if (targetScreenRect && targetScreenRect.width >= 0 && targetScreenRect.height >= 0) {
    const boardRect = screenRectToBoardRect(targetScreenRect, t);
    return {
      x: boardRect.left + boardRect.width,
      y: boardRect.top,
      anchored: true,
    };
  }
  const boardFallback = artboardToBoard(fallbackLocal, artboardOrigin);
  return {
    x: boardFallback.x,
    y: boardFallback.y,
    anchored: false,
  };
}
