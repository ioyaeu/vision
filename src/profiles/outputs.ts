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
  if (!isObject(parsed)) return refuse("un objet JSON est attendu.", raw);
  for (const [key, value] of Object.entries(parsed)) {
    if (requested.includes(key)) continue;
    if (!declared.includes(key)) return refuse(`clé non prévue « ${key.slice(0, 40)} ».`, raw);
    if (value !== null && value !== "") return refuse(`« ${key} » n'était pas demandé.`, raw);
  }
  const outputs: Record<string, string> = {};
  for (const name of requested) {
    const value = parsed[name];
    if (typeof value !== "string" || value.trim() === "") return refuse(`« ${name} » doit être un texte non vide.`, raw);
    outputs[name] = value.trim();
  }
  return outputs;
}
