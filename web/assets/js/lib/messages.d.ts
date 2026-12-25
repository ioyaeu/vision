export type Catalog = Record<string, string>;
export interface Translator {
  (key: string, params?: Record<string, unknown>): string;
  has(key: string): boolean;
  locale: string;
}
export const SUPPORTED: readonly string[];
export const FALLBACK: string;
export function pickLocale(stored: string | null | undefined, preferred?: readonly string[]): string;
export function createTranslator(catalogs: Record<string, Catalog>, locale: string): Translator;
export function errorMessage(t: Translator, error: { code?: string; message?: string } | null | undefined): string;
export function missingKeys(reference: Catalog, other: Catalog): string[];
