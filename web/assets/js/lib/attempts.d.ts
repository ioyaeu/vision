export type FieldStatus = "same" | "form" | "different" | "missing" | "extra" | "both_empty";
export interface AttemptLike {
  id?: number; provider: string; model?: string; usedModel?: string; reader?: string; interpreter?: string; withImage?: boolean;
}
export interface Target { provider: string; model?: string; reader?: string; withImage?: boolean }
export interface ComparisonLike {
  fields: string[];
  review: unknown;
  attempts: { id: number }[];
  persons: {
    review: Record<string, unknown> | null;
    attempts: Record<string, { present: boolean; values: Record<string, unknown>; statuses?: Record<string, string> }>;
  }[];
}
export interface ComparisonRow {
  person: number; field: string; inReview: boolean; review: unknown; differs: boolean;
  cells: { attemptId: number; present: boolean; value: unknown; status: FieldStatus | null }[];
}
export function attemptTarget(attempt: AttemptLike | null | undefined): Target | null;
export function attemptModel(attempt: AttemptLike | null | undefined): string;
export function hasActiveAttempt(job: unknown): boolean;
export function attemptsSignature(job: unknown): string;
export const STATUS_MARKS: Record<string, string>;
export function isDifference(status: string | null): boolean;
export function displayValue(value: unknown): string;
export function comparisonRows(comparison: ComparisonLike): ComparisonRow[];
export function tally(comparison: ComparisonLike, attemptId: number): { compared: number; agree: number } | null;
