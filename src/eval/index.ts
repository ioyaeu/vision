// Branchement réel de la commande `eval` sur les profils et les fournisseurs.
import { PROFILES_DIR } from "../api/config.ts";
import { loadProfiles, renderPrompt, validateData } from "../profiles/index.ts";
import { DEFAULT_PROVIDER, getProvider } from "../providers/index.ts";
import { runEvalWith } from "./command.ts";

export function runEval(argv: string[]): Promise<number> {
  return runEvalWith(argv, {
    loadProfile: (id) => {
      const profile = loadProfiles(PROFILES_DIR).get(id);
      if (!profile) throw new Error(`profil inconnu : ${id}`);
      return profile;
    },
    getProvider,
    renderPrompt: (profile) => renderPrompt(profile),
    validateData,
    defaultProvider: DEFAULT_PROVIDER,
    env: process.env,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}
