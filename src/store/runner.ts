// Traitement de la file : un essai à la fois, dans l'ordre de création.
import { setTimeout as delay } from "node:timers/promises";
import { ImageError, isIdentity } from "../images/index.ts";
import { renderPrompt, renderTransformPrompt, validateData } from "../profiles/index.ts";
import { createFence } from "../shared/fence.ts";
import type { Profile, Provider, PublishOutcome, Runner } from "../types.ts";
import type { PublishTask } from "./publications.ts";
import type { LocalStore, Task, TransformTask } from "./store.ts";
import { PROVIDER_ERROR_CODES } from "../shared/errors.ts";
import { resolveTarget } from "../shared/target.ts";
import { DEFAULT_PROVIDER, ProviderError } from "../providers/index.ts";
import { textCeiling } from "../providers/text.ts";
import { mainOutput, parseOutputs } from "../profiles/outputs.ts";

const JSON_MARGIN = 128;

export const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_POLL_MS = 1000;
const MAX_RETRY_MS = 30_000;
// Codes SQLite d'une base momentanément inaccessible : occupée, verrouillée, erreur d'E/S, disque plein.
const TRANSIENT_SQLITE = new Set([5, 6, 10, 13]);

export interface RunnerDeps {
  profiles: Map<string, Profile>;
  getProvider: (id: string) => Provider;
  ollamaUrl?: string;
  /** Clé d'un fournisseur distant (clé enregistrée, sinon variable VISION_…) ; absente : le travail échoue faute de clé. */
  resolveKey?: (providerId: string) => string | undefined;
  /**
   * Publie un bloc vers sa destination (src/publishing) ; sans lui, une demande de publication échoue.
   * Son erreur porte un code et un message sans jeton ; toute autre erreur reste au journal.
   */
  publish?: (task: PublishTask, signal: AbortSignal) => Promise<PublishOutcome[]>;
  pollMs?: number; // détection des soumissions faites par un autre processus
  logError?: (message: string) => void;
  /** Journal du service : début et fin de chaque travail, sans nom de page ni donnée. */
  log?: (message: string) => void;
}

const isTransient = (error: unknown) =>
  TRANSIENT_SQLITE.has(((error as { errcode?: number }).errcode ?? 0) & 0xff);

const isProviderCode = (code: string) => (PROVIDER_ERROR_CODES as readonly string[]).includes(code);

function toJobError(error: unknown, logError: (message: string) => void) {
  // Préparation impossible (sharp absent, image illisible) : le message dit quoi faire, sans chemin du serveur.
  if (error instanceof ImageError) return { code: "image", message: error.message, raw: undefined };
  const { code, raw } = Object(error) as { code?: unknown; raw?: unknown };
  let message = error instanceof Error ? error.message : String(error);
  // Une erreur système (ENOENT, SQLite…) cite des chemins du serveur : son détail reste au journal.
  if (typeof code === "string" && !isProviderCode(code)) {
    logError(`File d'attente : ${message}`);
    message = `erreur interne (${code}), détail dans le journal du service`;
  }
  return {
    code: typeof code === "string" && isProviderCode(code) ? code : "provider",
    message,
    raw: typeof raw === "string" ? raw : undefined,
  };
}

export function createRunner(store: LocalStore, deps: RunnerDeps): Runner {
  const { queue } = store;
  const logError = deps.logError ?? console.error;
  const log = deps.log ?? console.log;
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  // Un seul processus traite la file : ce qui est « en cours » ici vient d'un arrêt précédent.
  queue.recover();

  let stopped = false;
  let current: AbortController | undefined;
  let working: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;

  // Écrit l'issue d'un travail. Base momentanément inaccessible : le résultat est gardé et l'écriture
  // réessayée jusqu'à l'arrêt, sans rappeler le modèle.
  async function persist(write: () => void, signal: AbortSignal): Promise<void> {
    for (let wait = pollMs; ; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
      try {
        return write();
      } catch (error) {
        if (signal.aborted || !isTransient(error)) throw error;
        logError(`File d'attente : écriture impossible (${(error as Error).message}), nouvel essai.`);
        await delay(wait, undefined, { signal }).catch(() => {});
      }
    }
  }

  // Modèle demandé au fournisseur : la demande, sinon le réglage du profil ; sinon le fournisseur choisit.
  const requestedModel = (task: Task, profile: Profile, provider: Provider) =>
    resolveTarget(profile, { provider: provider.id, model: task.model }, {
      getProvider: deps.getProvider,
      defaultProvider: DEFAULT_PROVIDER,
    }).model;

  // Pour le journal et l'état de la file ; un profil ou un fournisseur inconnu échouera à l'extraction.
  function plannedModel(task: Task): string | undefined {
    try {
      const provider = deps.getProvider(task.provider);
      return requestedModel(task, deps.profiles.get(task.profileId)!, provider) ?? provider.defaultModel;
    } catch {
      return task.model;
    }
  }

  // Appelle le modèle et rend l'écriture à faire, avec le code d'erreur si la sortie est refusée.
  async function extract(task: Task, signal: AbortSignal): Promise<{ write: () => void; failure?: string }> {
    const profile = deps.profiles.get(task.profileId);
    if (!profile) throw new Error(`profil inconnu : ${task.profileId}`);
    const provider = deps.getProvider(task.provider);
    // Sans préparation, les octets d'origine partent tels quels : aucun traitement d'image n'est chargé.
    const image = isIdentity(task.preparation)
      ? queue.readImage(task.sha256)
      : await queue.preparedImage(task.sha256, task.preparation);
    const result = await provider.extract({
      image,
      mime: task.mime,
      // Ce qui vient de la page précédente est encadré comme une donnée, par un délimiteur propre à l'appel.
      prompt: renderPrompt(profile, task.context, { fence: createFence() }),
      schema: profile.schema,
      model: requestedModel(task, profile, provider),
      baseUrl: provider.local ? deps.ollamaUrl : undefined,
      ...(!provider.local && { apiKey: deps.resolveKey?.(provider.id) }),
      timeoutMs: profile.settings.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(profile.settings.freeOutput?.includes(provider.id) && { enforceSchema: false }),
      signal,
    });
    const validation = validateData(profile, result.data);
    if (!validation.ok) {
      const message = `sortie non conforme au schéma : ${validation.errors.join(" ; ")}`;
      const failure = "invalid_output";
      return { write: () => queue.fail(task.attemptId, { code: failure, message, raw: result.raw }), failure };
    }
    const extraction = {
      data: validation.data, raw: result.raw, provider: provider.id, model: result.model,
      profileId: profile.id, profileVersion: profile.version, durationMs: result.durationMs,
      preparation: task.preparation, context: task.contextTrace,
    };
    return { write: () => queue.complete(task.attemptId, extraction) };
  }

  async function runTask(task: Task): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const model = plannedModel(task);
    const started = Date.now();
    // Premier essai d'une page : même identifiant que le travail.
    const name = task.attemptId === task.jobId ? `travail ${task.jobId}` : `travail ${task.jobId}, essai ${task.attemptId}`;
    current = controller;
    queue.track(task.attemptId, controller, model);
    // Le modèle vient d'une demande : pas de caractère de contrôle dans le journal.
    log(`${name} : début, ${[task.provider, model].filter(Boolean).join(" ").replace(/\p{Cc}+/gu, " ")}`);
    let outcome = "interrompu";
    try {
      const { write, failure } = await extract(task, signal);
      await persist(write, signal);
      // Annulé pendant l'appel : l'écriture n'a rien changé.
      if (!signal.aborted) outcome = failure ? `en erreur (${failure})` : `terminé en ${Math.round((Date.now() - started) / 1000)} s`;
    } catch (error) {
      // Interrompu par cancel() (déjà « annulé ») ou par stop() (retour en attente) : pas une erreur.
      if (signal.aborted) queue.requeue(task.attemptId);
      else {
        const jobError = toJobError(error, logError);
        await persist(() => queue.fail(task.attemptId, jobError), signal);
        outcome = `en erreur (${jobError.code})`;
      }
    } finally {
      queue.release(task.attemptId);
      current = undefined;
      log(`${name} : ${outcome}`);
    }
  }

  // Transformation d'un bloc : un appel de texte, sans image. Rend l'écriture à faire.
  async function transform(task: TransformTask, signal: AbortSignal): Promise<() => void> {
    const profile = deps.profiles.get(task.profileId);
    const declared = profile?.transforms?.find((candidate) => candidate.id === task.transformId);
    if (!profile || !declared) throw new ProviderError("provider", "Cette transformation n'est plus déclarée par le profil.");
    const provider = deps.getProvider(task.provider);
    if (!provider.generateText) {
      throw new ProviderError("provider", `Le fournisseur « ${provider.id} » ne transforme pas de texte : choisissez-en un autre pour cette transformation.`);
    }
    // Sorties nommées : celles que ce bloc demande (un ordre sans titre propre n'a pas de titre à traduire).
    const requested = declared.outputs && task.sources ? Object.keys(declared.outputs).filter((name) => Object.hasOwn(task.sources!, name)) : null;
    const result = await provider.generateText({
      // Le texte du bloc vient du document : il est encadré comme une donnée, jamais lu comme une consigne.
      // Le glossaire du profil, lui, est une consigne : il précède le texte encadré.
      prompt: renderTransformPrompt(declared, requested ? task.sources! : task.text, { fence: createFence(), ...(task.glossary && { glossary: task.glossary }) }),
      // La réponse en JSON coûte ses clés, ses guillemets et ses échappements en plus du texte.
      maxOutputTokens: textCeiling(task.text) + (requested ? JSON_MARGIN * requested.length : 0),
      model: task.model,
      baseUrl: provider.local ? deps.ollamaUrl : undefined,
      ...(!provider.local && { apiKey: deps.resolveKey?.(provider.id) }),
      timeoutMs: profile.settings.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal,
    });
    // Un seul appel pour toutes les sorties : la réponse est validée ici, refusée entière si elle n'est pas conforme.
    const outputs = requested ? parseOutputs(result.text, requested, Object.keys(declared.outputs!)) : undefined;
    return () => queue.completeTransform(task.id, {
      text: outputs ? outputs[mainOutput(declared)!] ?? "" : result.text, ...(outputs && { outputs }), provider: provider.id, model: result.model, durationMs: result.durationMs,
      sourceSha256: task.sourceSha256, uncertain: task.uncertain,
    });
  }

  async function runTransform(task: TransformTask): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    let model = task.model;
    try {
      model ??= deps.getProvider(task.provider).defaultModel;
    } catch { /* fournisseur inconnu : l'appel échouera plus bas, avec son message */ }
    const started = Date.now();
    // Ni titre ni texte du bloc dans le journal : seulement de quoi retrouver la demande.
    const name = `transformation ${task.id} (document ${task.documentId}, bloc ${task.blockId}, ${task.transformId})`;
    current = controller;
    queue.trackTransform(task.id, controller, model);
    log(`${name} : début, ${[task.provider, model].filter(Boolean).join(" ").replace(/\p{Cc}+/gu, " ")}`);
    let outcome = "interrompue";
    try {
      const write = await transform(task, signal);
      await persist(write, signal);
      if (!signal.aborted) outcome = `terminée en ${Math.round((Date.now() - started) / 1000)} s`;
    } catch (error) {
      // Annulée (déjà « annulée ») ou arrêt du service (retour en attente) : pas une erreur.
      if (signal.aborted) queue.requeueTransform(task.id);
      else {
        const { code, message, raw } = toJobError(error, logError);
        // La réponse refusée est gardée avec l'erreur, pour comprendre ce que le modèle a rendu.
        await persist(() => queue.failTransform(task.id, { code, message, ...(code === "invalid_output" && raw !== undefined && { raw }) }), signal);
        outcome = `en erreur (${code})`;
      }
    } finally {
      queue.releaseTransform(task.id);
      current = undefined;
      log(`${name} : ${outcome}`);
    }
  }

  // Publication d'un bloc : appels au site de destination, sans modèle. Ni titre ni texte dans le journal.
  async function runPublication(task: PublishTask): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const started = Date.now();
    const name = `publication ${task.id} (document ${task.documentId}, bloc ${task.blockId}, destination ${task.destinationId})`;
    current = controller;
    queue.trackPublication(task.id, controller);
    log(`${name} : début, ${task.languages.join(", ").replace(/[^a-zA-Z0-9, -]/g, "")}`);
    let outcome = "interrompue";
    try {
      if (!deps.publish) throw Object.assign(new Error("La publication n'est pas disponible sur ce service."), { name: "PublishingError", code: "unavailable" });
      const outcomes = await deps.publish(task, signal);
      await persist(() => queue.completePublication(task.id, outcomes), signal);
      if (!signal.aborted) outcome = `terminée en ${Math.round((Date.now() - started) / 1000)} s (${outcomes.map((item) => `${item.language} ${item.result}`).join(", ")})`;
    } catch (error) {
      // Annulée (déjà « annulée ») ou arrêt du service (retour en attente) : pas une erreur.
      if (signal.aborted) queue.requeuePublication(task.id);
      else {
        // Seule une erreur du module de publication porte un message destiné à l'utilisateur.
        const known = error instanceof Error && error.name === "PublishingError";
        const code = known && typeof (error as { code?: unknown }).code === "string" ? (error as unknown as { code: string }).code : "internal";
        if (!known) logError(`File d'attente : ${error instanceof Error ? error.message : String(error)}`);
        const message = known ? (error as Error).message : "erreur interne, détail dans le journal du service";
        await persist(() => queue.failPublication(task.id, { code, message }), signal);
        outcome = `en erreur (${code})`;
      }
    } finally {
      queue.releasePublication(task.id);
      current = undefined;
      log(`${name} : ${outcome}`);
    }
  }

  async function processPending(): Promise<void> {
    await null; // la soumission ou la relance répond avant que le travail soit pris
    while (!stopped) {
      // Une page d'abord, toujours : une transformation n'est prise que lorsqu'aucune page n'attend.
      const task = queue.claim();
      if (task) {
        await runTask(task);
        continue;
      }
      const next = queue.claimTransform();
      if (next) {
        await runTransform(next);
        continue;
      }
      // Une publication n'est prise que lorsque ni page ni transformation n'attend.
      const publication = queue.claimPublication();
      if (!publication) break;
      await runPublication(publication);
    }
  }

  // Une seule boucle active, quel que soit le nombre d'appelants.
  const work = () => (working ??= processPending().finally(() => (working = undefined)));
  const wake = () => {
    work().catch((error: Error) => logError(`File d'attente : ${error.message}`));
  };

  return {
    start() {
      if (timer) return;
      stopped = false;
      unsubscribe = queue.onQueued(wake);
      timer = setInterval(wake, pollMs);
      wake();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      timer = undefined;
      unsubscribe?.();
      current?.abort();
      await working?.catch(() => {});
    },
    async drain() {
      stopped = false;
      do await work();
      while (!stopped && !queue.isPaused() && queue.hasPending());
    },
  };
}
