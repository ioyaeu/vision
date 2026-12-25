export type JobState = "pending" | "running" | "done" | "error" | "cancelled";
export interface JobLike {
  id: number;
  documentId: number;
  pageIndex: number;
  pageName: string;
  state: JobState;
  reviews?: number;
  attemptCount?: number;
  activeAttempt?: { id: number; state: JobState; provider?: string; model?: string };
  documentName?: string;
  documentReference?: string;
  createdAt?: string;
}
export interface QueueLike {
  paused: boolean;
  current: { jobId: number; provider: string; model?: string; startedAt: string } | null;
  pending: number;
  medianDurationMs: Record<string, number>;
  /** Transformations de blocs en attente ou en cours ; absent quand il n'y en a aucune. */
  transforms?: { pending: number; current: { documentId: number; provider: string; model?: string; startedAt: string } | null };
}
export interface DocumentGroup<T> { documentId: number; name: string; reference: string; jobs: T[] }
export function needsReview(job: JobLike): boolean;
export function displayState(job: JobLike): "pending" | "running" | "review" | "reviewed" | "error" | "cancelled";
export function hasActive(jobs: readonly JobLike[]): boolean;
export function shouldRefresh(input: { jobs: readonly JobLike[]; queue: QueueLike | null; visible: boolean }): boolean;
export function queriesFor(filter: string, search: string, documentId?: number | null): Record<string, string | number>[];
export function queueHash(filter: string, documentId: number | null): string;
export function groupByDocument<T extends JobLike>(jobs: readonly T[]): DocumentGroup<T>[];
export function nextToReview(jobs: readonly JobLike[], current: JobLike): number | null;
export function neighbor(jobs: readonly JobLike[], id: number, delta: number): number | null;
export function fieldErrors(details: unknown, multiple: boolean): {
  fields: { index: number; name: string; message: string }[];
  general: string[];
};
export function parseRaw(raw: unknown): { transcription: string | null; answer: string };
export function estimateRemainingMs(queue: QueueLike | null, now: number): number | null;
