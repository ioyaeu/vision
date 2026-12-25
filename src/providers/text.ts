// Génération de texte sans image : ce qui est commun aux fournisseurs.
import { ProviderError } from "./common.ts";
import { findRepetition } from "./loop.ts";

// Une lettre rare (ѣ, ѳ) peut coûter deux jetons : le plafond laisse passer toute réécriture
// légitime et arrête un modèle qui s'emballe bien avant le délai du travail.
const TOKENS_PER_CHAR = 2;
const CEILING_MARGIN = 256;
/**
 * Jetons de raisonnement des modèles distants, comptés dans leur plafond de sortie : sans cette marge,
 * un modèle qui réfléchit n'aurait plus de place pour répondre.
 */
export const REASONING_MARGIN = 8192;

/** Plafond de jetons produits pour transformer `source`, proportionné à sa longueur. */
export function textCeiling(source: string): number {
  return Math.ceil(source.length * TOKENS_PER_CHAR) + CEILING_MARGIN;
}

/** Texte rendu par un modèle : sans blancs de bord, jamais vide, jamais une boucle de répétition. */
export function finishText(raw: string, label: string): string {
  const text = raw.trim();
  if (!text) throw new ProviderError("invalid_output", `${label} n'a rendu aucun texte.`, { raw: "" });
  if (findRepetition(text)) {
    throw new ProviderError("degenerate", `${label} : sortie en boucle de répétition.`, { raw: text });
  }
  return text;
}
