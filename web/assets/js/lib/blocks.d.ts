// Types des règles d'affichage des blocs, pour les tests.
export interface BlockLike {
  uncertain?: unknown[];
  parts?: { pageIndex: number; jobId: number; name: string }[];
  transforms?: { state?: string }[];
}
export interface TransformView {
  state: "absent" | "pending" | "running" | "done" | "stale" | "error";
  badge: string;
  action: "run" | "cancel" | "redo";
  busy: boolean;
  text: string | null;
  stale: boolean;
  uncertain: boolean;
  result: Record<string, unknown> | null;
  error: { code?: string; message?: string } | null;
}

export function sortBlocks<T extends BlockLike>(blocks: T[] | undefined): T[];
export function countUncertain(blocks: BlockLike[] | undefined): number;
export function blockPages(block: BlockLike): { jobId: number; name: string; number: number }[];
export function hasRunning(blocks: BlockLike[] | undefined): boolean;
export function transformView(transform: unknown): TransformView;
export function declaresAssembly(profiles: { id: string; assembly?: unknown }[] | undefined, profileId: string): boolean;
export function labelOf(transform: { id?: string; label?: Record<string, string> }, locale: string): string;
export interface TargetView { known: boolean; provider: string; model: string; remote: boolean; needsConsent: boolean }
export function targetView(view: unknown, transformId: string, consents: ReadonlySet<string>): TargetView;
export function sourceText(block: unknown, transform: unknown): string;
export function columnsOf(view: unknown, block: unknown): { id: string; label?: Record<string, string>; source?: string }[];
export function retiredResults(view: unknown, block: unknown): { id: string; label?: Record<string, string>; result: Record<string, unknown> }[];
export function documentTitle(document: { name?: string; reference?: string } | undefined): string;
export function hasSource(block: unknown, transform: unknown): boolean;
export function consentNeeds(view: unknown, consents: ReadonlySet<string>): { targets: { provider: string; models: string[]; remote: boolean }[]; pending: string[] };
export interface CardView extends TransformView {
  action: any;
  translation: boolean;
  title: { text: string | null; origin: "composed" | "translated" } | null;
  ownTitle: string | null;
  locked: boolean;
  glossary: { source: string; target: string; note?: string }[];
  glossaryUnset: string[];
  /** Date de la correction manuelle que porte le résultat affiché ; null sans correction. */
  manual: string | null;
  editable: boolean;
}
export function cardView(view: unknown, block: unknown, declared: unknown, consents: ReadonlySet<string>): CardView;
export function blockTranslationPlan(view: unknown, block: unknown): string[];
export function translationPlan(view: unknown, options?: { includeDoubtful?: boolean }): { blocks: string[]; count: number; doubtful: { id: string; title: string }[]; languages: number };
export function endLine(view: unknown, block: unknown, textField: string): string | null;
export function translatedEndLine(view: unknown, textField: string, declared: unknown, result: unknown): string | null;
