// Assemblage : les segments des pages successives d'un document réunis en blocs de texte.
// Module pur : aucune lecture de base ni de fichier, aucun champ propre à un profil. Les blocs sont
// recalculés à chaque demande à partir des pages (relecture d'abord) ; rien n'est enregistré.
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
  | "continuation_with_heading";

/** Motif d'incertitude et page en cause. */
export interface Uncertainty { reason: UncertaintyReason; pageIndex: number; jobId: number; name: string }

/** Partie d'un bloc venue d'une page ; `separator` : ce qui la sépare de la partie précédente. */
export interface BlockPart { pageIndex: number; jobId: number; name: string; separator: string; text: string }

export interface Block {
  /** Attribué par le service : page (à partir de 1) et rang du segment qui ouvre le bloc. */
  id: string;
  /** Valeurs non vides des champs clés du segment d'ouverture, réunies ; vide s'il n'a pas d'en-tête. */
  title: string;
  key: Record<string, string | null>;
  /** Somme de `separator + text` des parties. */
  text: string;
  parts: BlockPart[];
  uncertain: Uncertainty[];
}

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

const flag = (reason: UncertaintyReason, page: AssemblyPage): Uncertainty =>
  ({ reason, pageIndex: page.pageIndex, jobId: page.jobId, name: page.name });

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

/**
 * Blocs d'un document. `pages` : toutes ses pages, dans l'ordre. Un premier segment déclaré « suite »
 * prolonge le dernier bloc de la page précédente ; tout autre segment ouvre un bloc. Les ruptures de
 * continuité sont signalées sur les blocs concernés, jamais masquées ni réparées.
 */
export function assemble(rules: AssemblyRules, pages: AssemblyPage[]): Block[] {
  const joiner = rules.joiner ?? DEFAULT_JOINER;
  const blocks: Block[] = [];
  let current: Block | undefined;
  // Première page sans donnée depuis la dernière page lue.
  let gap: AssemblyPage | undefined;

  for (const page of pages) {
    if (page.state !== "done" || page.data === undefined) {
      gap ??= page;
      continue;
    }
    const segments = segmentsOf(page.data);
    segments.forEach((segment, index) => {
      const text = textOf(segment[rules.textField]);
      const key = Object.fromEntries(rules.keyFields.map((field) => [field, keyOf(segment[field])]));
      const heading = Object.values(key).filter((value) => value !== null);
      const continues = index === 0 && segment[rules.continuesField] === true;

      if (continues && heading.length === 0 && current) {
        if (gap) mark(current, flag("missing_page", gap));
        else if (CLEAN_END.test(current.text)) mark(current, flag("continuation_after_end", page));
        append(current, page, text, joiner);
        return;
      }

      const block: Block = { id: `p${page.pageIndex + 1}-s${index + 1}`, title: heading.join(" · "), key, text: "", parts: [], uncertain: [] };
      if (index === 0) {
        const headed = heading.length > 0;
        if (continues && headed) mark(block, flag("continuation_with_heading", page));
        else if (continues) mark(block, flag(gap ? "missing_page" : "continuation_without_start", gap ?? page));
        if (gap) {
          // La suite du bloc d'avant est peut-être sur la page manquante ; le début de celui-ci aussi,
          // sauf s'il porte son en-tête.
          if (current) mark(current, flag("missing_page", gap));
          if (!headed) mark(block, flag("missing_page", gap));
        } else if (current && BROKEN_END.test(current.text)) {
          mark(current, flag("no_continuation_after_break", page));
          if (!headed) mark(block, flag("no_continuation_after_break", page));
        }
      }
      append(block, page, text, joiner);
      blocks.push(block);
      current = block;
    });
    if (segments.length > 0) gap = undefined;
  }
  // Pages manquantes en fin de document : le dernier bloc s'y poursuit peut-être.
  if (gap && current) mark(current, flag("missing_page", gap));
  return blocks;
}
