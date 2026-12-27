// Types des règles d'affichage de la publication, pour les tests.
export function declaresPublish(profiles: unknown, profileId: string): boolean;
export function tabsFor(profiles: unknown, profileId: string): string[];
export function nextTab(tabs: string[], current: string, key: string): string | null;
export function blockWord(label: Record<string, { one: string; other: string }> | undefined, locale: string, count: number): string | null;
export interface CellView {
  state: string; badge: string; label: string;
  reasons: { code: string; detail: string; message?: string }[];
  candidates: { postId: number; title: string; status: string; link?: string }[];
  categories: string[];
  outdated: boolean; canPublish: boolean; translate: "run" | "redo" | null; article: Record<string, unknown> | null;
  online: "publish" | "future" | "private" | "pending" | "other" | null;
  lostDate: { site: string; expected: string } | null;
}
export function onlineKind(cell: unknown): CellView["online"];
export function cellView(cell: unknown): CellView;
export function lostDatesOf(view: unknown): { id: string; title: string; language: string; site: string; expected: string }[];
export function skippedByReason(skipped: unknown): [string, number][];
export function confirmationsFor(block: unknown, cell: unknown): string[];
export function reviewView(block: unknown): { state: string; badge: string; pages: number };
export function batchPlan(view: unknown, confirm: Record<string, boolean | undefined>): {
  ready: { id: string; title: string; languages: string[] }[];
  blocked: { id: string; title: string; reasons: { code: string; detail?: string }[] }[];
  upToDate: string[];
  online: { id: string; title: string; language: string; status: string }[];
  confirmations: { uncertain: number; unreviewed: number; online: number };
};
export function isBusy(view: unknown): boolean;
export function safeLink(link: unknown): string | null;
export function parseSiteCategories(text: string): { name: string; parent?: string }[];
export function siteCategoriesText(categories: { name: string; parent?: string }[] | undefined): string;
