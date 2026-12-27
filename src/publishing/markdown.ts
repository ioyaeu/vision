// Sous-ensemble fermé de Markdown rendu en HTML d'article. L'analyse est celle du navigateur, le même
// fichier (web/assets/js/lib/markdown.js, module pur sans document) : ce que l'écran montre mis en forme
// et ce qui part sur le site ont la même structure. Ici, l'arbre devient du HTML.
//
// Sûreté : le texte ne passe dans la sortie que par escapeText ; les seules balises écrites sont celles de
// ce fichier, sans attribut — sauf dans un tableau : l'étendue d'une case (colspan), un entier calculé ici,
// et l'habillage (style), des valeurs fixes de ce fichier ; et le retrait des vers, valeur fixe elle aussi. Aucune entrée n'est une erreur : un Markdown mal formé reste du texte.
import { parseInline, parseMarkdown } from "../../web/assets/js/lib/markdown.js";
import type { InlineNode, TableCell } from "../../web/assets/js/lib/markdown.js";
import { escapeText } from "./escape.ts";

/**
 * Niveaux des titres « # », « ## », « ### ». Le titre de l'article est le h1 de la page, l'intertitre du
 * gabarit un h2 : les titres du texte viennent dessous, sans jamais se confondre avec lui.
 */
const HEADING_TAGS = ["h3", "h4", "h5"] as const;

/** HTML d'une suite de nœuds. Itératif : la profondeur est bornée (italique dans gras, ou l'inverse). */
const inlineHtml = (nodes: InlineNode[]): string =>
  nodes.map((node) => (node.type === "text" ? escapeText(node.text) : `<${node.type}>${inlineHtml(node.children)}</${node.type}>`)).join("");

/** Italique, gras et échappements d'une ligne ; le reste est échappé. Toute balise ouverte est fermée, dans l'ordre. */
export const markdownInline = (line: string): string => inlineHtml(parseInline(line));

/** Étendue la plus grande qu'un navigateur accepte pour une case. */
const MAX_SPAN = 1000;

/**
 * Habillage d'un tableau, écrit avec lui : bien des thèmes n'en donnent aucun, et les cases se touchent. Le
 * cadre défile quand le tableau est plus large que l'écran. Seulement des propriétés que le filtre de
 * WordPress garde pour un compte Éditeur (« overflow-x », lui, serait retiré).
 */
export const TABLE_STYLES = {
  frame: "overflow:auto",
  table: "border-collapse:collapse;margin:1em 0",
  cell: "border:1px solid #b5b5b5;padding:0.35em 0.6em;text-align:left;vertical-align:top",
} as const;

/**
 * Retrait des vers (chant, poème), écrit avec eux : une valeur fixe, d'une propriété que le filtre de
 * WordPress garde pour un compte Éditeur.
 */
export const VERSE_STYLE = "margin-left:2em";

/** Ligne d'un tableau : ses cases, l'étendue écrite quand elle dépasse une colonne. */
const rowHtml = (tag: "th" | "td", cells: TableCell[]): string =>
  `<tr>${cells.map((cell) => `<${tag}${Number.isInteger(cell.span) && cell.span > 1 ? ` colspan="${Math.min(cell.span, MAX_SPAN)}"` : ""} style="${TABLE_STYLES.cell}">${inlineHtml(cell.children)}</${tag}>`).join("")}</tr>`;

/**
 * Blocs HTML d'un texte, dans l'ordre : un titre, une citation (les lignes « > » qui se suivent, un
 * paragraphe par ligne), un tableau (les lignes « | » qui se suivent), des vers (les lignes « : » qui se
 * suivent, un paragraphe en retrait par strophe) ou un paragraphe par ligne non vide. Un texte sans marque rend exactement les
 * paragraphes échappés d'avant.
 */
export function markdownBlocks(text: string): string[] {
  return parseMarkdown(text).map((block) => {
    if (block.type === "table") {
      return `<div style="${TABLE_STYLES.frame}"><table style="${TABLE_STYLES.table}">${block.head ? `<thead>${block.head.map((row) => rowHtml("th", row)).join("")}</thead>` : ""}${block.rows.length > 0 ? `<tbody>${block.rows.map((row) => rowHtml("td", row)).join("")}</tbody>` : ""}</table></div>`;
    }
    if (block.type === "verse") return block.stanzas.map((lines) => `<p style="${VERSE_STYLE}">${lines.map(inlineHtml).join("<br>")}</p>`).join("");
    if (block.type === "quote") return `<blockquote>${block.paragraphs.map((paragraph) => `<p>${inlineHtml(paragraph)}</p>`).join("")}</blockquote>`;
    const tag = block.type === "heading" ? HEADING_TAGS[block.level - 1]! : "p";
    return `<${tag}>${inlineHtml(block.children)}</${tag}>`;
  });
}
