// Ce que la ligne de commande et le service attendent des autres modules (voir types.ts).
import type { FieldDiff } from "../store/diff.ts";
import type { PublishTask } from "../store/publications.ts";
import type { BlockStore, GlossaryStore, PresetStore, Profile, Provider, PublicationStore, PublishOutcome, Runner, SecretStore, Store, Submission } from "../types.ts";

/** La base locale offre en plus, si elle le peut, la différence après relecture. */
export type ServiceStore = Store & {
  diff?(jobId: number): FieldDiff[] | null;
  /** Réglages : chiffrés des clés d'API et montages nommés. */
  secrets?: SecretStore;
  presets?: PresetStore;
  /** Blocs assemblés et transformations ; sans eux, ces routes répondent 404. */
  blocks?: BlockStore;
  /** Glossaire effectif et glossaire local des profils ; sans lui, ces routes répondent 404. */
  glossary?: GlossaryStore;
  /** Destinations, articles connus et demandes de publication ; sans eux, le service ne publie pas. */
  publications?: PublicationStore;
  /** Reprend les effacements d'image consignés et restés en échec ; nettoie le cache des images préparées. */
  sweepFiles?(): { removed: number; failed: number };
  /** Document créé avec ce jeton de tentative ; null s'il n'y en a pas. */
  findSubmission?(token: string): Submission | null;
  /** Nombre d'images présentes que la base ne référence pas : comptées, jamais effacées. */
  unknownFiles?(): number;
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
      publish?: (task: PublishTask, signal: AbortSignal) => Promise<PublishOutcome[]>;
    },
  ): Runner;
  runEval(argv: string[]): Promise<number>;
}
