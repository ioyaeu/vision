// Assemblage : les segments des pages successives d'un document réunis en blocs de texte.
// Module pur : aucune lecture de base ni de fichier, aucun champ propre à un profil. Les blocs sont
// recalculés à chaque demande à partir des pages (relecture d'abord) ; rien n'est enregistré.
import { createHash } from "node:crypto";
import { isObject } from "../shared/guards.ts";
import type { AssemblyRules, JobState } from "../types.ts";

export type { AssemblyRules } from "../types.ts";

export const DEFAULT_JOINER = " ";

/**
 * Page d'un document, dans l'ordre. `state` : état de son essai retenu ; `data` : dernière relecture,
 * sinon proposition de l'essai retenu ; absente : rien de lu. `jobId` désigne le travail (la page).
 */
export interface AssemblyPage {
  pageIndex: number;
  jobId: number;
  name: string;
  state: JobState;
  data?: unknown;
}

export type UncertaintyReason =
  /** Page absente, en erreur ou pas encore lue, là où le bloc pouvait se poursuivre. */
  | "missing_page"
  /** La page se dit « suite » alors que le texte précédent s'achevait sur une fin nette. */
  | "continuation_after_end"
  /** La page ne se dit pas « suite » alors que le texte précédent s'arrêtait au milieu d'une phrase. */
  | "no_continuation_after_break"
  /** La page se dit « suite » mais aucun bloc ne la précède. */
  | "continuation_without_start"
  /** Le segment se dit « suite » et porte pourtant un en-tête : il ouvre un nouveau bloc. */
  | "continuation_with_heading"
  /** Les deux pages se contredisent : l'une dit que le texte continue, l'autre que non (`previous` : la première). */
  | "continuation_mismatch"
  /** Le dernier segment dit que le texte continue, et aucune page ne le suit. */
  | "unfinished"
  /** Règle `openUntilClosed` : un en-tête ouvre le bloc suivant alors que celui-ci n'a reçu aucun champ de fin. */
  | "heading_before_end"
  /**
   * Règle `openUntilClosed` : un segment sans en-tête a été rattaché au bloc resté ouvert alors que rien
   * n'annonçait de suite (ni le segment précédent, ni lui-même) : il ne lui appartient peut-être pas.
   */
  | "attached_without_continuation"
  /**
   * Règle `startFields` : un texte titré a ouvert son bloc alors que l'ordre d'avant, qui a un en-tête, n'a
   * reçu aucun champ de fin. C'est peut-être un intertitre de cet ordre : les deux blocs sont signalés.
   */
  | "title_before_end"
  /** Deux parties du bloc donnent des valeurs différentes pour un même champ ; la première est gardée. */
  | "conflicting_key";

export interface PageRef { pageIndex: number; jobId: number; name: string }

/** Motif d'incertitude et page en cause ; `previous` : l'autre page, quand le motif en oppose deux. */
export interface Uncertainty extends PageRef { reason: UncertaintyReason; previous?: PageRef }

/** Partie d'un bloc venue d'une page ; `separator` : ce qui la sépare de la partie précédente. */
export interface BlockPart { pageIndex: number; jobId: number; name: string; separator: string; text: string }

export interface Block {
  /**
   * Attribué par le service : travail de la page qui ouvre le bloc et rang du segment dans cette page
   * (« j12-s2 »). Il ne dépend pas du rang de la page : supprimer une autre page ne le change pas.
   */
  id: string;
  /** Valeurs non vides des champs clés, réunies ; vide si aucune partie n'en porte. */
  title: string;
  /**
   * Pour chaque champ clé, la première valeur non vide parmi les parties, dans l'ordre (le numéro vient du
   * début, la date de la fin). Les champs de la règle `extraKeyFields` y sont gardés de la même façon,
   * sans entrer dans le titre.
   */
  key: Record<string, string | null>;
  /** Champs d'en-tête du segment qui ouvre le bloc : ce qui l'identifie, quoi que disent les pages suivantes. */
  heading: Record<string, string | null>;
  /** Somme de `separator + text` des parties. */
  text: string;
  parts: BlockPart[];
  uncertain: Uncertainty[];
  /** Textes supplémentaires assemblés en parallèle (règle `extraTextFields`), par champ ; absent sans la règle. */
  extraTexts?: Record<string, ExtraText>;
}

/**
 * Texte d'un champ supplémentaire, joint comme le texte principal. `complete` faux : une partie au
 * moins n'a pas ce champ (page lue avant qu'il existe) ; `missing` les nomme, et « […] » marque le
 * trou dans le texte.
 */
export interface ExtraText { text: string; complete: boolean; missing: PageRef[] }
/** Marque visible d'une partie manquante dans un texte supplémentaire. */
export const HOLE = "[…]";

// Coupure de mot : une lettre, puis un trait d'union (simple, typographique ou conditionnel) en fin de texte.
const HYPHEN_END = /\p{L}[-\u2010\u00AD]$/u;
const LOWERCASE_START = /^\p{Ll}/u;
// Fin nette : ponctuation finale, éventuellement suivie de guillemets ou de parenthèses fermants.
const CLEAN_END = /[.!?…]\s*[»"”’')\]]*$/u;
// Phrase inachevée : le texte s'arrête sur une lettre, un chiffre, une virgule ou un trait d'union.
const BROKEN_END = /[\p{L}\p{N},;\-\u2010\u00AD]$/u;

// Balisage « markdown » : ligne de titre (« # », « ## », « ### » puis une espace) ou de citation (« > »).
const MARKDOWN_BLOCK_START = /^(?:#{1,3}[ \t]|>)/;
const MARKDOWN_HEADING_START = /^#{1,3}[ \t]/;
// Ligne d'un tableau, vers d'un chant (un à quatre « : » puis une espace, ou seuls) : elle tient sur sa ligne, rien ne
// s'y recolle et rien ne la prolonge.
const MARKDOWN_TABLE_ROW = /^\s*(?:\||:{1,4}(?:[ \t\r\n]|$))/;
const lastLineOf = (text: string): string => text.slice(Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1);
// Mot coupé sous une emphase que la consigne fait fermer en fin de page : « **снаря-** ». L'astérisque
// échappé (« \* ») n'est pas une marque : il suit une barre oblique, pas le trait d'union.
const EMPHASIS_HYPHEN_END = /\p{L}[-\u2010\u00AD](\*{1,3})$/u;
const TRAILING_EMPHASIS = /\*{1,3}$/;

/** Ce que `joinTexts` rend ; `next` : le début de la page suivante quand il change (marque de reprise retirée). */
export interface Joined { previous: string; separator: string; next?: string }

/**
 * Mot coupé en fin de page et repris par une minuscule : le trait d'union est retiré, sans séparateur.
 * Avec le balisage, le mot coupé peut être sous une emphase fermée (« **снаря-** ») que la page suivante
 * rouvre par la même marque (« **жение** ») : les deux marques du milieu sont retirées avec le trait d'union.
 * null : rien à recoller.
 */
function glue(previous: string, next: string, markdown: boolean): Joined | null {
  if (HYPHEN_END.test(previous) && LOWERCASE_START.test(next)) return { previous: previous.slice(0, -1), separator: "" };
  const marks = markdown ? EMPHASIS_HYPHEN_END.exec(previous)?.[1] : undefined;
  if (marks === undefined || !next.startsWith(marks) || !LOWERCASE_START.test(next.slice(marks.length))) return null;
  return { previous: previous.slice(0, -1 - marks.length), separator: "", next: next.slice(marks.length) };
}

/**
 * Ce qui relie deux textes de pages successives. Un mot coupé par un trait d'union en fin de page et
 * repris par une minuscule est recollé : le trait d'union est retiré, sans séparateur. Avec le balisage
 * « markdown », un titre ou une citation en tête de page commence sur sa propre ligne, et rien ne se
 * colle à un titre qui finit la page : la marque ne vaut qu'en début de ligne. Une citation qui reprend
 * une citation (deux lignes « > » qui se suivent : une seule citation) recolle son mot coupé dans la même
 * ligne, sa marque de reprise retirée ; un mot coupé sous une emphase fermée est recollé de même.
 */
export function joinTexts(previous: string, next: string, joiner: string, markup?: AssemblyRules["markup"]): Joined {
  if (previous === "" || next === "") return { previous, separator: "" };
  if (markup !== "markdown") return glue(previous, next, false) ?? { previous, separator: joiner };
  const last = lastLineOf(previous);
  if (MARKDOWN_HEADING_START.test(last) || MARKDOWN_TABLE_ROW.test(last) || MARKDOWN_TABLE_ROW.test(next)) return { previous, separator: "\n" };
  if (MARKDOWN_BLOCK_START.test(next)) {
    const resumed = last.startsWith(">") && next.startsWith(">") ? glue(previous, next.slice(1).replace(/^[ \t]+/, ""), true) : null;
    // Le texte de reprise sans sa marque « > », même quand le mot lui-même n'a pas d'autre marque à perdre.
    return resumed ? { ...resumed, next: resumed.next ?? next.slice(1).replace(/^[ \t]+/, "") } : { previous, separator: "\n" };
  }
  return glue(previous, next, true) ?? { previous, separator: joiner };
}

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function keyOf(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  return textOf(value) || null;
}

/** Segments d'une page : les objets de la liste, ou l'objet seul quand le schéma n'est pas une liste. */
function segmentsOf(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isObject);
  return isObject(data) ? [data] : [];
}

const refOf = (page: AssemblyPage): PageRef => ({ pageIndex: page.pageIndex, jobId: page.jobId, name: page.name });
const flag = (reason: UncertaintyReason, page: AssemblyPage, previous?: AssemblyPage): Uncertainty =>
  ({ reason, ...refOf(page), ...(previous && { previous: refOf(previous) }) });

function mark(block: Block, uncertainty: Uncertainty): void {
  const known = block.uncertain.some((u) => u.reason === uncertainty.reason && u.pageIndex === uncertainty.pageIndex);
  if (!known) block.uncertain.push(uncertainty);
}

/** Séparateur d'un segment qui commence un nouveau paragraphe du même bloc. */
const PARAGRAPH = "\n";
/** Jointure d'un segment : `fresh`, il commence un paragraphe (rien n'est recollé) ; sinon celle de deux pages. */
const joinSegment = (previous: string, next: string, joiner: string, markup: AssemblyRules["markup"], fresh: boolean) =>
  (fresh ? { previous, separator: previous === "" || next === "" ? "" : PARAGRAPH } as Joined : joinTexts(previous, next, joiner, markup));
/** Le texte s'arrête au milieu d'une phrase ou d'un mot ; avec le balisage, une emphase fermée à la fin ne le cache pas. */
const isBroken = (text: string, markup: AssemblyRules["markup"]) =>
  !(markup === "markdown" && MARKDOWN_TABLE_ROW.test(lastLineOf(text))) && BROKEN_END.test(markup === "markdown" ? text.replace(TRAILING_EMPHASIS, "") : text);

/** Ajoute au bloc le texte d'un segment, avec sa page de provenance. */
function append(block: Block, page: AssemblyPage, text: string, joiner: string, markup?: AssemblyRules["markup"], fresh = false): void {
  const joined = joinSegment(block.text, text, joiner, markup, fresh);
  if (joined.previous !== block.text) {
    // Mot recollé : le trait d'union (et la marque d'emphase qui le fermait) quitte la dernière partie qui porte du texte.
    const last = block.parts.findLast((part) => part.text !== "")!;
    last.text = last.text.slice(0, last.text.length - (block.text.length - joined.previous.length));
  }
  const kept = joined.next ?? text;
  block.parts.push({ pageIndex: page.pageIndex, jobId: page.jobId, name: page.name, separator: joined.separator, text: kept });
  block.text = joined.previous + joined.separator + kept;
}

/** Champs d'en-tête : ceux du profil, sinon le premier champ clé. */
export const headingFieldsOf = (rules: AssemblyRules): string[] => rules.headingFields ?? rules.keyFields.slice(0, 1);

/** Ce que le dernier segment ajouté au bloc courant dit de sa suite. */
interface Tail {
  page: AssemblyPage;
  /** Indication « continue à la page suivante » ; undefined : absente (règle non déclarée, page lue avant elle). */
  next: boolean | undefined;
  /** Le segment porte un champ de fin (date, lieu) : le texte s'achève là. */
  closed: boolean;
}

/**
 * Blocs d'un document. `pages` : toutes ses pages, dans l'ordre. Un premier segment déclaré « suite »
 * et sans en-tête prolonge le dernier bloc de la page précédente, quels que soient ses autres champs ;
 * tout autre segment ouvre un bloc. La continuité entre deux pages se juge d'abord sur les deux
 * indications (« continue à la page suivante » du dernier segment, « suite » du premier) ; quand la
 * première manque, sur la ponctuation et les champs de fin. Les ruptures sont signalées sur les blocs
 * concernés, jamais masquées ni réparées.
 *
 * Règle `openUntilClosed` : seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos, c'est-à-dire
 * tant qu'aucun de ses segments ne porte un champ de fin sans annoncer lui-même une suite (une date imprimée
 * sous l'en-tête d'un ordre qui continue ne le clôt pas). Un segment sans en-tête s'y rattache alors, à
 * n'importe quel rang de la page et même s'il ne se dit pas « suite » (une lecture qui découpe un long texte
 * à ses intertitres) ; quand rien n'annonçait de suite (ni le segment précédent, ni lui), le rattachement est
 * signalé sur le bloc avec la page. Un en-tête qui arrive avant toute fin ouvre quand même son bloc, et le précédent est
 * signalé ; une page manquante entre les deux l'est aussi.
 */
export function assemble(rules: AssemblyRules, pages: AssemblyPage[]): Block[] {
  const joiner = rules.joiner ?? DEFAULT_JOINER;
  const headingFields = headingFieldsOf(rules);
  const closingFields = rules.closingFields ?? [];
  const extraFields = rules.extraTextFields ?? [];
  const markup = rules.markup;
  const untilClosed = rules.openUntilClosed === true && closingFields.length > 0;
  const startFields = rules.startFields ?? [];
  // Champs gardés avec le bloc : les champs clés, puis ceux qui n'entrent pas dans son titre.
  const keptFields = [...rules.keyFields, ...(rules.extraKeyFields ?? []).filter((field) => !rules.keyFields.includes(field))];
  const blocks: Block[] = [];
  let current: Block | undefined;
  let tail: Tail | undefined;
  // Le bloc courant a reçu un champ de fin (règle `openUntilClosed`).
  let closed = false;
  // Première page sans donnée depuis la dernière page lue.
  let gap: AssemblyPage | undefined;

  /** Joint au bloc, pour chaque champ supplémentaire, le texte du segment ; sans ce texte, le trou est marqué et la page notée. */
  const appendExtras = (block: Block, segment: Record<string, unknown>, page: AssemblyPage, fresh = false) => {
    for (const field of extraFields) {
      const extra = (block.extraTexts ??= {})[field] ??= { text: "", complete: true, missing: [] };
      const value = textOf(segment[field]);
      if (value === "") {
        extra.complete = false;
        if (!extra.missing.some((known) => known.jobId === page.jobId)) extra.missing.push(refOf(page));
        if (!extra.text.endsWith(HOLE)) extra.text += (extra.text === "" ? "" : joiner) + HOLE;
        continue;
      }
      const joined = joinSegment(extra.text.endsWith(HOLE) ? "" : extra.text, value, joiner, markup, fresh);
      extra.text = extra.text.endsWith(HOLE) ? `${extra.text}${joiner}${value}` : joined.previous + joined.separator + (joined.next ?? value);
    }
  };

  /** Reporte dans le bloc les champs clés d'un segment : la première valeur non vide de chaque champ est gardée. */
  const merge = (block: Block, values: Record<string, string | null>, page: AssemblyPage) => {
    for (const [field, value] of Object.entries(values)) {
      if (value === null) continue;
      if (block.key[field] === null || block.key[field] === undefined) block.key[field] = value;
      else if (block.key[field] !== value) mark(block, flag("conflicting_key", page));
    }
  };

  for (const page of pages) {
    if (page.state !== "done" || page.data === undefined) {
      gap ??= page;
      continue;
    }
    const segments = segmentsOf(page.data);
    segments.forEach((segment, index) => {
      const text = textOf(segment[rules.textField]);
      const values = Object.fromEntries(keptFields.map((field) => [field, keyOf(segment[field])]));
      const heading = Object.fromEntries(headingFields.map((field) => [field, keyOf(segment[field])]));
      const headed = Object.values(heading).some((value) => value !== null);
      const continues = index === 0 && segment[rules.continuesField] === true;
      const nextValue = rules.continuesNextField === undefined ? undefined : segment[rules.continuesNextField];
      const here: Tail = {
        page,
        next: typeof nextValue === "boolean" ? nextValue : undefined,
        closed: closingFields.some((field) => keyOf(segment[field]) !== null),
      };
      // Ce que la page précédente dit de sa suite ne vaut que pour le premier segment, et sans page manquante entre les deux.
      const before = index === 0 && !gap ? tail : undefined;
      // Règle `openUntilClosed` : un champ de fin clôt le bloc, sauf sur un segment qui annonce lui-même une
      // suite (date imprimée sous l'en-tête d'un ordre qui se poursuit).
      const ends = here.closed && here.next !== true;

      if (continues && !headed && current) {
        if (gap) mark(current, flag("missing_page", gap));
        else if (before?.next === false) mark(current, flag("continuation_mismatch", page, before.page));
        else if (before?.next === undefined && (before?.closed || CLEAN_END.test(current.text))) mark(current, flag("continuation_after_end", page));
        append(current, page, text, joiner, markup);
        appendExtras(current, segment, page);
        merge(current, values, page);
        tail = here;
        closed ||= ends;
        return;
      }

      // Un texte titré, qui ne se dit pas « suite », après un segment qui dit son texte terminé : un autre
      // texte commence (annexe sans numéro d'ordre). Après une page manquante, on ne sait pas ce qui précède.
      const announced = index === 0 ? before : tail;
      const starts = announced?.next === false && startFields.some((field) => keyOf(segment[field]) !== null);

      if (untilClosed && !continues && !headed && current && !closed && !starts) {
        // Bloc encore ouvert : le segment en fait partie, quoi qu'il dise. La page manquante reste signalée.
        if (index === 0 && gap) mark(current, flag("missing_page", gap));
        // Rien n'annonçait de suite : le rattachement est signalé, une fois par page (un texte étranger
        // n'entre pas dans le bloc sans alerte).
        if (tail?.next !== true) mark(current, flag("attached_without_continuation", page));
        // Il commence un paragraphe, sauf en tête de page après une phrase ou un mot coupés.
        const fresh = !(index === 0 && isBroken(current.text, markup));
        append(current, page, text, joiner, markup, fresh);
        appendExtras(current, segment, page, fresh);
        merge(current, values, page);
        tail = here;
        closed = ends;
        return;
      }
      // Un en-tête avant toute fin : le bloc précédent n'a ni date ni lieu. Avec une page manquante, c'est elle qui est signalée.
      if (untilClosed && headed && current && !closed && !(index === 0 && gap)) mark(current, flag("heading_before_end", page));

      const block: Block = {
        id: `j${page.jobId}-s${index + 1}`, title: "", key: Object.fromEntries(keptFields.map((field) => [field, null])),
        heading, text: "", parts: [], uncertain: [],
      };
      if (index === 0) {
        if (continues && headed) mark(block, flag("continuation_with_heading", page));
        else if (continues) mark(block, flag(gap ? "missing_page" : "continuation_without_start", gap ?? page));
        if (gap) {
          // La suite du bloc d'avant est peut-être sur la page manquante ; le début de celui-ci aussi,
          // sauf s'il porte son en-tête.
          if (current) mark(current, flag("missing_page", gap));
          if (!headed) mark(block, flag("missing_page", gap));
        } else if (current && before?.next === true) {
          // La page précédente annonçait une suite, celle-ci commence autre chose.
          mark(current, flag("continuation_mismatch", page, before.page));
          if (!headed) mark(block, flag("continuation_mismatch", page, before.page));
        } else if (current && before?.next === undefined && !before?.closed && isBroken(current.text, markup)) {
          mark(current, flag("no_continuation_after_break", page));
          if (!headed) mark(block, flag("no_continuation_after_break", page));
        }
      }
      // Un texte titré ouvre son bloc après un ordre resté sans fin : l'un est peut-être coupé, l'autre un intertitre.
      if (untilClosed && starts && !headed && current && !closed && Object.values(current.heading).some((value) => value !== null)) {
        mark(current, flag("title_before_end", page));
        mark(block, flag("title_before_end", page));
      }
      append(block, page, text, joiner, markup);
      appendExtras(block, segment, page);
      merge(block, values, page);
      blocks.push(block);
      current = block;
      tail = here;
      closed = ends;
    });
    if (segments.length > 0) gap = undefined;
  }
  // Fin du document : pages manquantes, le dernier bloc s'y poursuit peut-être ; sinon un dernier
  // segment qui annonce une suite que rien ne donne est inachevé.
  if (gap && current) mark(current, flag("missing_page", gap));
  else if (current && tail?.next === true) mark(current, flag("unfinished", tail.page));
  // Nom du bloc : ses champs clés ; sans en-tête (texte annexe), son champ de départ (le titre) vient d'abord.
  for (const block of blocks) {
    const headed = Object.values(block.heading).some((value) => value !== null);
    const start = headed ? null : startFields.map((field) => block.key[field] ?? null).find((value) => value !== null) ?? null;
    block.title = [start, ...rules.keyFields.map((field) => block.key[field] ?? null)].filter((value) => value !== null).join(" · ");
  }
  return blocks;
}

const TRAILING_HYPHEN = /[-\u2010\u00AD]$/u;
// Mot coupé sous une emphase fermée : le texte d'ouverture perd ce trait d'union et cette marque quand la page
// suivante le recolle. L'identité se calcule sans eux dans les deux cas.
const TRAILING_EMPHASIS_HYPHEN = /(?<=\p{L})[-\u2010\u00AD]\*{1,3}$/u;
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * Identité de chaque bloc, dans l'ordre : ce à quoi un résultat de transformation est rattaché. Elle
 * ne glisse pas quand un segment est ajouté ou retiré avant lui dans la page : c'est le travail de la
 * page d'ouverture, puis l'en-tête du segment (ses champs d'en-tête) ou, sans en-tête, son propre texte,
 * puis le rang parmi les segments de même identité de cette page. Un segment dont l'en-tête change, ou
 * un segment sans en-tête dont le texte change, est un autre bloc : il n'hérite de rien.
 */
export function blockKeys(blocks: Block[]): string[] {
  const seen = new Map<string, number>();
  return blocks.map((block) => {
    const opening = block.parts[0];
    // L'en-tête du segment d'ouverture, pas la clé du bloc : celle-ci se complète avec les pages suivantes.
    const headed = Object.values(block.heading).some((value) => value !== null);
    const mark = headed
      ? `k:${digest(JSON.stringify(Object.entries(block.heading).sort(([a], [b]) => (a < b ? -1 : 1))))}`
      : `t:${digest((opening?.text ?? "").replace(TRAILING_EMPHASIS_HYPHEN, "").replace(TRAILING_HYPHEN, ""))}`;
    const base = `j${opening?.jobId ?? 0}:${mark}`;
    const rank = (seen.get(base) ?? 0) + 1;
    seen.set(base, rank);
    return `${base}:${rank}`;
  });
}
