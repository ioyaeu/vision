// Ce que la ligne de commande et le service attendent des autres modules (voir types.ts).
import type { FieldDiff } from "../store/diff.ts";
import type { BlockStore, PresetStore, Profile, Provider, Runner, SecretStore, Store } from "../types.ts";

/** La base locale offre en plus, si elle le peut, la différence après relecture. */
export type ServiceStore = Store & {
  diff?(jobId: number): FieldDiff[] | null;
  /** Réglages : chiffrés des clés d'API et montages nommés. */
  secrets?: SecretStore;
  presets?: PresetStore;
  /** Blocs assemblés et transformations ; sans eux, ces routes répondent 404. */
  blocks?: BlockStore;
  /** Ramasse les fichiers d'image que plus aucune page ne référence. */
  sweepFiles?(): { removed: number; failed: number };
};

export interface Modules {
  loadProfiles(dir: string): Map<string, Profile>;
  getProvider(id: string): Provider;
  listProviders(): Provider[];
  DEFAULT_PROVIDER: string;
  openStore(dataDir: string, deps: { profiles: Map<string, Profile> }): ServiceStore;
  createRunner(
    store: any,
    deps: {
      profiles: Map<string, Profile>; getProvider: (id: string) => Provider; ollamaUrl?: string;
      resolveKey?: (providerId: string) => string | undefined;
    },
  ): Runner;
  runEval(argv: string[]): Promise<number>;
}
