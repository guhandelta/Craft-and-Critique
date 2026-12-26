export type Pin = { id: string; target: string; text: string; author: string; resolved: boolean };
export type Board = { x: number; y: number; width: number; zoom: number; pins: Pin[] };
export const initialBoard: Board = { x: 170, y: 125, width: 360, zoom: 1, pins: [] };
export const storageKey = "craft-critique-board-v1";
