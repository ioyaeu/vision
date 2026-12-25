// Évaluation d'un fournisseur sur un jeu relu. Le rapport ne contient ni valeur, ni nom,
// ni chemin, ni message d'erreur : codes, comptes, taux et durées seulement.
import type { Profile, Provider, ProviderErrorCode, Validation } from "../types.ts";
import { comparePage, emptyCounts, nameKey, personShape, personsOf } from "./compare.ts";
import { PROVIDER_ERROR_CODES } from "../shared/errors.ts";
import type { FieldCounts, PersonCounts } from "./compare.ts";
import { parseLine, readLines } from "./jsonl.ts";
import type { RejectCode } from "./jsonl.ts";
import { selectPages } from "./sample.ts";

export interface RunOptions {
  files: string[];
  profile: Profile;
  provider: Provider;
  model?: string;
  baseUrl?: string;
  /** Clé d'un fournisseur distant, lue par la commande dans sa variable VISION_… */
  apiKey?: string;
  timeoutMs: number;
  sample?: number;
  seed: number;
}
export interface RunDeps {
  renderPrompt(profile: Profile): string;
  validateData(profile: Profile, data: unknown): Validation;
  progress(message: string): void;
}
export interface PageOutcome { file: number; line: number; status: "ok" | ProviderErrorCode; durationMs: number }
export interface Report {
  profile: { id: string; version: string };
  provider: string;
  model: string;
  seed: number;
  aborted?: ProviderErrorCode;
  input: {
    files: number;
    lines: number;
    usable: number;
    rejected: number;
    rejectedLines: { file: number; line: number; code: RejectCode }[];
  };
  sample: { requested: number | null; selected: number; groups: number };
  pages: {
    evaluated: number;
    succeeded: number;
    failed: number;
    failureRate: number | null;
    failures: Partial<Record<ProviderErrorCode, number>>;
  };
  // notEvaluated : personnes de référence des pages en échec, absentes des autres comptes.
  persons: PersonCounts & { notEvaluated: number };
  // rate : accord sur les personnes appariées ; filledRate : sans les champs vides des deux côtés.
  fields: Record<string, FieldCounts & { rate: number | null; filledRate: number | null }>;
  // total : toutes les pages ; les autres : pages réussies seulement, un échec immédiat les fausserait.
  durationMs: { total: number; mean: number | null; median: number | null; min: number | null; max: number | null };
  perPage: PageOutcome[];
}

const ERROR_CODES = new Set<string>(PROVIDER_ERROR_CODES);
// Inutile de poursuivre : toutes les pages suivantes échoueraient de la même façon.
const BLOCKING = new Set<ProviderErrorCode>(["unreachable", "model_missing", "missing_key", "auth", "aborted"]);

// Seul un code connu sort d'une erreur, jamais son message.
function errorCode(error: unknown): ProviderErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && ERROR_CODES.has(code) ? (code as ProviderErrorCode) : "provider";
}

const ratio = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 10_000) / 10_000);

function durations(pages: PageOutcome[]): Report["durationMs"] {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const total = sum(pages.map((page) => page.durationMs));
  const sorted = pages.filter((page) => page.status === "ok").map((page) => page.durationMs).sort((a, b) => a - b);
  if (sorted.length === 0) return { total, mean: null, median: null, min: null, max: null };
  const middle = (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.ceil((sorted.length - 1) / 2)]!) / 2;
  return {
    total,
    mean: Math.round(sum(sorted) / sorted.length),
    median: Math.round(middle),
    min: sorted[0]!,
    max: sorted.at(-1)!,
  };
}

export async function evaluate(options: RunOptions, deps: RunDeps): Promise<Report> {
  const { files, profile, provider } = options;
  const shape = personShape(profile.schema);
  if (shape.nameFields.length === 0) {
    deps.progress("attention : aucun champ de nom reconnu dans le profil, appariement dans l'ordre et pages non groupées");
  }

  // Première passe : on ne retient que la position et les noms, pas les images.
  const candidates: { file: number; line: number; keys: string[] }[] = [];
  const rejectedLines: Report["input"]["rejectedLines"] = [];
  let lines = 0;
  for (const [index, path] of files.entries()) {
    for await (const { line, text } of readLines(path)) {
      if (text.trim() === "") continue;
      lines++;
      const parsed = parseLine(text);
      if (!parsed.ok) {
        rejectedLines.push({ file: index + 1, line, code: parsed.code });
        continue;
      }
      const keys = parsed.page.persons.map((person) => nameKey(person, shape)).filter(Boolean);
      candidates.push({ file: index + 1, line, keys });
    }
  }
  const selection = selectPages(candidates.map((c) => c.keys), options.sample, options.seed);
  const selected = new Set(selection.indexes.map((i) => `${candidates[i]!.file}:${candidates[i]!.line}`));

  // Seconde passe : une page à la fois.
  const prompt = deps.renderPrompt(profile);
  const perPage: PageOutcome[] = [];
  const failures: Report["pages"]["failures"] = {};
  const persons: PersonCounts = { reference: 0, proposed: 0, matched: 0, approximate: 0, missing: 0, extra: 0 };
  const fields = Object.fromEntries(shape.fields.map((field) => [field, emptyCounts()]));
  let notEvaluated = 0;
  let model = options.model ?? provider.defaultModel;
  let aborted: ProviderErrorCode | undefined;

  evaluation: for (const [index, path] of files.entries()) {
    for await (const { line, text } of readLines(path)) {
      if (!selected.has(`${index + 1}:${line}`)) continue;
      const parsed = parseLine(text);
      if (!parsed.ok) continue;

      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      let status: PageOutcome["status"] = "ok";
      let durationMs: number;
      try {
        const result = await provider.extract({
          image: Buffer.from(parsed.page.base64, "base64"),
          mime: parsed.page.mime,
          prompt,
          schema: profile.schema,
          model: options.model,
          baseUrl: options.baseUrl,
          ...(options.apiKey !== undefined && { apiKey: options.apiKey }),
          timeoutMs: options.timeoutMs,
        });
        durationMs = Math.round(result.durationMs);
        model = result.model;
        const validation = deps.validateData(profile, result.data);
        if (validation.ok) {
          const page = comparePage(
            parsed.page.persons,
            personsOf(validation.data, shape),
            shape,
          );
          for (const key of Object.keys(persons) as (keyof PersonCounts)[]) persons[key] += page.persons[key];
          for (const field of shape.fields) {
            for (const key of Object.keys(fields[field]!) as (keyof FieldCounts)[]) {
              fields[field]![key] += page.fields[field]![key];
            }
          }
        } else {
          status = "invalid_output";
        }
      } catch (error) {
        status = errorCode(error);
        durationMs = elapsed();
      }

      perPage.push({ file: index + 1, line, status, durationMs });
      deps.progress(`page ${perPage.length}/${selected.size} (fichier ${index + 1}, ligne ${line}) : ${status}, ${(durationMs / 1000).toFixed(1)} s`);
      if (status !== "ok") {
        notEvaluated += parsed.page.persons.length;
        failures[status] = (failures[status] ?? 0) + 1;
        if (BLOCKING.has(status)) {
          aborted = status;
          break evaluation;
        }
      }
    }
  }

  const failed = perPage.filter((page) => page.status !== "ok").length;
  return {
    profile: { id: profile.id, version: profile.version },
    provider: provider.id,
    model,
    seed: options.seed,
    ...(aborted ? { aborted } : {}),
    input: { files: files.length, lines, usable: candidates.length, rejected: rejectedLines.length, rejectedLines },
    sample: { requested: options.sample ?? null, selected: selected.size, groups: selection.groups },
    pages: {
      evaluated: perPage.length,
      succeeded: perPage.length - failed,
      failed,
      failureRate: ratio(failed, perPage.length),
      failures,
    },
    persons: { ...persons, notEvaluated },
    fields: Object.fromEntries(
      Object.entries(fields).map(([field, counts]) => [field, {
        ...counts,
        rate: ratio(counts.agree, counts.compared),
        filledRate: ratio(counts.agree - counts.bothEmpty, counts.compared - counts.bothEmpty),
      }]),
    ),
    durationMs: durations(perPage),
    perPage,
  };
}
