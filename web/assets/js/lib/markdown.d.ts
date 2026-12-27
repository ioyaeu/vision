// Types du sous-ensemble Markdown partagé par le navigateur et le service.
export type InlineNode = { type: "text"; text: string } | { type: "em" | "strong"; children: InlineNode[] };
export type MarkdownBlock =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: "quote"; paragraphs: InlineNode[][] }
  | { type: "verse"; stanzas: InlineNode[][][] }
  | { type: "table"; head: TableCell[][] | null; rows: TableCell[][] };
/** Case d'un tableau ; `span` : nombre de colonnes couvertes (1 ou plus). */
export interface TableCell { children: InlineNode[]; span: number }

export function linesOf(text: string | null | undefined): string[];
export function parseInline(line: string): InlineNode[];
export function parseMarkdown(text: string | null | undefined): MarkdownBlock[];
export function plainBlocks(text: string | null | undefined): MarkdownBlock[];
export function markdownFields(profile: unknown): string[];
export const PART_MARK: string;
export function markParts<T extends { text?: string; separator?: string }>(parts: readonly T[] | undefined): { text: string; marked: T[] };
