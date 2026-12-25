export interface Window { offset: number; limit: number }
export interface Entry<T> { job: T; source: number }
export function firstWindow(total: number, size: number): Window | null;
export function olderWindow(start: number, size: number): Window | null;
export function mergeTail<T extends { id: number }>(
  entries: Map<number, Entry<T>>, source: number, tail: T[], covered: boolean,
): { entries: Map<number, Entry<T>>; touched: Set<number> };
export function staleRunning(entries: Map<number, Entry<any>>, touched: Set<number>): number[];
export function matchesFilter(job: any, filter: string): boolean;
export function summaryOf(detail: any): any;
export function createAutoLoader(options: { load: () => Promise<unknown>; hasMore: () => boolean; isNear: () => boolean }): {
  poke(): Promise<void>;
  readonly busy: boolean;
};
