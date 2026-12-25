// Ligne de commande `eval`, avec ses dépendances injectées.
import { resolveTarget } from "../shared/target.ts";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import { environmentKey, missingKeyMessage } from "../providers/cloud.ts";
import { keyVariableOf } from "../providers/models.ts";
import type { Profile, Provider } from "../types.ts";
import { evaluate } from "./run.ts";
import type { Report, RunDeps } from "./run.ts";

export interface EvalDeps extends Omit<RunDeps, "progress"> {
  loadProfile(id: string): Profile;
  getProvider(id: string): Provider;
  defaultProvider: string;
  env: Record<string, string | undefined>;
  stdout(text: string): void;
  stderr(text: string): void;
}

const USAGE = "usage : eval <fichier.jsonl...> [--profile ofpra-person] [--provider ollama] [--model X]"
  + " [--sample N] [--seed S] [--timeout sec] [--out rapport.json]";
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000; // les modèles locaux prennent plusieurs minutes par page

class UsageError extends Error {}

function integer(name: string, value: string, minimum: number): number {
  const number = Number(value);
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) {
    throw new UsageError(`${name} : entier attendu`);
  }
  return number;
}

function prepare(argv: string[], deps: EvalDeps) {
  const { values, positionals: files } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: "string" },
      provider: { type: "string" },
      model: { type: "string" },
      sample: { type: "string" },
      seed: { type: "string" },
      timeout: { type: "string" },
      out: { type: "string" },
    },
  });
  if (files.length === 0) throw new UsageError("aucun fichier JSONL");
  for (const file of files) {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new UsageError(`fichier introuvable : ${file}`);
  }
  const out = values.out;
  // Même fichier sous un autre nom (casse, lien) : on compare l'inode, pas le chemin.
  const existing = out === undefined ? undefined : statSync(out, { throwIfNoEntry: false });
  const isInput = (file: string) => {
    const input = statSync(file);
    return input.dev === existing!.dev && input.ino === existing!.ino;
  };
  if (existing && files.some(isInput)) throw new UsageError("--out désigne un fichier d'entrée");
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);
  if (timeout !== undefined && !(timeout > 0 && Number.isFinite(timeout))) {
    throw new UsageError("--timeout : nombre de secondes attendu");
  }

  const profile = deps.loadProfile(values.profile ?? "ofpra-person");
  const target = resolveTarget(profile, values, deps);
  const provider = deps.getProvider(target.provider);
  // Seules les variables dédiées à vision sont lues : ni clé ni adresse génériques du poste.
  const keyVariable = provider.local ? undefined : keyVariableOf(provider.id);
  const apiKey = keyVariable === undefined ? undefined : environmentKey(keyVariable, deps.env);
  return {
    out,
    ...(keyVariable !== undefined && apiKey === undefined && { missingKey: missingKeyMessage(keyVariable) }),
    options: {
      files,
      profile,
      provider,
      model: target.model,
      baseUrl: provider.local ? deps.env.VISION_OLLAMA_URL?.trim() || undefined : undefined,
      ...(apiKey !== undefined && { apiKey }),
      timeoutMs: timeout === undefined ? profile.settings.timeoutMs ?? DEFAULT_TIMEOUT_MS : timeout * 1000,
      sample: values.sample === undefined ? undefined : integer("--sample", values.sample, 1),
      seed: values.seed === undefined ? 1 : integer("--seed", values.seed, Number.MIN_SAFE_INTEGER),
    },
  };
}

export async function runEvalWith(argv: string[], deps: EvalDeps): Promise<number> {
  let prepared: ReturnType<typeof prepare>;
  try {
    prepared = prepare(argv, deps);
  } catch (error) {
    deps.stderr(`eval : ${(error as Error).message}\n${USAGE}\n`);
    return 2;
  }
  const { options, out } = prepared;
  if (prepared.missingKey !== undefined) deps.stderr(`eval : ${prepared.missingKey}\n`);
  else if (!options.provider.local) {
    deps.stderr(`attention : les images sont envoyées au service distant « ${options.provider.id} »\n`);
  }

  let report: Report;
  try {
    report = await evaluate(options, {
      renderPrompt: deps.renderPrompt,
      validateData: deps.validateData,
      progress: (message) => deps.stderr(`${message}\n`),
    });
  } catch (error) {
    // Pas de message : il pourrait citer le contenu d'une page.
    const { code, name } = error as NodeJS.ErrnoException;
    deps.stderr(`eval : évaluation interrompue (${code ?? name})\n`);
    return 1;
  }

  const json = `${JSON.stringify(report, null, 2)}\n`;
  let status = report.aborted || report.pages.succeeded === 0 ? 1 : 0;
  if (out === undefined) {
    deps.stdout(json);
  } else {
    try {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, json);
      deps.stderr(`rapport écrit : ${out}\n`);
    } catch {
      deps.stderr("eval : écriture de --out impossible, rapport sur la sortie standard\n");
      deps.stdout(json);
      status = 1;
    }
  }
  return status;
}
