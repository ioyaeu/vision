// Affichage mis en forme d'un texte en Markdown (sous-ensemble du profil, voir lib/markdown.js). Chaque
// nœud est créé un à un et son texte posé tel quel : rien de ce que le texte contient n'est interprété.
import { h } from "./dom.js";
import { PART_MARK, parseMarkdown } from "./lib/markdown.js";

// Titres du texte : sous ceux de l'écran (h1 à h3), quel que soit l'endroit où le texte est montré.
const HEADING_TAGS = ["h4", "h5", "h6"];

/**
 * Conteneur d'un texte mis en forme. `class` : classes ajoutées au conteneur ; `lang` : langue du texte ;
 * `mark(index)` : nœud à placer au n-ième repère de partie du texte (voir markParts) — sans elle, les
 * repères ne sont pas affichés. La direction suit le texte (russe, français).
 */
export function markdownView(text, { class: className = "", lang = null, mark = null } = {}) {
  let seen = 0;
  /** Texte d'un nœud, repères de partie remplacés par leur lien. */
  const pieces = (value) => {
    if (!value.includes(PART_MARK)) return [value];
    return value.split(PART_MARK).flatMap((piece, index) => [index > 0 && mark ? mark(seen++) : null, piece === "" ? null : piece]);
  };
  const inline = (nodes) => nodes.flatMap((node) => (node.type === "text" ? pieces(node.text) : [h(node.type === "strong" ? "strong" : "em", {}, inline(node.children))]));
  const row = (tag, cells) => h("tr", {}, cells.map((cell) => h(tag, { colspan: cell.span > 1 ? String(Math.min(cell.span, 1000)) : null }, inline(cell.children))));
  return h("div", { class: `md${className ? ` ${className}` : ""}`, dir: "auto", lang }, parseMarkdown(text).flatMap((block) => {
    if (block.type === "table") {
      return h("table", { class: "md__table" }, [
        block.head ? h("thead", {}, block.head.map((cells) => row("th", cells))) : null,
        block.rows.length > 0 ? h("tbody", {}, block.rows.map((cells) => row("td", cells))) : null,
      ]);
    }
    if (block.type === "verse") return block.stanzas.map((lines) => h("p", { class: "md__verse" }, lines.flatMap((line, index) => [index > 0 ? h("br", {}) : null, ...inline(line)])));
    if (block.type === "quote") return h("blockquote", { class: "md__quote" }, block.paragraphs.map((paragraph) => h("p", {}, inline(paragraph))));
    if (block.type === "heading") return h(HEADING_TAGS[block.level - 1], { class: `md__h md__h--${block.level}` }, inline(block.children));
    return h("p", {}, inline(block.children));
  }));
}
