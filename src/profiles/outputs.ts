// Sorties nommées d'une transformation : ce qu'elle demande au modèle pour un bloc, la forme de la réponse
// attendue et sa validation. Module pur. Une transformation sans `outputs` rend un texte seul, comme avant.
import { ProviderError, parseModelJson } from "../providers/common.ts";
import { isObject } from "../shared/guards.ts";
import type { ProfileTransform } from "../types.ts";

type Declared = Pick<ProfileTransform, "source" | "outputs">;
/** Ce que le rendu et la file lisent d'un bloc. */
interface BlockSource { text: string; key: Record<string, string | null> }

/** Sortie principale : celle qui transforme le texte assemblé, sinon la première déclarée ; absente sans sorties nommées. */
export function mainOutput(transform: Declared | undefined): string | undefined {
  const entries = Object.entries(transform?.outputs ?? {});
  return (entries.find(([, output]) => output.source === undefined) ?? entries[0])?.[0];
}

/**
 * Sources à transmettre pour ce bloc, par sortie, dans l'ordre déclaré : seulement celles qui ont une
 * valeur. Une sortie dont la source est vide n'est pas demandée (un ordre sans titre propre n'a pas de
 * titre à traduire). Sans sorties nommées : une seule entrée, sous le nom « text ».
 */
export function requestedSources(transform: Declared | undefined, block: BlockSource): Record<string, string> {
  const field = (name: string | undefined) => (name === undefined ? block.text : block.key[name] ?? "");
  const entries: [string, string][] = transform?.outputs
    ? Object.entries(transform.outputs).map(([name, output]) => [name, field(output.source)])
    : [["text", field(transform?.source)]];
  return Object.fromEntries(entries.filter(([, value]) => value.trim() !== ""));
}

/**
 * Ce dont l'empreinte d'un résultat est tirée. Quand seule la sortie qui porte sur le texte assemblé est
 * demandée, c'est ce texte tel quel : l'empreinte est celle d'un résultat d'avant les sorties nommées, qui
 * reste donc à jour. Sinon chaque source y entre sous son nom : changer le titre périme la traduction.
 */
export function sourceCanon(transform: Declared | undefined, sources: Record<string, string>): string {
  const entries = Object.entries(sources);
  if (!transform?.outputs) return entries[0]?.[1] ?? "";
  if (entries.length === 1 && transform.outputs[entries[0]![0]]?.source === undefined) return entries[0]![1];
  return entries.map(([name, value]) => `\u0000${name}\n${value}`).join("\n");
}

/** Forme de la réponse attendue, jointe à la consigne à la place de `{{output}}`. */
export function outputContract(requested: readonly string[]): string {
  const keys = requested.map((name) => JSON.stringify(name)).join(", ");
  return `OUTPUT: answer with ONE JSON object and nothing else — no code fence, no comment before or after. It has exactly ${requested.length === 1 ? "this key" : "these keys"}, each holding a non-empty string: ${keys}. Inside a string, write a line break as \\n and a double quote as \\".`;
}

const refuse = (message: string, raw: string): never => {
  throw new ProviderError("invalid_output", `Réponse non conforme : ${message}`, { raw });
};

/**
 * Lit la réponse du modèle : un objet JSON dont les clés sont exactement les sorties demandées, chacune un
 * texte non vide. Une sortie déclarée mais non demandée est tolérée vide ; toute autre clé est refusée.
 * Un refus porte la réponse brute (`raw`), jamais reprise dans le message.
 */
export function parseOutputs(raw: string, requested: readonly string[], declared: readonly string[]): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = parseModelJson(raw);
  } catch {
    return refuse("ce n'est pas un JSON valide.", raw);
  }
  const checked = checkOutputs(parsed, requested, declared);
  return "refusal" in checked ? refuse(checked.refusal.message, raw) : checked.outputs;
}

/** Ce qui est refusé dans des sorties : le motif, et la sortie en cause quand il y en a une. */
export interface OutputRefusal { reason: "shape" | "unexpected" | "empty" | "multiline" | "too_long"; field?: string; message: string }
type Checked = { outputs: Record<string, string> } | { refusal: OutputRefusal };

/**
 * Règles communes à une réponse du modèle et à une correction saisie : un objet dont les clés sont
 * exactement les sorties demandées, chacune un texte non vide (rendu sans ses espaces de bord).
 */
export function checkOutputs(value: unknown, requested: readonly string[], declared: readonly string[]): Checked {
  if (!isObject(value)) return { refusal: { reason: "shape", message: "un objet JSON est attendu." } };
  for (const [key, entry] of Object.entries(value)) {
    if (requested.includes(key)) continue;
    if (!declared.includes(key)) return { refusal: { reason: "unexpected", field: key.slice(0, 40), message: `clé non prévue « ${key.slice(0, 40)} ».` } };
    if (entry !== null && entry !== "") return { refusal: { reason: "unexpected", field: key, message: `« ${key} » n'était pas demandé.` } };
  }
  const outputs: Record<string, string> = {};
  for (const name of requested) {
    const entry = value[name];
    if (typeof entry !== "string" || entry.trim() === "") return { refusal: { reason: "empty", field: name, message: `« ${name} » doit être un texte non vide.` } };
    outputs[name] = entry.trim();
  }
  return { outputs };
}

/** Saut de ligne, sous toutes ses formes : ce qu'une ligne ne porte pas. */
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;

/**
 * Correction saisie à la main : les règles d'une réponse du modèle (`checkOutputs`), et une sortie tirée
 * d'un champ du bloc (un titre, une signature) tient sur une ligne de `lineLimit` caractères au plus — ce
 * que l'article en ferait de toute façon. Sans sorties nommées, la correction est un texte, sous « text ».
 */
export function checkCorrection(value: unknown, requested: readonly string[], transform: Declared | undefined, lineLimit: number): Checked {
  const checked = checkOutputs(value, requested, transform?.outputs ? Object.keys(transform.outputs) : ["text"]);
  if ("refusal" in checked) return checked;
  const main = mainOutput(transform);
  for (const [name, text] of Object.entries(checked.outputs)) {
    if (name === main || transform?.outputs?.[name]?.source === undefined) continue;
    if (LINE_BREAK.test(text)) return { refusal: { reason: "multiline", field: name, message: `« ${name} » doit tenir sur une ligne.` } };
    if (text.length > lineLimit) return { refusal: { reason: "too_long", field: name, message: `« ${name} » dépasse ${lineLimit} caractères.` } };
  }
  return checked;
}
