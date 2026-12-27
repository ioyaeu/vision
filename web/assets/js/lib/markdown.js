// Sous-ensemble fermé de Markdown des textes d'un profil qui le déclare (« markup » de ses règles
// d'assemblage). Module pur, sans document : le MÊME fichier sert au navigateur (affichage mis en forme) et
// au service (HTML des articles, src/publishing/markdown.ts), pour que les deux lisent la même structure.
//
// Ce qui est reconnu, et rien d'autre :
//   - en début de ligne : « # », « ## », « ### » suivis d'une espace (titres) ; « > » (citation, pour une
//     remarque mise en avant) ;
//   - dans une ligne : « *italique* », « **gras** », « ***les deux*** » ;
//     la marque ouvrante suit le début de la ligne, une espace ou une ponctuation ouvrante, la fermante
//     précède la fin de la ligne, une espace ou une ponctuation : pas d'emphase au milieu d'un mot ou d'un
//     nombre, et un appel de note (« *) ») reste du texte ;
//   - en début de ligne : « | » (ligne d'un tableau, cases séparées par « | ») ; les lignes « | » qui se
//     suivent forment un tableau, une ligne vide le termine. Une ligne qui n'a que des tirets
//     (« |---|---| ») fait de la ligne d'avant l'en-tête d'un tableau, qui commence là : deux tableaux à la
//     suite, ou des intitulés réimprimés en tête de page, donnent deux tableaux. Un en-tête peut tenir sur
//     deux lignes, la première groupant des colonnes (« || », case vide, ou moins de cases que la seconde). Deux barres collées (« || ») : la case d'avant s'étend sur une colonne de plus ; une espace
//     entre deux barres (« | | ») : une case vide. Une ligne plus courte que les autres : sa dernière case
//     va jusqu'au bout du tableau (ligne imprimée en travers des colonnes) ;
//   - en début de ligne : « : » suivi d'une espace (vers d'un chant, d'un poème, imprimés en retrait) ; les
//     lignes « : » qui se suivent forment un seul bloc en retrait, chaque vers sur sa ligne ; une ligne
//     « : » seule, ou une ligne vide entre deux vers, sépare deux strophes. « :: », « ::: », « :::: » : un
//     vers décalé d'un, deux ou trois crans de plus (deux cadratins par cran, écrits dans le texte du vers).
//     Deux-points sans espace (« :) », « ::x »), ou plus de quatre : du texte ;
//   - « \ » devant « * », « # », « > », « | », « : » ou « \ » : le caractère lui-même, tel qu'il est imprimé.
// Tout le reste est du texte : une ligne non vide est un paragraphe, une liste garde ses marques imprimées
// (« I. », « 1. », « а) »), il n'y a ni lien, ni image, ni code, ni HTML.
//
// L'analyse rend un arbre de données, jamais du HTML : c'est à l'appelant d'échapper (service) ou de poser
// le texte par textContent (navigateur). Une marque sans sa paire reste un caractère : aucune entrée n'est
// une erreur. Le parcours se fait caractère par caractère, sans expression rationnelle à retour arrière :
// le temps est linéaire dans la longueur du texte.

// Repère d'une partie dans le texte d'un bloc : un caractère à usage privé, que l'affichage remplace par le
// lien vers la page. Un texte qui en contiendrait déjà un le perd (il ne s'imprime pas).
export const PART_MARK = "\uE000";
const MAX_HEADING = 3;
const MAX_VERSE = 4;
// Décalage d'un vers par cran au-delà du premier : deux cadratins, des caractères ordinaires du texte.
const VERSE_STEP = "\u2003\u2003";
const ESCAPABLE = "\\*#>|:";
const KINDS = { 1: "em", 2: "strong" };
const isSpace = (character) => character === undefined || /\s/.test(character);
// Ponctuation devant laquelle une emphase peut s'ouvrir (parenthèse, crochet, guillemet ouvrant, tiret) et
// ponctuation, quelle qu'elle soit, devant laquelle elle peut se fermer. Un caractère à la fois.
const OPENING = /^[\p{Ps}\p{Pi}"'\u2014\u2013]$/u;
const PUNCTUATION = /^\p{P}$/u;

/** Lignes non vides d'un texte, sans leurs espaces de bord : une ligne, un bloc. */
export const linesOf = (text) => String(text ?? "").split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line !== "");

/** Ajoute un nœud à une liste ; deux textes qui se suivent n'en font qu'un. */
function push(nodes, node) {
  const last = nodes[nodes.length - 1];
  if (node.type === "text" && last?.type === "text") last.text += node.text;
  else nodes.push(node);
}

/**
 * Italique, gras et échappements d'une ligne : liste de nœuds `{ type: "text", text }` et
 * `{ type: "em" | "strong", children }`, toujours bien imbriqués.
 */
export function parseInline(line) {
  const root = [];
  // Marques ouvertes, de l'extérieur vers l'intérieur : taille (1 : italique, 2 : gras) et contenu en cours.
  const open = [];
  let text = "";
  const target = () => (open.length > 0 ? open[open.length - 1].children : root);
  const flush = () => {
    if (text !== "") push(target(), { type: "text", text });
    text = "";
  };
  /** Une marque jamais fermée redevient ses astérisques, suivis de son contenu, dans ce qui l'entoure. */
  const abandon = () => {
    const frame = open.pop();
    const into = target();
    push(into, { type: "text", text: "*".repeat(frame.size) });
    for (const node of frame.children) push(into, node);
  };
  /** Une marque : ferme la marque ouverte de sa taille, sinon en ouvre une, sinon reste un caractère. */
  const mark = (size, canOpen, canClose) => {
    const found = open.findLastIndex((frame) => frame.size === size);
    if (found !== -1 && canClose) {
      flush();
      // Une marque ouverte après celle-ci et jamais fermée (croisement) reste littérale.
      while (open.length > found + 1) abandon();
      const frame = open.pop();
      push(target(), { type: KINDS[size], children: frame.children });
    } else if (found === -1 && canOpen) {
      flush();
      open.push({ size, children: [] });
    } else text += "*".repeat(size);
  };

  let index = 0;
  while (index < line.length) {
    const character = line[index];
    if (character === "\\" && index + 1 < line.length && ESCAPABLE.includes(line[index + 1])) {
      text += line[index + 1];
      index += 2;
    } else if (character === "*") {
      let end = index;
      while (line[end] === "*") end += 1;
      const run = end - index;
      // Ouvrante : en début de ligne, après une espace ou une ponctuation ouvrante, et devant un caractère
      // visible autre que « ) » ; fermante : après un caractère visible, et devant la fin de ligne, une espace
      // ou une ponctuation. Jamais au milieu d'un mot ou d'un nombre (« 2*3*4 », « 2 * 3 »), et un appel de
      // note (« *) », « **) ») n'ouvre rien : ces astérisques restent du texte.
      // Un repère de partie (voir markParts) n'est pas un caractère du texte : le voisin est cherché au-delà.
      let left = index - 1;
      while (line[left] === PART_MARK) left -= 1;
      let right = end;
      while (line[right] === PART_MARK) right += 1;
      const before = line[left];
      const after = line[right];
      const canOpen = (left < 0 || isSpace(before) || OPENING.test(before)) && !isSpace(after) && after !== ")";
      const canClose = left >= 0 && !isSpace(before) && (isSpace(after) || PUNCTUATION.test(after));
      if (run === 1 || run === 2) mark(run, canOpen, canClose);
      else if (run === 3) {
        // Gras et italique ensemble : la marque intérieure se ferme la première.
        const inner = open.length > 0 ? open[open.length - 1].size : 1;
        const order = canClose && open.length > 0 ? [inner, inner === 1 ? 2 : 1] : [2, 1];
        for (const size of order) mark(size, canOpen, canClose);
      } else text += line.slice(index, end);
      index = end;
    } else {
      text += character;
      index += 1;
    }
  }
  flush();
  while (open.length > 0) abandon();
  return root;
}

/** Cran (1 à 4) et texte d'un vers, texte vide pour une ligne de deux-points seuls ; null si la ligne n'en est pas un. */
function verseOf(line) {
  let depth = 0;
  while (line[depth] === ":") depth += 1;
  if (depth < 1 || depth > MAX_VERSE || (depth < line.length && line[depth] !== " " && line[depth] !== "\t")) return null;
  return { depth, text: line.slice(depth).trim() };
}

/** Niveau (1 à 3) et texte d'une ligne de titre ; null si la ligne n'en est pas une. */
function headingOf(line) {
  let level = 0;
  while (line[level] === "#") level += 1;
  if (level < 1 || level > MAX_HEADING || (line[level] !== " " && line[level] !== "\t")) return null;
  const text = line.slice(level).trim();
  return text === "" ? null : { level, text };
}

// Ligne de séparation d'un en-tête de tableau : des cases de tirets, deux-points d'alignement tolérés.
// Deux tirets au moins : un tiret seul est une case imprimée (« rien »).
const SEPARATOR_CELL = /^:?-{2,}:?$/;

/**
 * Cases d'une ligne de tableau (elle commence par « | ») : `{ raw, span }`, le texte brut de la case et le
 * nombre de colonnes qu'elle couvre. La barre finale est facultative ; « \| » est une barre du texte. Une
 * case strictement vide (deux barres collées) étend la case d'avant ; en tête de ligne, c'est une case vide.
 */
function tableCells(line) {
  const pieces = [];
  let piece = "";
  let index = 1;
  while (index < line.length) {
    const character = line[index];
    if (character === "\\" && index + 1 < line.length) {
      // L'échappement reste dans la case : c'est l'analyse de la ligne qui le lit.
      piece += character + line[index + 1];
      index += 2;
    } else if (character === "|") {
      pieces.push(piece);
      piece = "";
      index += 1;
    } else {
      piece += character;
      index += 1;
    }
  }
  // Ce qui suit la dernière barre : une case, sauf si la ligne finit par cette barre.
  if (piece.trim() !== "") pieces.push(piece);
  const cells = [];
  for (const raw of pieces) {
    if (raw === "" && cells.length > 0) cells[cells.length - 1].span += 1;
    else cells.push({ raw: raw.trim(), span: 1 });
  }
  return cells;
}

/** Tableau d'un en-tête (ses lignes, ou null) et de ses lignes : chaque ligne plus courte voit sa dernière case aller jusqu'au bout. */
function tableOf(head, rows) {
  const width = (cells) => cells.reduce((sum, cell) => sum + cell.span, 0);
  const columns = [head ?? [], rows].reduce((most, lines) => lines.reduce((wide, cells) => Math.max(wide, width(cells)), most), 0);
  const finish = (cells) => {
    cells[cells.length - 1].span += columns - width(cells);
    return cells.map((cell) => ({ children: parseInline(cell.raw), span: cell.span }));
  };
  return { type: "table", head: head ? head.map(finish) : null, rows: rows.map(finish) };
}

const cellText = (cell) => cell.raw.replaceAll(PART_MARK, "").trim();

/**
 * Nombre de lignes, à la fin de `rows`, qui forment l'en-tête annoncé par une ligne de tirets : celles de
 * l'en-tête précédent si elles sont réimprimées telles quelles ; deux si le tableau commence par deux lignes
 * dont la première groupe des colonnes (case étendue, case vide, ou moins de cases que la seconde) ; une sinon.
 */
function headSize(rows, before) {
  const same = (cells, others) => cells.length === others.length && cells.every((cell, index) => cellText(cell) === cellText(others[index]));
  if (before && before.length <= rows.length && rows.slice(-before.length).every((cells, index) => same(cells, before[index]))) return before.length;
  if (before || rows.length !== 2) return 1;
  const [upper, lower] = rows;
  return upper.some((cell) => cell.span > 1 || cellText(cell) === "") || upper.length < lower.length ? 2 : 1;
}

/** Tableaux des lignes « | » qui se suivent, dans l'ordre ; aucun si aucune ligne n'a de case. */
function tablesOf(lines) {
  const tables = [];
  let head = null;
  let rows = [];
  const close = () => {
    if (head || rows.length > 0) tables.push(tableOf(head, rows));
  };
  for (const cells of lines.map(tableCells)) {
    if (cells.length === 0) continue;
    if (rows.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cellText(cell)))) {
      const next = rows.splice(-headSize(rows, head));
      // Une page commence par cette ligne : son repère passe à la fin de l'en-tête, sans changer de rang.
      if (cells.some((cell) => cell.raw.includes(PART_MARK))) next.at(-1).at(-1).raw += PART_MARK;
      close();
      head = next;
      rows = [];
    } else rows.push(cells);
  }
  close();
  return tables;
}

/**
 * Blocs d'un texte, dans l'ordre : `{ type: "heading", level, children }`, `{ type: "quote", paragraphs }`
 * (les lignes « > » qui se suivent, un paragraphe par ligne), `{ type: "table", head, rows }` (les lignes
 * « | » qui se suivent ; `head` : lignes d'en-tête ou null ; une case : `{ children, span }`),
 * `{ type: "verse", stanzas }` (les lignes « : » qui se suivent ; une strophe : ses vers, chacun une liste
 * de nœuds) ou `{ type: "paragraph", children }` par ligne non vide.
 */
export function parseMarkdown(text) {
  const blocks = [];
  let quote = null;
  let table = null;
  let verse = null;
  // Une ligne « : » seule ou une ligne vide a été vue depuis le dernier vers : le suivant ouvre une strophe.
  let stanzaEnded = false;
  const closeTable = () => {
    if (table) blocks.push(...tablesOf(table));
    table = null;
  };
  for (const row of String(text ?? "").split(/\r\n|\r|\n/)) {
    const line = row.trim();
    if (line === "") {
      closeTable();
      stanzaEnded = true;
      continue;
    }
    const verseLine = verseOf(line);
    if (verseLine) {
      closeTable();
      quote = null;
      if (verseLine.text === "") stanzaEnded = true;
      else {
        if (!verse) blocks.push(verse = { type: "verse", stanzas: [[]] });
        else if (stanzaEnded) verse.stanzas.push([]);
        stanzaEnded = false;
        const nodes = [];
        if (verseLine.depth > 1) nodes.push({ type: "text", text: VERSE_STEP.repeat(verseLine.depth - 1) });
        for (const node of parseInline(verseLine.text)) push(nodes, node);
        verse.stanzas.at(-1).push(nodes);
      }
      continue;
    }
    verse = null;
    if (line[0] === "|") {
      quote = null;
      (table ??= []).push(line);
      continue;
    }
    closeTable();
    if (line[0] === ">") {
      const inside = line.slice(1).trim();
      if (inside === "") continue;
      if (!quote) blocks.push(quote = { type: "quote", paragraphs: [] });
      quote.paragraphs.push(parseInline(inside));
      continue;
    }
    quote = null;
    const heading = headingOf(line);
    blocks.push(heading ? { type: "heading", level: heading.level, children: parseInline(heading.text) } : { type: "paragraph", children: parseInline(line) });
  }
  closeTable();
  return blocks;
}

/** Blocs d'un texte sans balisage : un paragraphe par ligne non vide, rien d'interprété. */
export const plainBlocks = (text) => linesOf(text).map((line) => ({ type: "paragraph", children: [{ type: "text", text: line }] }));

/**
 * Champs de texte d'une page que le profil déclare en Markdown : le texte assemblé et les textes
 * supplémentaires, quand ses règles d'assemblage portent « markup »: "markdown" ; aucun sinon.
 */
export function markdownFields(profile) {
  const rules = profile?.assembly;
  if (!rules || rules.markup !== "markdown") return [];
  return [rules.textField, ...(Array.isArray(rules.extraTextFields) ? rules.extraTextFields : [])].filter((field) => typeof field === "string");
}

const BLOCK_PREFIX = /^(?:#{1,3}[ \t]+|>[ \t]*|\|[ \t]*|:{1,4}[ \t]+)/;
// Ligne de deux-points seuls (séparation de strophes), fin de ligne comprise ; cherchée à une position donnée.
const LONE_COLONS = /:{1,4}[ \t]*[\r\n]+/y;

/**
 * Marque de ligne en tête d'un texte : les lignes de deux-points seuls du début, qui ne portent pas de
 * texte, puis la marque de la première ligne qui en porte. Une boucle, pas une répétition dans une
 * expression : le nombre de lignes n'a pas de limite.
 */
function prefixOf(body) {
  let end = 0;
  for (;;) {
    LONE_COLONS.lastIndex = end;
    if (!LONE_COLONS.test(body)) break;
    end = LONE_COLONS.lastIndex;
  }
  return body.slice(0, end) + (BLOCK_PREFIX.exec(body.slice(end))?.[0] ?? "");
}

/**
 * Texte d'un bloc où chaque partie non vide est précédée de son repère, dans l'ordre : le n-ième repère
 * rencontré désigne la n-ième partie rendue dans `marked`. Devant un titre, une citation, un vers ou une ligne de
 * tableau, le repère passe après la marque de ligne (et après les lignes de deux-points seuls qui la précèdent), qui doit rester en tête de ligne.
 */
export function markParts(parts) {
  let text = "";
  const marked = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    const body = String(part?.text ?? "").replaceAll(PART_MARK, "");
    if (body === "") continue;
    const separator = String(part?.separator ?? "").replaceAll(PART_MARK, "");
    const prefix = text === "" || /[\r\n]$/.test(text + separator) ? prefixOf(body) : "";
    text += separator + prefix + PART_MARK + body.slice(prefix.length);
    marked.push(part);
  }
  return { text, marked };
}
