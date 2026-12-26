// Glossaire d'un profil (profiles/<id>/glossary.json) : équivalents imposés aux traductions pour le
// vocabulaire propre à un fonds. C'est une donnée du profil, tenue par l'utilisateur, pas du texte de
// document : elle est jointe à la consigne comme une instruction. Seuls les termes présents dans le
// texte à traduire sont joints.
import { isObject } from "../shared/guards.ts";
import type { GlossaryEntry, GlossaryLine } from "../types.ts";

const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const MAX_TERM = 200;
const MAX_ENTRIES = 2000;
// Accolades : une valeur ne doit pas pouvoir imiter une balise de la consigne. Caractères de contrôle : une ligne par terme.
const UNSAFE = /[{}\p{Cc}]/u;

const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** Erreurs d'un glossaire lu de son fichier ; liste vide : il est valide. */
export function glossaryErrors(value: unknown): string[] {
  if (!Array.isArray(value)) return ["une liste d'entrées est attendue"];
  if (value.length > MAX_ENTRIES) return [`${MAX_ENTRIES} entrées au plus`];
  const seen = new Set<string>();
  const term = (text: unknown) => typeof text === "string" && text.trim() !== "" && text.length <= MAX_TERM && !UNSAFE.test(text);
  return value.flatMap((entry, index) => {
    const at = `/${index}`;
    if (!isObject(entry)) return [`${at} : un objet est attendu`];
    const unknown = Object.keys(entry).find((key) => !["source", "targets", "note"].includes(key));
    if (unknown !== undefined) return [`${at} : champ inconnu « ${unknown} »`];
    if (!term(entry.source)) return [`${at}/source : un terme non vide de ${MAX_TERM} caractères au plus, sans accolade ni saut de ligne, est attendu`];
    const errors: string[] = [];
    const key = fold(entry.source as string).trim();
    if (seen.has(key)) errors.push(`${at}/source : terme en double`);
    seen.add(key);
    if (!isObject(entry.targets)) errors.push(`${at}/targets : un objet langue → terme est attendu (il peut être vide)`);
    else {
      for (const [language, target] of Object.entries(entry.targets)) {
        if (!LANGUAGE.test(language)) errors.push(`${at}/targets : « ${language.slice(0, 20)} » n'est pas un code de langue`);
        else if (!term(target)) errors.push(`${at}/targets/${language} : un terme non vide, sans accolade ni saut de ligne, est attendu (retirez la langue plutôt que de la laisser vide)`);
      }
    }
    if (entry.note !== undefined && (typeof entry.note !== "string" || entry.note.length > MAX_TERM || UNSAFE.test(entry.note))) {
      errors.push(`${at}/note : un texte de ${MAX_TERM} caractères au plus, sans accolade ni saut de ligne, est attendu`);
    }
    return errors;
  });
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

/** Le terme figure-t-il dans le texte ? Casse ignorée ; les mots d'un terme composé doivent se suivre. */
function occurs(source: string, text: string): boolean {
  const words = fold(source).split(/[\s\-\u2010]+/u).filter(Boolean);
  if (words.length === 0) return false;
  const pattern = new RegExp(`(?<!\\p{L})${words.map(wordPattern).join("[\\s\\-\\u2010]+")}(?!\\p{L})`, "u");
  return pattern.test(fold(text));
}

/** Entrées utiles à la traduction de ce texte vers cette langue : celles qui ont une cible et dont le terme y figure. */
export function applicableGlossary(glossary: readonly GlossaryEntry[] | undefined, language: string, text: string): GlossaryLine[] {
  return (glossary ?? []).flatMap((entry) => {
    const target = Object.hasOwn(entry.targets, language) ? entry.targets[language] : undefined;
    if (target === undefined || !occurs(entry.source, text)) return [];
    return [{ source: entry.source, target, ...(entry.note !== undefined && entry.note.trim() !== "" && { note: entry.note }) }];
  });
}

/** Termes du glossaire présents dans le texte mais sans équivalent fixé pour cette langue : le modèle les traduit librement. */
export function unsetGlossary(glossary: readonly GlossaryEntry[] | undefined, language: string, text: string): string[] {
  return (glossary ?? []).filter((entry) => !Object.hasOwn(entry.targets, language) && occurs(entry.source, text)).map((entry) => entry.source);
}

const INSTRUCTION = "GLOSSARY — imposed equivalents. Use the equivalent below whenever the source term appears in the text, in any inflected form, agreeing number and gender in the translation. Do not apply an equivalent to a homonym used in another sense.";

/** Section jointe à la consigne : une ligne par terme (source → cible, note éventuelle). Vide sans terme. */
export function renderGlossary(lines: readonly GlossaryLine[]): string {
  if (lines.length === 0) return "";
  return [INSTRUCTION, ...lines.map((line) => `- ${line.source} → ${line.target}${line.note ? ` (${line.note})` : ""}`)].join("\n");
}
