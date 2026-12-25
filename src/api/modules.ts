// Ce que la ligne de commande et le service attendent des autres modules (voir types.ts).
import type { FieldDiff } from "../store/diff.ts";
import type { Profile, Provider, Runner, Store } from "../types.ts";

/** La base locale offre en plus, si elle le peut, la différence après relecture. */
export type ServiceStore = Store & {
  diff?(jobId: number): FieldDiff[] | null;
};

export interface Modules {
  loadProfiles(dir: string): Map<string, Profile>;
  getProvider(id: string): Provider;
  listProviders(): Provider[];
  DEFAULT_PROVIDER: string;
  openStore(dataDir: string, deps: { profiles: Map<string, Profile> }): ServiceStore;
  createRunner(
    store: any,
    deps: { profiles: Map<string, Profile>; getProvider: (id: string) => Provider; ollamaUrl?: string },
  ): Runner;
  runEval(argv: string[]): Promise<number>;
}
