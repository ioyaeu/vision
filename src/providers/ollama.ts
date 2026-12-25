// Ollama : /api/show (modèle présent, capacités) puis /api/chat en flux.
// Réglages repris de l'extension Chrome (mesures de son docs/ollama-provider.md, hors de ce dépôt).
import type { IncomingMessage } from "node:http";
import { isObject } from "../shared/guards.ts";
import { ProviderError, abbreviate, createDeadline, endpoint, parseModelJson, parseUrl } from "./common.ts";
import { errorDetail, postJson, readChunks, readText } from "./http.ts";
import type { Target } from "./http.ts";
import { findRepetition } from "./loop.ts";
import { finishText } from "./text.ts";
import type { ExtractRequest, ExtractResult, Provider, TextRequest, TextResult } from "../types.ts";

const DEFAULT_BASE_URL = "http://localhost:11434";
// Le tag « qwen3-vl » seul désigne la variante Thinking, qui ne répond jamais dans le budget.
const DEFAULT_MODEL = "qwen3-vl:8b-instruct";
// Toujours fixé : sinon Ollama choisit le contexte d'après la mémoire et peut réserver des dizaines de Go.
export const NUM_CTX = 32768;
// Plafond sur tous les jetons produits : un modèle local qui boucle tournerait sinon jusqu'au délai.
export const NUM_PREDICT = 3072;
const LOOP_CHECK_EVERY = 100;
// Les modèles « cloud » d'Ollama s'exécutent sur ollama.com alors que ce fournisseur est annoncé local.
const CLOUD_MODEL = /[-:]cloud$/i;

export function ollamaBaseUrl(baseUrl: string | undefined): string {
  return endpoint(baseUrl, DEFAULT_BASE_URL);
}

interface ChatLine {
  message?: { content?: string; thinking?: string };
  done?: boolean;
  done_reason?: string;
  error?: string;
}

export async function httpError(response: IncomingMessage, target: Target, model: string): Promise<ProviderError> {
  const status = response.statusCode ?? 0;
  const detail = errorDetail(await readText(response, target));
  if (status === 404 && /model .*not found/i.test(detail)) {
    return new ProviderError(
      "model_missing",
      `Le modèle « ${model} » n'est pas installé sur ${target.url.origin}. Lancez : ollama pull ${model}`,
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderError("auth", `Ollama à ${target.url.origin} a refusé l'accès (HTTP ${status}).`);
  }
  const code = status === 503 ? "overloaded" : "provider";
  return new ProviderError(code, `Ollama : erreur HTTP ${status}. ${detail}`);
}

// `sent` : ce qui partirait à ollama.com (les images d'une page, le texte d'un bloc).
const cloudRefusal = (model: string, sent = "les images") =>
  new ProviderError(
    "provider",
    `Le modèle « ${model} » est un modèle « cloud » : il enverrait ${sent} à ollama.com. Choisissez un modèle local.`,
  );

export function assertLocalName(model: string, sent?: string): void {
  if (CLOUD_MODEL.test(model)) throw cloudRefusal(model, sent);
}

export const isCloudName = (model: string): boolean => CLOUD_MODEL.test(model);

// Un modèle relayé se reconnaît ainsi même copié sous un nom sans « cloud » (/api/tags comme /api/show).
export const isRelayed = (info: Record<string, unknown>): boolean => Boolean(info.remote_host || info.remote_model);

// Certains modèles d'OCR ne déclarent pas la vision alors qu'ils ne travaillent que sur des images.
export function readsImages(model: string, family: string, capabilities: unknown[]): boolean {
  const ocr = /ocr/i.test(model) || /ocr/i.test(family);
  return capabilities.includes("vision") || (ocr && capabilities.includes("completion"));
}

// Avant tout envoi d'image : en cas de doute (réponse en erreur ou illisible), l'appel échoue.
export async function checkModel(
  base: string, model: string, signal: AbortSignal, { vision = true, sent = undefined as string | undefined } = {},
): Promise<string[] | null> {
  const target: Target = { url: parseUrl(`${base}/api/show`), label: "Ollama", signal };
  const response = await postJson(target, { model });
  if (response.statusCode !== 200) throw await httpError(response, target, model);

  let info: unknown;
  try {
    info = JSON.parse(await readText(response, target));
  } catch (error) {
    if (error instanceof ProviderError) throw error; // sinon : corps non JSON, refusé ci-dessous
  }
  if (!isObject(info)) throw new ProviderError("provider", `${target.url.origin} ne répond pas comme un serveur Ollama.`);
  if (isRelayed(info)) throw cloudRefusal(model, sent);
  if (!Array.isArray(info.capabilities)) return null;
  const family = isObject(info.details) ? String(info.details.family ?? "") : "";
  if (vision && !readsImages(model, family, info.capabilities)) {
    throw new ProviderError("provider", `Le modèle « ${model} » n'a pas la capacité vision ; choisissez un modèle de vision.`);
  }
  return info.capabilities;
}

function parseLine(line: string): ChatLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // ligne non JSON, refusée ci-dessous
  }
  if (!isObject(parsed)) throw new ProviderError("provider", "Ligne illisible dans le flux d'Ollama.");
  if (parsed.error) throw new ProviderError("provider", `Ollama : ${abbreviate(String(parsed.error))}`);
  return parsed as ChatLine;
}

/** `limit` : plafond de jetons demandé, repris dans le message quand il est atteint. */
export async function chat(target: Target, payload: object, model: string, limit = NUM_PREDICT): Promise<string> {
  const response = await postJson(target, payload);
  if (response.statusCode !== 200) throw await httpError(response, target, model);

  let buffer = "";
  let content = "";
  let thinkingChars = 0;
  let checked = 0;
  let last: ChatLine | undefined;
  const take = (line: string) => {
    if (!line.trim()) return;
    last = parseLine(line);
    content += last.message?.content ?? "";
    thinkingChars += last.message?.thinking?.length ?? 0;
  };

  for await (const chunk of readChunks(response, target)) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(take);
    if (content.length - checked >= LOOP_CHECK_EVERY) {
      checked = content.length;
      if (findRepetition(content)) {
        throw new ProviderError("degenerate", `${model} est parti en boucle de répétition ; génération interrompue.`, {
          raw: content,
        });
      }
    }
  }
  take(buffer);

  if (!content && thinkingChars) {
    throw new ProviderError(
      "degenerate",
      `${model} a continué à raisonner malgré think:false (${thinkingChars} caractères, aucune réponse) ; choisissez un autre modèle.`,
    );
  }
  if (last?.done_reason === "length") {
    throw new ProviderError(
      "degenerate",
      `${model} a atteint le plafond de ${limit} jetons sans terminer sa réponse (boucle probable).`,
      { raw: content },
    );
  }
  if (!last?.done) throw new ProviderError("provider", "Réponse d'Ollama incomplète.", { raw: content });
  if (!content) throw new ProviderError("invalid_output", "Ollama n'a rendu aucun contenu.", { raw: "" });
  return content;
}

async function extract(request: ExtractRequest): Promise<ExtractResult> {
  const started = performance.now();
  const model = request.model || DEFAULT_MODEL;
  const base = ollamaBaseUrl(request.baseUrl);
  const deadline = createDeadline(request, "Ollama");
  try {
    assertLocalName(model);
    const capabilities = await checkModel(base, model, deadline.signal);
    const target: Target = { url: parseUrl(`${base}/api/chat`), label: "Ollama", signal: deadline.signal };
    request.onStatus?.(`Ollama : génération avec ${model}.`);
    // L'échantillonnage reste celui du modèle : temperature 0 fait boucler gemma.
    const payload = {
      model,
      messages: [{ role: "user", content: request.prompt, images: [request.image.toString("base64")] }],
      format: request.schema,
      stream: true,
      options: { num_predict: NUM_PREDICT, num_ctx: NUM_CTX },
      ...(capabilities?.includes("thinking") ? { think: false } : {}),
    };
    const raw = await chat(target, payload, model);
    return { data: parseModelJson(raw), raw, model, durationMs: Math.round(performance.now() - started) };
  } catch (error) {
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

// Texte seul : ni image ni schéma. Mêmes vérifications que pour une page avant d'envoyer quoi que ce soit.
async function generateText(request: TextRequest): Promise<TextResult> {
  const started = performance.now();
  const model = request.model || DEFAULT_MODEL;
  const base = ollamaBaseUrl(request.baseUrl);
  const deadline = createDeadline(request, "Ollama");
  const sent = "le texte";
  try {
    assertLocalName(model, sent);
    const capabilities = await checkModel(base, model, deadline.signal, { vision: false, sent });
    // Au-delà du contexte, Ollama tronque la consigne sans le dire : le début du texte serait perdu.
    // Estimation prudente : un jeton par caractère de consigne.
    if (request.prompt.length + request.maxOutputTokens > NUM_CTX) {
      throw new ProviderError(
        "provider",
        `Texte trop long pour une seule transformation par un modèle local (contexte de ${NUM_CTX} jetons) : découpez le bloc ou choisissez un autre fournisseur.`,
      );
    }
    const target: Target = { url: parseUrl(`${base}/api/chat`), label: "Ollama", signal: deadline.signal };
    request.onStatus?.(`Ollama : génération avec ${model}.`);
    const payload = {
      model,
      messages: [{ role: "user", content: request.prompt }],
      stream: true,
      options: { num_predict: request.maxOutputTokens, num_ctx: NUM_CTX },
      ...(capabilities?.includes("thinking") ? { think: false } : {}),
    };
    const text = finishText(await chat(target, payload, model, request.maxOutputTokens), "Ollama");
    return { text, model, durationMs: Math.round(performance.now() - started) };
  } catch (error) {
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

export const ollamaProvider: Provider = { id: "ollama", local: true, defaultModel: DEFAULT_MODEL, extract, generateText };
