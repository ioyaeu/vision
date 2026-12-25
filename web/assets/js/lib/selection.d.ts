export interface KnownLike { documentId: number; state?: string; reviews?: number }
export interface PageLike { name: string; status: string; known: KnownLike | null; selected: boolean }
export interface SendOptions { target: "new" | "existing"; existingId: number | null }
export function defaultSelected(page: Pick<PageLike, "known">): boolean;
export function isSendable(page: PageLike, options: SendOptions): boolean;
export function pagesToSend<T extends PageLike>(pages: readonly T[], options: SendOptions): T[];
export function countSelected(pages: readonly PageLike[], options: SendOptions): { selected: number; total: number };
export function applyAll(selected: readonly boolean[], changeable: readonly boolean[], value: boolean): boolean[];
export function invert(selected: readonly boolean[], changeable: readonly boolean[]): boolean[];
export function applyRange(selected: readonly boolean[], changeable: readonly boolean[], from: number, to: number, value: boolean): boolean[];
export function knownKind(known: KnownLike | null | undefined): "reviewed" | "extracted" | "running" | "error" | null;
export function knownSummary(pages: readonly PageLike[]): { known: number; total: number; reviewed: number };
export function selectByKnown(pages: readonly PageLike[], changeable: readonly boolean[], alsoKnown: boolean): boolean[];
