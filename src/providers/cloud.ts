// Déroulement commun aux fournisseurs distants : clé, délai, nouvelles tentatives, erreurs.
import { setTimeout as delay } from "node:timers/promises";
import { ProviderError, createDeadline, endpoint, parseModelJson, parseUrl } from "./common.ts";
import { errorDetail, postJson, readText } from "./http.ts";
import type { Target } from "./http.ts";
import { findRepetition } from "./loop.ts";
import type { ExtractRequest, ExtractResult, Provider } from "../types.ts";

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
  // Texte produit par le modèle ; `truncated` donne le motif d'une réponse inachevée.
  read(response: any): { text?: string; truncated?: string };
  // Vrai quand un 429 signale un crédit épuisé, qu'il est inutile de retenter.
  exhausted?: (body: string) => boolean;
}

function readKey(variable: string): string {
  const key = process.env[variable]?.trim();
  if (!key) throw new ProviderError("missing_key", `Clé absente : définissez la variable d'environnement ${variable}.`);
  if (/[^\x21-\x7e]/.test(key)) {
    throw new ProviderError("auth", `La variable ${variable} contient des caractères invalides.`);
  }
  return key;
}

function httpError(spec: CloudSpec, status: number, body: string, model: string): ProviderError {
  const detail = errorDetail(body);
  const { label } = spec;
  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|API key not valid/i.test(body))) {
    // Rien de la réponse n'est repris : les API y citent parfois la clé, même masquée.
    return new ProviderError("auth", `${label} a refusé la clé (HTTP ${status}). Vérifiez ${spec.keyVariable} et les droits du compte.`);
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

  async function extract(request: ExtractRequest): Promise<ExtractResult> {
    const started = performance.now();
    const model = request.model || spec.defaultModel;
    const deadline = createDeadline(request, spec.label);
    const { signal } = deadline;
    try {
      signal.throwIfAborted();
      const key = readKey(spec.keyVariable);
      const call = spec.call(request, model, key);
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
      const parsed = parseModelJson(text);
      const data = call.finish ? call.finish(parsed, text) : parsed;
      return { data, raw: text, model, durationMs: Math.round(performance.now() - started) };
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    } finally {
      deadline.dispose();
    }
  }

  return { id: spec.id, local: false, defaultModel: spec.defaultModel, extract };
}
