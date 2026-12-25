// Modèles disponibles par fournisseur et test de connexion, sans envoi d'image.
// Rien n'est gardé en mémoire ici : chaque appel interroge le fournisseur.
import { isObject } from "../shared/guards.ts";
import { APPLE_VISION, appleVisionAvailable } from "./apple-vision.ts";
import { fetchCatalog } from "./cloud.ts";
import type { CatalogSpec } from "./cloud.ts";
import { ProviderError, createDeadline, parseUrl } from "./common.ts";
import { geminiCatalog } from "./gemini.ts";
import { getJson, postJson, readText } from "./http.ts";
import type { Target } from "./http.ts";
import { mistralCatalog } from "./mistral.ts";
import { httpError, isCloudName, isRelayed, ollamaBaseUrl, readsImages } from "./ollama.ts";
import { openaiCatalog } from "./openai.ts";
import { SCREEN_AI, screenAiAvailable } from "./screen-ai.ts";

export interface ModelInfo {
  id: string;
  local: boolean;
  // Lit des images ; vrai aussi quand le fournisseur ne le dit pas.
  vision: boolean;
  thinking: boolean;
  sizeBytes?: number;
  family?: string;
}

export interface ModelsOptions {
  // Adresse du serveur, comme pour l'extraction ; à défaut, celle du fournisseur.
  baseUrl?: string;
  // Clé d'un fournisseur distant, résolue par l'appelant ; absente : « missing_key », sans appel.
  apiKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface OcrModels {
  readers: ModelInfo[];
  interpreters: ModelInfo[];
}

export type ConnectionFailure = "unreachable" | "auth" | "quota" | "provider";
export type ConnectionResult = { ok: true } | { ok: false; code: ConnectionFailure; message: string };

const DEFAULT_TIMEOUT_MS = 15_000;
// /api/show charge le manifeste de chaque modèle : quelques appels de front suffisent.
const SHOW_CONCURRENCY = 4;

const CATALOGS: Record<string, CatalogSpec> = { gemini: geminiCatalog, openai: openaiCatalog, mistral: mistralCatalog };
const OLLAMA_IDS = ["ollama", "ollama-ocr"];

/** Variable d'environnement dédiée (VISION_…) à la clé d'un fournisseur distant ; undefined s'il n'en demande pas. */
export function keyVariableOf(providerId: string): string | undefined {
  return Object.hasOwn(CATALOGS, providerId) ? CATALOGS[providerId]!.keyVariable : undefined;
}

function unknownProvider(id: string): Error {
  const known = [...OLLAMA_IDS, ...Object.keys(CATALOGS)].join(", ");
  return new Error(`Fournisseur inconnu : « ${id} » (disponibles : ${known}).`);
}

async function withDeadline<T>(options: ModelsOptions, label: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = createDeadline({ timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal: options.signal }, label);
  try {
    deadline.signal.throwIfAborted();
    return await run(deadline.signal);
  } catch (error) {
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

// --- Ollama ---

const foreign = (target: Target) => new ProviderError("provider", `${target.url.origin} ne répond pas comme un serveur Ollama.`);

async function ollamaGet(base: string, path: string, signal: AbortSignal): Promise<{ target: Target; body: unknown }> {
  const target: Target = { url: parseUrl(base + path), label: "Ollama", signal };
  const response = await getJson(target);
  if (response.statusCode !== 200) throw await httpError(response, target, "");
  try {
    return { target, body: JSON.parse(await readText(response, target)) };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw foreign(target);
  }
}

// Capacités d'un modèle installé ; null s'il est relayé ou si Ollama ne sait pas le décrire.
async function describeOllamaModel(base: string, tag: Record<string, unknown>, signal: AbortSignal): Promise<ModelInfo & { chat: boolean } | null> {
  const id = String(tag.name);
  const target: Target = { url: parseUrl(`${base}/api/show`), label: "Ollama", signal };
  const response = await postJson(target, { model: id });
  const text = await readText(response, target);
  let info: unknown;
  try {
    info = JSON.parse(text);
  } catch {
    // corps non JSON : modèle écarté ci-dessous
  }
  // Un modèle qu'Ollama ne décrit pas serait refusé à l'extraction : il n'est pas proposé.
  if (response.statusCode !== 200 || !isObject(info) || isRelayed(info)) return null;

  const details = isObject(info.details) ? info.details : isObject(tag.details) ? tag.details : {};
  const family = typeof details.family === "string" ? details.family : "";
  // Ollama ancien, sans capacités déclarées : tout est tenu pour possible, comme à l'extraction.
  const capabilities = Array.isArray(info.capabilities) ? info.capabilities : null;
  return {
    id,
    local: true,
    vision: capabilities ? readsImages(id, family, capabilities) : true,
    thinking: capabilities?.includes("thinking") ?? false,
    ...(typeof tag.size === "number" ? { sizeBytes: tag.size } : {}),
    ...(family ? { family } : {}),
    chat: capabilities ? capabilities.includes("completion") : true,
  };
}

// Modèles de conversation installés et exécutés sur le serveur lui-même, dans l'ordre de /api/tags.
async function ollamaInventory(options: ModelsOptions, signal: AbortSignal): Promise<ModelInfo[]> {
  const base = ollamaBaseUrl(options.baseUrl);
  const { target, body } = await ollamaGet(base, "/api/tags", signal);
  if (!isObject(body) || !Array.isArray(body.models)) throw foreign(target);
  const tags = body.models.filter((tag): tag is Record<string, unknown> =>
    isObject(tag) && typeof tag.name === "string" && tag.name !== "" && !isCloudName(tag.name) && !isRelayed(tag));

  const described: (ModelInfo & { chat: boolean } | null)[] = new Array(tags.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < tags.length) {
      const index = next++;
      described[index] = await describeOllamaModel(base, tags[index]!, signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHOW_CONCURRENCY, tags.length) }, worker));
  return described.flatMap((model) => {
    if (!model?.chat) return [];
    const { chat: _chat, ...info } = model;
    return [info];
  });
}

function splitOcrModels(models: ModelInfo[]): OcrModels {
  // Lecteurs du système, proposés seulement là où ils peuvent tourner.
  const system = [[APPLE_VISION, appleVisionAvailable()], [SCREEN_AI, screenAiAvailable()]] as const;
  const readers: ModelInfo[] = system.flatMap(([id, available]) => (available ? [{ id, local: true, vision: true, thinking: false }] : []));
  return { readers: [...readers, ...models.filter((model) => model.vision)], interpreters: models };
}

// --- API ---

// Double passe : les lecteurs reçoivent l'image, l'interprète peut être un modèle sans vision.
export function listOcrModels(options: ModelsOptions = {}): Promise<OcrModels> {
  return withDeadline(options, "Ollama", async (signal) => splitOcrModels(await ollamaInventory(options, signal)));
}

// Modèles utilisables pour lire une page. Pour « ollama-ocr », ce sont les lecteurs ; listOcrModels
// donne aussi les interprètes. Lève une ProviderError (unreachable, auth, missing_key, quota, …).
export async function listModels(providerId: string, options: ModelsOptions = {}): Promise<ModelInfo[]> {
  if (providerId === "ollama-ocr") return (await listOcrModels(options)).readers;
  if (providerId === "ollama") {
    return withDeadline(options, "Ollama", async (signal) => (await ollamaInventory(options, signal)).filter((model) => model.vision));
  }
  const catalog = CATALOGS[providerId];
  if (!catalog) throw unknownProvider(providerId);
  return withDeadline(options, catalog.label, async (signal) => {
    const entries = await fetchCatalog(catalog, { baseUrl: options.baseUrl, apiKey: options.apiKey, signal });
    return entries.map((entry) => ({ id: entry.id, local: false, vision: entry.vision, thinking: entry.thinking }));
  });
}

function failure(error: unknown): ConnectionResult {
  if (!(error instanceof ProviderError) || error.code === "aborted") throw error;
  const codes: Record<string, ConnectionFailure> = {
    unreachable: "unreachable", timeout: "unreachable", auth: "auth", missing_key: "auth", quota: "quota",
  };
  return { ok: false, code: codes[error.code] ?? "provider", message: error.message };
}

// Vérifie l'accès sans envoyer d'image : /api/version pour Ollama, première page du catalogue (qui
// valide la clé) pour un fournisseur distant. Seule une annulation par le signal lève une erreur.
export async function testConnection(providerId: string, options: ModelsOptions = {}): Promise<ConnectionResult> {
  const catalog = CATALOGS[providerId];
  if (!catalog && !OLLAMA_IDS.includes(providerId)) throw unknownProvider(providerId);
  try {
    await withDeadline(options, catalog?.label ?? "Ollama", async (signal) => {
      if (catalog) {
        await fetchCatalog(catalog, { baseUrl: options.baseUrl, apiKey: options.apiKey, signal, firstPageOnly: true });
        return;
      }
      const { target, body } = await ollamaGet(ollamaBaseUrl(options.baseUrl), "/api/version", signal);
      if (!isObject(body) || typeof body.version !== "string") throw foreign(target);
    });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}
