export interface GlossaryFormValues { source: string; variants: string; targets: Record<string, string>; note: string }
export interface GlossaryFormEntry { source: string; variants?: string[]; targets: Record<string, string>; note?: string }
export function glossaryHash(profileId: string): string;
export function glossaryProfiles<T extends { transforms?: { glossary?: boolean; language?: string }[] }>(profiles: readonly T[] | undefined): T[];
export function filterEntries<T extends { source: string; variants?: string[]; targets?: Record<string, string>; note?: unknown }>(entries: readonly T[], query: string): T[];
export function rowActions(row: { origin: string; overridden: boolean; profile?: unknown }): ("edit" | "enable" | "disable" | "revert" | "delete")[];
export function formFromEntry(entry: { source: string; variants?: string[]; targets?: Record<string, string>; note?: unknown } | null | undefined, languages: readonly string[]): GlossaryFormValues;
export function entryFromForm(form: GlossaryFormValues): GlossaryFormEntry;
export function issuesByField(details: unknown, variants: readonly string[]): Record<string, string>;
export function duplicateOf<T extends { source: string; variants?: string[]; origin?: string }>(
  entries: readonly T[] | undefined, entry: { source: string; variants?: string[] }, edited: string | null | undefined,
): { field: "source" | "variants"; term: string; row: T } | null;
