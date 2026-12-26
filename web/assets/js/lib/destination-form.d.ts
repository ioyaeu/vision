// Types des règles du formulaire d'une destination, pour les tests.
export interface SiteRow { language?: string; path?: string; blogId?: string; categories?: string; detected?: { path: string; blogId: number } }
export interface SiteError { row: number; field: "language" | "path" | "blogId"; code: string }
export function normalizePath(text: unknown): { ok: boolean; path: string };
export function pathText(path: unknown): string;
export function readSites(rows: SiteRow[]): { sites: Record<string, { path: string; blogId: number; categories?: { name: string; parent?: string }[]; detected?: true }> | null; errors: SiteError[] };
export function rowsFromDiscovery(sites: unknown[], current: unknown): (Required<SiteRow> & { name: string; known: string[] })[];
export function serviceMessage(t: unknown, error: unknown): string;
export function fieldOfError(error: unknown, rows: SiteRow[]): { row: number | null; field: string } | null;
export function testAvailability(state: { tokenStored: boolean; tokenTyped: boolean; unreadable?: boolean }): { enabled: boolean; reason: "unsaved" | "no_token" | null };
