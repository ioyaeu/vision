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

/**
 * Ce qui relie deux textes de pages successives. Un mot coupé par un trait d'union en fin de page et
 * repris par une minuscule est recollé : le trait d'union est retiré, sans séparateur.
 */
export function joinTexts(previous: string, next: string, joiner: string): { previous: string; separator: string } {
  if (previous === "" || next === "") return { previous, separator: "" };
  if (HYPHEN_END.test(previous) && LOWERCASE_START.test(next)) return { previous: previous.slice(0, -1), separator: "" };
  return { previous, separator: joiner };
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

/** Ajoute au bloc le texte d'un segment, avec sa page de provenance. */
function append(block: Block, page: AssemblyPage, text: string, joiner: string): void {
  const joined = joinTexts(block.text, text, joiner);
  if (joined.previous !== block.text) {
    // Mot recollé : le trait d'union quitte la dernière partie qui porte du texte.
    const last = block.parts.findLast((part) => part.text !== "")!;
    last.text = last.text.slice(0, -1);
  }
  block.parts.push({ pageIndex: page.pageIndex, jobId: page.jobId, name: page.name, separator: joined.separator, text });
  block.text = joined.previous + joined.separator + text;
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
 */
export function assemble(rules: AssemblyRules, pages: AssemblyPage[]): Block[] {
  const joiner = rules.joiner ?? DEFAULT_JOINER;
  const headingFields = headingFieldsOf(rules);
  const closingFields = rules.closingFields ?? [];
  const extraFields = rules.extraTextFields ?? [];
  // Champs gardés avec le bloc : les champs clés, puis ceux qui n'entrent pas dans son titre.
  const keptFields = [...rules.keyFields, ...(rules.extraKeyFields ?? []).filter((field) => !rules.keyFields.includes(field))];
  const blocks: Block[] = [];
  let current: Block | undefined;
  let tail: Tail | undefined;
  // Première page sans donnée depuis la dernière page lue.
  let gap: AssemblyPage | undefined;

  /** Joint au bloc, pour chaque champ supplémentaire, le texte du segment ; sans ce texte, le trou est marqué et la page notée. */
  const appendExtras = (block: Block, segment: Record<string, unknown>, page: AssemblyPage) => {
    for (const field of extraFields) {
      const extra = (block.extraTexts ??= {})[field] ??= { text: "", complete: true, missing: [] };
      const value = textOf(segment[field]);
      if (value === "") {
        extra.complete = false;
        if (!extra.missing.some((known) => known.jobId === page.jobId)) extra.missing.push(refOf(page));
        if (!extra.text.endsWith(HOLE)) extra.text += (extra.text === "" ? "" : joiner) + HOLE;
        continue;
      }
      const joined = joinTexts(extra.text.endsWith(HOLE) ? "" : extra.text, value, joiner);
      extra.text = extra.text.endsWith(HOLE) ? `${extra.text}${joiner}${value}` : joined.previous + joined.separator + value;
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

      if (continues && !headed && current) {
        if (gap) mark(current, flag("missing_page", gap));
        else if (before?.next === false) mark(current, flag("continuation_mismatch", page, before.page));
        else if (before?.next === undefined && (before?.closed || CLEAN_END.test(current.text))) mark(current, flag("continuation_after_end", page));
        append(current, page, text, joiner);
        appendExtras(current, segment, page);
        merge(current, values, page);
        tail = here;
        return;
      }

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
        } else if (current && before?.next === undefined && !before?.closed && BROKEN_END.test(current.text)) {
          mark(current, flag("no_continuation_after_break", page));
          if (!headed) mark(block, flag("no_continuation_after_break", page));
        }
      }
      append(block, page, text, joiner);
      appendExtras(block, segment, page);
      merge(block, values, page);
      blocks.push(block);
      current = block;
      tail = here;
    });
    if (segments.length > 0) gap = undefined;
  }
  // Fin du document : pages manquantes, le dernier bloc s'y poursuit peut-être ; sinon un dernier
  // segment qui annonce une suite que rien ne donne est inachevé.
  if (gap && current) mark(current, flag("missing_page", gap));
  else if (current && tail?.next === true) mark(current, flag("unfinished", tail.page));
  for (const block of blocks) block.title = rules.keyFields.map((field) => block.key[field] ?? null).filter((value) => value !== null).join(" · ");
  return blocks;
}

const TRAILING_HYPHEN = /[-\u2010\u00AD]$/u;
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
      : `t:${digest((opening?.text ?? "").replace(TRAILING_HYPHEN, ""))}`;
    const base = `j${opening?.jobId ?? 0}:${mark}`;
    const rank = (seen.get(base) ?? 0) + 1;
    seen.set(base, rank);
    return `${base}:${rank}`;
  });
}
