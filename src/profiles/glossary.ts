// Glossaire d'un profil (profiles/<id>/glossary.json) : équivalents imposés aux traductions pour le
// vocabulaire propre à un fonds. C'est une donnée du profil, tenue par l'utilisateur, pas du texte de
// document : elle est jointe à la consigne comme une instruction. Seuls les termes présents dans le
// texte à traduire sont joints.
import { isObject } from "../shared/guards.ts";
import type { GlossaryConflict, GlossaryEntry, GlossaryIssue, GlossaryLine, GlossaryMatch, GlossaryRow, LocalGlossaryEntry } from "../types.ts";

const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const MAX_TERM = 200;
const MAX_VARIANTS = 20;
const MAX_LANGUAGES = 20;
export const MAX_GLOSSARY_ENTRIES = 2000;
// Coût de la reconnaissance : un motif est compilé par graphie et joué sur chaque texte. Le nombre de
// graphies d'un glossaire (termes et variantes) et le nombre de mots d'une graphie sont donc bornés, à la
// validation du fichier comme des entrées locales, et encore au calcul du glossaire effectif.
export const MAX_GLOSSARY_SPELLINGS = 600;
const MAX_WORDS = 8;
const MAX_PATTERNS = 2000;
// Accolades : une valeur ne doit pas pouvoir imiter une balise de la consigne. Caractères de contrôle et
// séparateurs de ligne ou de paragraphe Unicode (U+2028, U+2029) : une ligne par terme.
const UNSAFE = /[{}\p{Cc}\p{Zl}\p{Zp}]/u;

const fold = (text: string) => text.normalize("NFC").toLowerCase();
/** Ce qui fait qu'un terme est « le même » : casse, forme Unicode et espaces de bord ignorés. */
export const termKey = (text: string) => fold(text).trim();
/** Graphies d'une entrée : son terme, puis ses variantes. */
const spellings = (entry: GlossaryEntry) => [entry.source, ...(entry.variants ?? [])];

const isTerm = (text: unknown): text is string => typeof text === "string" && text.trim() !== "" && text.length <= MAX_TERM && !UNSAFE.test(text);
/** Mots d'une graphie, tels que la reconnaissance les sépare (espaces et traits d'union). */
const wordsOf = (spelling: string) => fold(spelling).split(/[\s\-\u2010]+/u).filter(Boolean);
const TOO_MANY_WORDS = `${MAX_WORDS} mots au plus par graphie`;
/** Nombre de graphies d'un glossaire : termes et variantes. */
export const spellingCount = (entries: readonly GlossaryEntry[]) => entries.reduce((sum, entry) => sum + 1 + (entry.variants?.length ?? 0), 0);
export const TOO_MANY_SPELLINGS = `${MAX_GLOSSARY_SPELLINGS} graphies au plus par glossaire (termes et variantes)`;
const TERM_EXPECTED = `un terme non vide de ${MAX_TERM} caractères au plus, sans accolade ni saut de ligne, est attendu`;

/**
 * Refus d'une entrée prise seule, chacun avec son champ (« source », « variants/1 », « targets/fr », « note » ;
 * vide : l'entrée entière). Liste vide : elle est valide. Les mêmes règles valent pour le fichier d'un profil
 * et pour une entrée locale : ces valeurs sont jointes à une consigne.
 */
export function entryIssues(entry: unknown): GlossaryIssue[] {
  if (!isObject(entry)) return [{ field: "", message: "un objet est attendu" }];
  const unknown = Object.keys(entry).find((key) => !["source", "variants", "targets", "note"].includes(key));
  if (unknown !== undefined) return [{ field: "", message: `champ inconnu « ${unknown.slice(0, 40)} »` }];
  if (!isTerm(entry.source)) return [{ field: "source", message: TERM_EXPECTED }];
  if (wordsOf(entry.source).length > MAX_WORDS) return [{ field: "source", message: TOO_MANY_WORDS }];
  const issues: GlossaryIssue[] = [];
  if (entry.variants !== undefined) {
    if (!Array.isArray(entry.variants)) issues.push({ field: "variants", message: "une liste de graphies est attendue" });
    else if (entry.variants.length > MAX_VARIANTS) issues.push({ field: "variants", message: `${MAX_VARIANTS} variantes au plus` });
    else {
      const seen = new Set([termKey(entry.source)]);
      entry.variants.forEach((variant: unknown, index) => {
        if (!isTerm(variant)) issues.push({ field: `variants/${index}`, message: TERM_EXPECTED });
        else if (wordsOf(variant).length > MAX_WORDS) issues.push({ field: `variants/${index}`, message: TOO_MANY_WORDS });
        else if (seen.has(termKey(variant))) issues.push({ field: `variants/${index}`, message: "graphie en double dans cette entrée" });
        else seen.add(termKey(variant));
      });
    }
  }
  if (!isObject(entry.targets)) issues.push({ field: "targets", message: "un objet langue → terme est attendu (il peut être vide)" });
  else if (Object.keys(entry.targets).length > MAX_LANGUAGES) issues.push({ field: "targets", message: `${MAX_LANGUAGES} langues au plus` });
  else {
    for (const [language, target] of Object.entries(entry.targets)) {
      if (!LANGUAGE.test(language)) issues.push({ field: "targets", message: `« ${language.slice(0, 20)} » n'est pas un code de langue` });
      else if (!isTerm(target)) issues.push({ field: `targets/${language}`, message: "un terme non vide, sans accolade ni saut de ligne, est attendu (retirez la langue plutôt que de la laisser vide)" });
    }
  }
  if (entry.note !== undefined && (typeof entry.note !== "string" || entry.note.length > MAX_TERM || UNSAFE.test(entry.note))) {
    issues.push({ field: "note", message: `un texte de ${MAX_TERM} caractères au plus, sans accolade ni saut de ligne, est attendu` });
  }
  return issues;
}

/** Erreurs d'un glossaire lu de son fichier ; liste vide : il est valide. Une graphie n'appartient qu'à une entrée. */
export function glossaryErrors(value: unknown): string[] {
  if (!Array.isArray(value)) return ["une liste d'entrées est attendue"];
  if (value.length > MAX_GLOSSARY_ENTRIES) return [`${MAX_GLOSSARY_ENTRIES} entrées au plus`];
  const total = value.reduce((sum: number, entry) => sum + 1 + (isObject(entry) && Array.isArray(entry.variants) ? entry.variants.length : 0), 0);
  if (total > MAX_GLOSSARY_SPELLINGS) return [`${TOO_MANY_SPELLINGS} : ${total} trouvées`];
  const owners = new Map<string, string>();
  return value.flatMap((entry, index) => {
    const issues = entryIssues(entry);
    const errors = issues.map(({ field, message }) => `/${index}${field === "" ? "" : `/${field}`} : ${message}`);
    if (issues.some(({ field }) => field === "" || field === "source")) return errors;
    const { source, variants } = entry as GlossaryEntry;
    [source, ...(Array.isArray(variants) ? variants : [])].forEach((spelling, position) => {
      if (!isTerm(spelling)) return;
      const key = termKey(spelling);
      const owner = owners.get(key);
      // Un doublon dans l'entrée même est déjà dit plus haut.
      if (owner === undefined) owners.set(key, source);
      else if (owner !== source || position === 0) errors.push(`/${index}/${position === 0 ? "source" : `variants/${position - 1}`} : terme en double, déjà porté par l'entrée « ${owner} »`);
    });
    return errors;
  });
}

/**
 * Glossaire effectif d'un profil : son fichier, puis les entrées locales de l'utilisateur. Une entrée
 * locale de même terme remplace celle du fichier, à sa place, ou la désactive ; les autres s'ajoutent à la
 * suite. `rows` : tout ce que l'écran montre, entrées désactivées comprises ; `effective` : ce que les
 * traductions emploient. Si le fichier a changé et porte une graphie qu'une entrée locale porte aussi, la
 * locale l'emporte et le heurt est rendu (`conflicts`) : une graphie n'appartient jamais à deux entrées.
 * Le glossaire effectif s'arrête à `MAX_GLOSSARY_SPELLINGS` graphies : la validation refuse d'aller au-delà,
 * et ce qui y serait quand même (base modifiée à la main) n'atteint ni une consigne ni la reconnaissance.
 */
export function mergeGlossary(base: readonly GlossaryEntry[] | undefined, local: readonly LocalGlossaryEntry[]): { rows: GlossaryRow[]; effective: GlossaryEntry[]; conflicts: GlossaryConflict[] } {
  const byKey = new Map(local.map((item) => [termKey(item.source), item]));
  const rows: GlossaryRow[] = [];
  const inFile = new Set<string>();
  for (const entry of base ?? []) {
    const key = termKey(entry.source);
    inFile.add(key);
    const mine = byKey.get(key);
    if (mine?.entry) rows.push({ ...mine.entry, origin: mine.disabled ? "disabled" : "modified", overridden: true, profile: entry });
    else rows.push({ ...entry, origin: mine?.disabled ? "disabled" : "profile", overridden: false, profile: entry });
  }
  for (const item of local) {
    if (item.entry && !inFile.has(termKey(item.source))) rows.push({ ...item.entry, origin: item.disabled ? "disabled" : "local", overridden: true });
  }
  // Les entrées locales prennent leurs graphies d'abord ; celles du fichier cèdent les leurs.
  const owners = new Map<string, string>();
  const conflicts: GlossaryConflict[] = [];
  const kept = new Map<GlossaryRow, GlossaryEntry>();
  const active = rows.filter((row) => row.origin !== "disabled");
  for (const row of [...active.filter((candidate) => candidate.overridden), ...active.filter((candidate) => !candidate.overridden)]) {
    const { origin: _origin, overridden: _overridden, profile: _profile, ...entry } = row;
    const taken = owners.get(termKey(entry.source));
    if (taken !== undefined) {
      conflicts.push({ term: entry.source, kept: taken, dropped: entry.source });
      continue;
    }
    owners.set(termKey(entry.source), entry.source);
    const variants = (entry.variants ?? []).filter((variant) => {
      const owner = owners.get(termKey(variant));
      if (owner === undefined) owners.set(termKey(variant), entry.source);
      else conflicts.push({ term: variant, kept: owner, dropped: entry.source });
      return owner === undefined;
    });
    const { variants: _variants, ...rest } = entry;
    kept.set(row, { source: rest.source, ...(variants.length > 0 && { variants }), targets: rest.targets, ...(rest.note !== undefined && { note: rest.note }) });
  }
  let budget = MAX_GLOSSARY_SPELLINGS;
  const effective = rows.flatMap((row) => kept.get(row) ?? []).filter((entry) => (budget -= 1 + (entry.variants?.length ?? 0)) >= 0);
  return { rows, effective, conflicts };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ENDING = /[aeiouyаеёиоуыэюяйь]{1,2}$/iu;

/**
 * Motif d'un mot du terme : son radical (le mot sans sa terminaison vocalique, au plus deux lettres),
 * suivi d'une terminaison courte. « отряд » reconnaît « отрядов », « отрядами » ; « Старший » reconnaît
 * « Старшего ». Un mot nettement plus long qui commence de même (« отрядообразование ») n'est pas reconnu.
 */
function wordPattern(word: string): string {
  if (word.length <= 4) return `${escapeRegExp(word)}\\p{L}{0,2}`;
  const stem = word.replace(ENDING, "");
  return `${escapeRegExp(stem)}\\p{L}{0,${word.length - stem.length + 3}}`;
}

const patterns = new Map<string, RegExp | null>();
/** Motif d'une graphie ; les mots d'un terme composé doivent se suivre. null : rien à chercher. */
function patternOf(spelling: string): RegExp | null {
  let pattern = patterns.get(spelling);
  if (pattern === undefined) {
    const words = wordsOf(spelling);
    pattern = words.length === 0 ? null : new RegExp(`(?<!\\p{L})${words.map(wordPattern).join("[\\s\\-\\u2010]+")}(?!\\p{L})`, "gu");
    // Cache plafonné : le motif le moins récemment employé cède sa place.
    if (patterns.size >= MAX_PATTERNS) patterns.delete(patterns.keys().next().value!);
  } else patterns.delete(spelling);
  patterns.set(spelling, pattern);
  return pattern;
}

/** Nombre de motifs gardés (pour les essais). */
export const patternCacheSize = () => patterns.size;

interface Recognised { entry: GlossaryEntry; spelling: string; passage: string }

/** Longueur d'une graphie ou d'un passage, ses mots séparés d'une seule espace. */
const lengthOf = (text: string) => wordsOf(text).join(" ").length;

/**
 * Graphies reconnues dans le texte (déjà plié), entrées et graphies dans l'ordre du glossaire, avec le premier
 * passage qui vaut pour chacune. Quand plusieurs entrées reconnaissent exactement le même passage, seule vaut
 * celle dont une graphie en est la plus proche par la longueur : « роверинг » est le terme « роверинг », pas
 * « ровер » suivi d'une terminaison ; « суд » reste « суд », pas « судья ». À égale distance, toutes valent.
 * Un terme composé ne tait pas le terme simple qu'il contient : leurs passages diffèrent.
 * Les passages ne sont pas gardés : la recherche d'une graphie s'arrête au premier qui vaut pour elle.
 */
function recognise(glossary: readonly GlossaryEntry[], folded: string): Recognised[] {
  const all = glossary.flatMap((entry, index) => spellings(entry).map((spelling) => ({ index, entry, spelling, size: lengthOf(spelling), initial: wordsOf(spelling)[0]?.[0] })));
  // Un motif commence toujours par la première lettre de sa graphie : seules celles-là peuvent couvrir un passage.
  const rivals = Map.groupBy(all, (item) => item.initial);
  /** Entrées qui l'emportent pour un passage, par texte de passage : deux occurrences du même mot se décident pareil. */
  const winners = new Map<string, Set<number>>();
  const winnersOf = (passage: string): Set<number> => {
    let found = winners.get(passage);
    if (!found) {
      const size = lengthOf(passage);
      let nearest = Infinity;
      found = new Set();
      for (const rival of rivals.get(passage[0]) ?? []) {
        const distance = Math.abs(size - rival.size);
        if (distance > nearest) continue;
        const pattern = patternOf(rival.spelling)!;
        pattern.lastIndex = 0;
        const match = pattern.exec(passage);
        if (match === null || match.index !== 0 || match[0].length !== passage.length) continue;
        if (distance < nearest) found.clear();
        nearest = distance;
        found.add(rival.index);
      }
      winners.set(passage, found);
    }
    return found;
  };
  return all.flatMap(({ index, entry, spelling }) => {
    const pattern = patternOf(spelling);
    // Le motif est partagé (cache) : sa position est reposée avant chaque recherche.
    for (let from = 0; pattern !== null;) {
      pattern.lastIndex = from;
      const passage = pattern.exec(folded)?.[0];
      if (passage === undefined) break;
      from = pattern.lastIndex;
      if (winnersOf(passage).has(index)) return [{ entry, spelling, passage }];
    }
    return [];
  });
}

/**
 * Lignes utiles à la traduction de ce texte vers cette langue : pour chaque entrée qui a une cible, une
 * ligne par graphie présente dans le texte, qui cite cette graphie.
 */
export function applicableGlossary(glossary: readonly GlossaryEntry[] | undefined, language: string, text: string): GlossaryLine[] {
  const folded = fold(text);
  return recognise(glossary ?? [], folded).flatMap(({ entry, spelling }) => {
    const target = Object.hasOwn(entry.targets, language) ? entry.targets[language] : undefined;
    if (target === undefined) return [];
    return [{ source: spelling, target, ...(entry.note !== undefined && entry.note.trim() !== "" && { note: entry.note }) }];
  });
}

/** Graphies du glossaire présentes dans le texte mais sans équivalent fixé pour cette langue : le modèle les traduit librement. */
export function unsetGlossary(glossary: readonly GlossaryEntry[] | undefined, language: string, text: string): string[] {
  const folded = fold(text);
  return recognise(glossary ?? [], folded).flatMap(({ entry, spelling }) => (Object.hasOwn(entry.targets, language) ? [] : [spelling]));
}

/** Essai de reconnaissance : entrées reconnues dans le texte, quelle que soit la langue, avec la graphie trouvée et le passage du texte. */
export function matchGlossary(glossary: readonly GlossaryEntry[] | undefined, text: string): GlossaryMatch[] {
  const folded = fold(text);
  return recognise(glossary ?? [], folded).map(({ entry, spelling, passage }) => ({ source: entry.source, found: spelling, text: passage }));
}

/** Glossaire au format du fichier d'un profil (glossary.json) : une entrée par ligne. */
export function glossaryFile(glossary: readonly GlossaryEntry[]): string {
  return glossary.length === 0 ? "[]\n" : `[\n${glossary.map((entry) => `  ${JSON.stringify(entry)}`).join(",\n")}\n]\n`;
}

const INSTRUCTION = "GLOSSARY — imposed equivalents. Use the equivalent below whenever the source term appears in the text, in any inflected form, agreeing number and gender in the translation. Do not apply an equivalent to a homonym used in another sense.";

/** Section jointe à la consigne : une ligne par terme (source → cible, note éventuelle). Vide sans terme. */
export function renderGlossary(lines: readonly GlossaryLine[]): string {
  if (lines.length === 0) return "";
  return [INSTRUCTION, ...lines.map((line) => `- ${line.source} → ${line.target}${line.note ? ` (${line.note})` : ""}`)].join("\n");
}
