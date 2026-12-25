// Déroulement commun aux fournisseurs distants : clé, délai, nouvelles tentatives, erreurs.
import { setTimeout as delay } from "node:timers/promises";
import { ProviderError, createDeadline, endpoint, parseModelJson, parseUrl } from "./common.ts";
import { isObject } from "../shared/guards.ts";
import { errorDetail, getJson, postJson, readText } from "./http.ts";
import type { Target } from "./http.ts";
import { findRepetition } from "./loop.ts";
import { finishText } from "./text.ts";
import type { ExtractRequest, ExtractResult, Provider, TextRequest, TextResult } from "../types.ts";

// Valeurs de l'extension : cinq tentatives, 4 s doublées à chaque fois.
const DEFAULT_ATTEMPTS = 5;
const FIRST_DELAY_MS = 4000;
const MAX_DELAY_MS = 60_000;

export interface CloudOptions {
  // Attente entre deux tentatives, remplaçable dans les tests.
  sleep?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

export interface CloudCall {
  path: string;
  headers: Record<string, string>;
  body: unknown;
  // Corps de repli, envoyé une fois si l'API refuse le schéma (HTTP 400).
  withoutSchema?: unknown;
  // Ramène le JSON du modèle à la forme du schéma demandé.
  finish?: (data: unknown, raw: string) => unknown;
}

export interface CloudSpec {
  id: string;
  label: string;
  defaultModel: string;
  keyVariable: string;
  baseUrl: string;
  call(request: ExtractRequest, model: string, key: string): CloudCall;
  /** Appel de texte seul, sans image ni schéma ; absent : le fournisseur ne transforme pas de texte. */
  textCall?(request: TextRequest, model: string, key: string): CloudCall;
  // Texte produit par le modèle ; `truncated` donne le motif d'une réponse inachevée.
  read(response: any): { text?: string; truncated?: string };
  // Vrai quand un 429 signale un crédit épuisé, qu'il est inutile de retenter.
  exhausted?: (body: string) => boolean;
}

/** Ce que dit toute erreur de clé manquante : où en mettre une, rien de l'environnement du poste. */
export function missingKeyMessage(variable: string): string {
  return `Aucune clé n'est configurée pour vision : enregistrez-en une dans l'écran Réglages ou définissez la variable ${variable}.`;
}

/**
 * Clé d'environnement destinée à vision. Seule la variable dédiée (VISION_…) est lue, dans
 * l'environnement donné : une clé générique qui traîne sur le poste n'est jamais ramassée.
 */
export function environmentKey(variable: string, env: Record<string, string | undefined>): string | undefined {
  return (variable.startsWith("VISION_") && env[variable]?.trim()) || undefined;
}

// La clé vient toujours de l'appelant (réglages, sinon variable dédiée) : aucun fournisseur ne lit l'environnement.
function readKey(variable: string, given?: string): string {
  const key = given?.trim();
  if (!key) throw new ProviderError("missing_key", missingKeyMessage(variable));
  if (/[^\x21-\x7e]/.test(key)) throw new ProviderError("auth", "La clé donnée contient des caractères invalides.");
  return key;
}

// --- Catalogue des modèles (liste et test de connexion) ---

export interface CatalogEntry {
  id: string;
  // Vrai aussi quand l'API ne dit rien de la lecture d'images.
  vision: boolean;
  thinking: boolean;
}

export interface CatalogSpec {
  id: string;
  label: string;
  keyVariable: string;
  baseUrl: string;
  path: string;
  headers(key: string): Record<string, string>;
  // Modèles d'une page et chemin de la suivante ; null si la réponse n'est pas un catalogue.
  parse(body: unknown): { models: CatalogEntry[]; nextPath?: string } | null;
}

export interface CatalogOptions {
  baseUrl?: string;
  // Clé résolue par l'appelant ; absente : erreur « missing_key », sans appel.
  apiKey?: string;
  signal: AbortSignal;
  // Le test de connexion s'arrête à la première page.
  firstPageOnly?: boolean;
}

// Garde-fou contre un serveur qui annoncerait toujours une page suivante.
const MAX_CATALOG_PAGES = 20;

function catalogError({ label }: CatalogSpec, status: number, body: string): ProviderError {
  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|API key not valid/i.test(body))) {
    // Rien de la réponse n'est repris : les API y citent parfois la clé, même masquée.
    return new ProviderError("auth", `${label} a refusé la clé (HTTP ${status}). Vérifiez la clé et les droits du compte.`);
  }
  const detail = errorDetail(body);
  if (status === 402 || status === 429) return new ProviderError("quota", `${label} : quota dépassé (HTTP ${status}). ${detail}`);
  if ([408, 500, 502, 503, 504, 529].includes(status)) {
    return new ProviderError("overloaded", `${label} : service surchargé (HTTP ${status}). ${detail}`, { retryable: true });
  }
  return new ProviderError("provider", `${label} : erreur HTTP ${status}. ${detail}`);
}

// Un seul essai par page, sans nouvelle tentative : l'appelant rafraîchit à la demande.
export async function fetchCatalog(spec: CatalogSpec, options: CatalogOptions): Promise<CatalogEntry[]> {
  const { signal } = options;
  signal.throwIfAborted();
  const key = readKey(spec.keyVariable, options.apiKey);
  const base = endpoint(options.baseUrl, spec.baseUrl);
  const found = new Map<string, CatalogEntry>();
  let path: string | undefined = spec.path;
  for (let page = 1; path !== undefined; page += 1) {
    if (page > MAX_CATALOG_PAGES) throw new ProviderError("provider", `${spec.label} : catalogue de modèles sans fin.`);
    const target: Target = { url: parseUrl(base + path), label: spec.label, signal };
    const response = await getJson(target, spec.headers(key));
    // La clé est masquée dès réception, comme pour l'extraction.
    const body = (await readText(response, target)).replaceAll(key, "***");
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) throw catalogError(spec, status, body);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      // corps non JSON, refusé ci-dessous
    }
    const result = spec.parse(parsed);
    if (!result) throw new ProviderError("provider", `${spec.label} : catalogue de modèles illisible.`);
    for (const model of result.models) if (!found.has(model.id)) found.set(model.id, model);
    path = options.firstPageOnly ? undefined : result.nextPath;
  }
  return [...found.values()];
}

// Entrées d'un catalogue : objets dotés d'un identifiant, les autres sont ignorés.
export function catalogItems(list: unknown, idField: string): Record<string, unknown>[] | null {
  if (!Array.isArray(list)) return null;
  return list.filter((item): item is Record<string, unknown> => isObject(item) && typeof item[idField] === "string" && item[idField] !== "");
}

function httpError(spec: CloudSpec, status: number, body: string, model: string): ProviderError {
  const detail = errorDetail(body);
  const { label } = spec;
  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|API key not valid/i.test(body))) {
    // Rien de la réponse n'est repris : les API y citent parfois la clé, même masquée.
    return new ProviderError("auth", `${label} a refusé la clé (HTTP ${status}). Vérifiez la clé (écran Réglages ou ${spec.keyVariable}) et les droits du compte.`);
  }
  if (status === 404 || (status === 400 && /model_not_found|invalid[ _]model/i.test(body))) {
    return new ProviderError("model_missing", `${label} : modèle « ${model} » introuvable (HTTP ${status}). ${detail}`);
  }
  if (status === 402 || status === 429) {
    const retryable = status === 429 && !spec.exhausted?.(body);
    return new ProviderError("quota", `${label} : quota dépassé (HTTP ${status}). ${detail}`, { retryable });
  }
  if ([408, 500, 502, 503, 504, 529].includes(status)) {
    return new ProviderError("overloaded", `${label} : service surchargé (HTTP ${status}). ${detail}`, { retryable: true });
  }
  return new ProviderError("provider", `${label} : erreur HTTP ${status}. ${detail}`);
}

export function createCloudProvider(spec: CloudSpec, options: CloudOptions = {}): Provider {
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }));

  async function once(target: Target, call: CloudCall, model: string, key: string): Promise<unknown> {
    const send = async (payload: unknown) => {
      const response = await postJson(target, payload, call.headers);
      // La clé est masquée dès réception : ni message, ni réponse brute, ni donnée ne peut la porter.
      const text = (await readText(response, target)).replaceAll(key, "***");
      return { status: response.statusCode ?? 0, body: text };
    };
    let { status, body } = await send(call.body);
    if (status === 400 && call.withoutSchema !== undefined && /schema/i.test(body)) {
      ({ status, body } = await send(call.withoutSchema));
    }
    if (status < 200 || status >= 300) throw httpError(spec, status, body, model);
    try {
      return JSON.parse(body);
    } catch {
      throw new ProviderError("provider", `${spec.label} : réponse illisible.`);
    }
  }

  type Demand = Pick<ExtractRequest, "model" | "baseUrl" | "timeoutMs" | "apiKey" | "maxAttempts" | "signal" | "onStatus">;

  // Clé, délai, tentatives et lecture de la réponse, pour une page comme pour un texte.
  async function complete<T>(
    request: Demand, build: (model: string, key: string) => CloudCall,
    finish: (text: string, call: CloudCall, model: string) => T,
  ): Promise<T> {
    const model = request.model || spec.defaultModel;
    const deadline = createDeadline(request, spec.label);
    const { signal } = deadline;
    try {
      signal.throwIfAborted();
      const key = readKey(spec.keyVariable, request.apiKey);
      const call = build(model, key);
      const url = parseUrl(endpoint(request.baseUrl, spec.baseUrl) + call.path);
      const target: Target = { url, label: spec.label, signal };
      const attempts = Math.max(1, request.maxAttempts ?? DEFAULT_ATTEMPTS);

      let response: unknown;
      for (let attempt = 1; ; attempt += 1) {
        try {
          response = await once(target, call, model, key);
          break;
        } catch (error) {
          if (signal.aborted || !(error instanceof ProviderError) || !error.retryable || attempt >= attempts) throw error;
          const wait = Math.min(FIRST_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
          request.onStatus?.(`${error.message} Nouvelle tentative dans ${wait / 1000} s (${attempt}/${attempts - 1}).`);
          await sleep(wait, signal);
          signal.throwIfAborted();
        }
      }

      const { text, truncated } = spec.read(response ?? {});
      if (truncated && text && findRepetition(text)) {
        throw new ProviderError("degenerate", `${spec.label} : sortie en boucle de répétition (${truncated}).`, { raw: text });
      }
      if (truncated) {
        throw new ProviderError("invalid_output", `${spec.label} : réponse inachevée (${truncated}).`, { raw: text ?? "" });
      }
      if (!text) throw new ProviderError("invalid_output", `${spec.label} n'a rendu aucun contenu.`, { raw: "" });
      return finish(text, call, model);
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      deadline.dispose();
    }
  }

  function extract(request: ExtractRequest): Promise<ExtractResult> {
    const started = performance.now();
    return complete(request, (model, key) => spec.call(request, model, key), (text, call, model) => {
      const parsed = parseModelJson(text);
      const data = call.finish ? call.finish(parsed, text) : parsed;
      return { data, raw: text, model, durationMs: Math.round(performance.now() - started) };
    });
  }

  const { textCall } = spec;
  function generateText(request: TextRequest): Promise<TextResult> {
    const started = performance.now();
    return complete(request, (model, key) => textCall!(request, model, key), (text, _call, model) =>
      ({ text: finishText(text, spec.label), model, durationMs: Math.round(performance.now() - started) }));
  }

  return { id: spec.id, local: false, defaultModel: spec.defaultModel, extract, ...(textCall && { generateText }) };
}
