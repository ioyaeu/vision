// Ligne de commande : serve, submit, status, eval.
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig, PROFILES_DIR } from "./api/config.ts";
import type { Config } from "./api/config.ts";
import { readImages } from "./api/folder.ts";
import { assertLoopbackHost } from "./api/loopback.ts";
import type { Modules } from "./api/modules.ts";
import { startService } from "./api/service.ts";
import { AUTHOR, resolveTarget } from "./api/submission.ts";
import { dataDirWarning } from "./store/data-dir.ts";
import type { JobState } from "./types.ts";

const USAGE = `Usage : node src/cli.ts <commande>

  serve                          lance l'API locale et traite la file
  submit <dossier> --profile <id> [--provider <id>] [--model <nom>]
                                 met en file les images du dossier
  status                         affiche l'état de la file
  eval <fichier.jsonl> [options] mesure un fournisseur sur des pages relues`;

export interface CliIO {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  loadModules: () => Promise<Modules>;
}

// Import différé : un refus de configuration ou l'aide n'ouvrent rien.
async function loadModules(): Promise<Modules> {
  const [profiles, providers, store] = await Promise.all([
    import("./profiles/index.ts"), import("./providers/index.ts"), import("./store/index.ts"),
  ]);
  return {
    loadProfiles: profiles.loadProfiles,
    getProvider: providers.getProvider,
    listProviders: providers.listProviders,
    DEFAULT_PROVIDER: providers.DEFAULT_PROVIDER,
    openStore: store.openStore,
    createRunner: store.createRunner,
    runEval: async (argv) => (await import("./eval/index.ts")).runEval(argv),
  };
}

function waitForStopSignal(): Promise<void> {
  return new Promise((resolve) => {
    let first = 0;
    const onSignal = () => {
      // npm relaie parfois le même Ctrl-C deux fois : seul un second signal plus tardif force l'arrêt.
      if (first && Date.now() - first > 1000) process.exit(130);
      first ||= Date.now();
      resolve();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
}

async function serve(config: Config, io: CliIO): Promise<number> {
  assertLoopbackHost(config.host);
  const service = await startService(config, await io.loadModules());
  io.out(`vision écoute sur ${service.url} (données : ${config.dataDir}). Ctrl-C pour arrêter.`);
  await waitForStopSignal();
  io.out("Arrêt en cours...");
  await service.stop();
  return 0;
}

async function submit(args: string[], io: CliIO): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { profile: { type: "string" }, provider: { type: "string" }, model: { type: "string" } },
  });
  if (positionals.length !== 1) throw new Error("Indiquez un dossier d'images.");
  if (!values.profile) throw new Error("L'option --profile est requise.");
  const config = loadConfig(io.env);
  const modules = await io.loadModules();
  const profiles = modules.loadProfiles(PROFILES_DIR);
  const profile = profiles.get(values.profile);
  if (!profile) {
    throw new Error(`Profil inconnu : ${values.profile} (profils disponibles : ${[...profiles.keys()].join(", ")})`);
  }
  const target = resolveTarget(profile, values, { getProvider: modules.getProvider, defaultProvider: modules.DEFAULT_PROVIDER });
  const exposed = dataDirWarning(config.dataDir);
  if (exposed) io.err(exposed);
  const pages = readImages(positionals[0], config.maxImageBytes, io.err);
  if (pages.length === 0) throw new Error(`Aucune image (PNG, JPEG ou WebP) dans ${positionals[0]}.`);

  // Écrit seulement dans la base : c'est le service (serve) qui traite, jamais deux à la fois.
  const store = modules.openStore(config.dataDir, { profiles });
  try {
    const { documentId, jobIds } = store.submit({
      profileId: profile.id, profileVersion: profile.version, ...target, author: AUTHOR, pages,
      name: basename(resolve(positionals[0])), // le document porte le nom de son dossier
    });
    const s = jobIds.length > 1 ? "s" : "";
    io.out(`Document ${documentId} : ${jobIds.length} page${s} en file (${jobIds.length > 1 ? `travaux ${jobIds[0]} à ${jobIds.at(-1)}` : `travail ${jobIds[0]}`}).`);
    io.out("Le traitement est fait par « serve » (à lancer s'il ne tourne pas).");
  } finally {
    store.close();
  }
  return 0;
}

const STATES: [JobState, string][] = [
  ["pending", "en attente"], ["running", "en cours"], ["done", "terminé"],
  ["error", "en erreur"], ["cancelled", "annulé"],
];

// Noms de fichiers et messages de fournisseurs peuvent porter des séquences de contrôle du terminal.
const printable = (text: string) => text.replace(/\p{Cc}+/gu, " ");

async function status(io: CliIO): Promise<number> {
  const config = loadConfig(io.env);
  const modules = await io.loadModules();
  const store = modules.openStore(config.dataDir, { profiles: modules.loadProfiles(PROFILES_DIR) });
  try {
    const jobs = store.listJobs();
    if (store.queueStatus().paused) io.out("La file est en pause (reprise : POST /queue/resume ou l'interface).");
    if (jobs.length === 0) {
      io.out("La file est vide.");
      return 0;
    }
    for (const [state, label] of STATES) io.out(`${label} : ${jobs.filter((job) => job.state === state).length}`);
    for (const job of jobs.filter((j) => j.state !== "done" && j.state !== "cancelled")) {
      const label = STATES.find(([state]) => state === job.state)![1];
      const error = job.state === "error" ? job.errors.at(-1) : undefined;
      io.out(printable(`#${job.id}  document ${job.documentId}, page ${job.pageIndex + 1}  ${job.pageName}  ${label}` +
        (error ? `  [${error.code}] ${error.message}` : "")));
    }
  } finally {
    store.close();
  }
  return 0;
}

/** Commandes qui écrivent : tout ce qu'elles créent (base, images, cache, copies) n'est lisible que du propriétaire. */
function restrictNewFiles(): void {
  if (process.platform !== "win32") process.umask(0o077);
}

export async function main(argv: string[], io: CliIO): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "serve":
        parseArgs({ args, options: {} });
        restrictNewFiles();
        return await serve(loadConfig(io.env), io);
      case "submit":
        restrictNewFiles();
        return await submit(args, io);
      case "status":
        parseArgs({ args, options: {} });
        return await status(io);
      case "eval":
        return await (await io.loadModules()).runEval(args);
      case "help":
      case "--help":
      case "-h":
        io.out(USAGE);
        return 0;
      default:
        if (command !== undefined) io.err(`Commande inconnue : ${command}`);
        io.err(USAGE);
        return 1;
    }
  } catch (error) {
    // Message seul : ni pile ni objet, qui pourraient contenir des données des documents.
    io.err(`Erreur : ${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) {
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // les variables déjà définies priment
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    loadModules,
  });
}
