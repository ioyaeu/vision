export interface Sized { size: number; name?: string }
export const DEFAULT_LIMITS: Readonly<{ maxBytes: number; maxCount: number }>;
export function encodedSize(item: Sized): number;
export function planBatches<T extends Sized>(items: readonly T[], limits?: { maxBytes?: number; maxCount?: number }): T[][];
export function splitBatch<T>(batch: T[]): T[][];
