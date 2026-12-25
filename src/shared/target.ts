// Choix du fournisseur et du modèle, commun à l'API, à la file et à l'évaluation.
import type { Profile, Provider } from "../types.ts";

/**
 * La demande prime sur le profil. Le modèle du profil ne vaut que pour le fournisseur du profil.
 * Lève l'erreur de `getProvider` si le fournisseur est inconnu.
 */
export function resolveTarget(
  profile: Profile,
  requested: { provider?: string; model?: string },
  providers: { getProvider: (id: string) => Provider; defaultProvider: string },
): { provider: string; model?: string } {
  const preferred = profile.settings.provider ?? providers.defaultProvider;
  const provider = requested.provider ?? preferred;
  providers.getProvider(provider);
  const model = requested.model ?? (provider === preferred ? profile.settings.model : undefined);
  return model === undefined ? { provider } : { provider, model };
}
