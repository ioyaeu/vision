export interface BoxLike { x: number; y: number; width: number; height: number }
export type RotationLike = 0 | 90 | 180 | 270;
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export interface PreparationLike { rotation: RotationLike; crop: BoxLike | null }
export interface PixelRect { left: number; top: number; width: number; height: number }
export const FULL: Readonly<BoxLike>;
export const MIN_SIZE: number;
export const HANDLES: readonly Handle[];
export function normalizeRotation(value: unknown): RotationLike;
export function rotate(rotation: number, delta: number): RotationLike;
export function turnedSize(width: number, height: number, rotation: number): { width: number; height: number };
export function clampBox(box: BoxLike | null | undefined, min?: number): BoxLike;
export function isFull(box: BoxLike | null | undefined): boolean;
export function moveBox(box: BoxLike, dx: number, dy: number): BoxLike;
export function resizeBox(box: BoxLike, handle: Handle, dx: number, dy: number, min?: number): BoxLike;
export function nudgeBox(box: BoxLike, target: Handle | "move", key: string, step: number): BoxLike | null;
export function turnBox(box: BoxLike | null | undefined, delta: number): BoxLike;
export function toOriginal(box: BoxLike, rotation: number): BoxLike;
export function fromOriginal(box: BoxLike, rotation: number): BoxLike;
export function toPixels(box: BoxLike | null | undefined, width: number, height: number, rotation?: number): PixelRect;
export function fromPixels(rect: PixelRect, width: number, height: number, rotation?: number): BoxLike;
export function keptShare(box: BoxLike | null | undefined): number;
export function toPreparation(rotation: number, box: BoxLike | null | undefined): PreparationLike;
export function isIdentity(preparation: Partial<PreparationLike> | null | undefined): boolean;
export function samePreparation(a: Partial<PreparationLike> | null | undefined, b: Partial<PreparationLike> | null | undefined): boolean;
export function applyCrop<T extends Partial<PreparationLike>>(preparations: readonly T[], crop: BoxLike | null, editable: readonly boolean[]): (T | PreparationLike)[];
export function applyRotation<T extends Partial<PreparationLike>>(preparations: readonly T[], rotation: number, editable: readonly boolean[]): (T | PreparationLike)[];
export function countPrepared(preparations: readonly (Partial<PreparationLike> | null | undefined)[]): { cropped: number; rotated: number };
export function applyScope(editable: readonly boolean[], index: number, scope: string): boolean[];
