export interface DeletionCounts { documents: number; pages: number; extractions: number; reviews: number }
export function documentCounts(document: { counts?: Partial<Omit<DeletionCounts, "documents">> } & Record<string, unknown>): DeletionCounts;
export function pageCounts(job: { extraction?: unknown; reviews?: unknown[] | number; progress?: { done?: number; total?: number } }): DeletionCounts;
export function sumCounts(list: readonly Partial<DeletionCounts>[]): DeletionCounts;
export function canConfirm(counts: { reviews?: number }, acknowledged: boolean): boolean;
export function selectionState(shown: readonly number[], selected: ReadonlySet<number>): "none" | "some" | "all";
export function toggleAll(shown: readonly number[], selected: ReadonlySet<number>): Set<number>;
export function pruneSelection(selected: ReadonlySet<number>, shown: readonly number[]): Set<number>;
