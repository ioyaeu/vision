// Double passe locale : un modèle « lecteur » transcrit la page, un modèle « interprète » range la
// transcription dans le schéma. Modèle demandé : « lecteur+interprète », avec « +image » pour que
// l'interprète reçoive aussi la page. « + » ne figure dans aucun nom de modèle Ollama.
import { APPLE_VISION, readWithAppleVision } from "./apple-vision.ts";
import { ProviderError, createDeadline, parseModelJson, parseUrl } from "./common.ts";
import { SCREEN_AI, readWithScreenAi } from "./screen-ai.ts";
import type { Target } from "./http.ts";
import { createFence } from "../shared/fence.ts";
import { splitModel } from "../shared/passes.ts";
import type { Passes } from "../shared/passes.ts";
import { NUM_CTX, NUM_PREDICT, assertLocalName, chat, checkModel, ollamaBaseUrl } from "./ollama.ts";
import type { ExtractRequest, ExtractResult, Provider } from "../types.ts";

const DEFAULT_MODEL = "qwen3-vl:4b-instruct+bonsai-2:9b";
const MIN_READABLE_WORDS = 3;
// Ollama décharge un modèle après 5 minutes sans appel : sur processeur, l'autre passe peut durer
// davantage, et le premier serait rechargé à chaque page.
const KEEP_ALIVE = "30m";

// Lecteurs qui ne sont pas des modèles Ollama : la page est lue sur le poste, hors d'Ollama.
const SYSTEM_READERS: Record<string, (image: Buffer, signal: AbortSignal) => Promise<string>> = {
  [APPLE_VISION]: readWithAppleVision,
  [SCREEN_AI]: readWithScreenAi,
};

// Consignes reprises de l'extension Chrome (src/providers/ollama-ocr.js).
const TRANSCRIBE =
  "Transcribe all the text in this document exactly as written, preserving the line breaks. Output the text only.";
const TEXT_ONLY = "No image is attached: work exclusively from the transcription above.";
const WITH_IMAGE =
  "The document image is attached as well. The transcription is reliable for TYPED and PRINTED text: trust it there. It is UNRELIABLE for HANDWRITING (names, dates, places, addresses, card numbers written by hand often come out garbled): for every handwritten field, read the image yourself, letter by letter, and prefer your own reading over the transcription. Also use the image for layout, stamps and signatures.";

// Les modèles d'OCR ne suivent que leur propre consigne.
const readingPrompt = (model: string) => (/deepseek-ocr/i.test(model) ? "Free OCR." : TRANSCRIBE);

const structuringPrompt = (prompt: string, transcription: string, withImage: boolean) => `${prompt}

OCR TRANSCRIPTION OF THE DOCUMENT (produced by a dedicated OCR model from the page image; authoritative for typed and printed text).
${createFence()(transcription)}
${withImage ? WITH_IMAGE : TEXT_ONLY}`;

function parseModels(model: string): Passes {
  const passes = splitModel(model);
  if (!passes) {
    throw new ProviderError("provider", `Modèle « ${model} » : « lecteur+interprète » ou « lecteur+interprète+image » est attendu.`);
  }
  return passes;
}

/** Au-delà, une transcription n'est plus celle d'une page : elle est tronquée avant tout traitement. */
export const MAX_TRANSCRIPTION_CHARS = 100_000;

// Des balises ou des numéros seuls ne donnent rien à interpréter. Le motif des balises exclut « < » :
// une suite de « < » sans « > » se parcourt une seule fois (durée linéaire).
export const readableWords = (text: string) =>
  text.replace(/<[^<>]*>/g, " ").split(/\s+/).filter((word) => /\p{L}{2,}/u.test(word)).length;

async function extract(request: ExtractRequest): Promise<ExtractResult> {
  const started = performance.now();
  const model = request.model || DEFAULT_MODEL;
  const { reader, interpreter, withImage } = parseModels(model);
  const base = ollamaBaseUrl(request.baseUrl);
  const deadline = createDeadline(request, "Ollama");
  try {
    const systemReader = Object.hasOwn(SYSTEM_READERS, reader) ? SYSTEM_READERS[reader] : undefined;
    if (!systemReader) assertLocalName(reader);
    assertLocalName(interpreter);
    // Les deux modèles sont vérifiés avant tout envoi et avant une lecture qui serait perdue.
    const readerCapabilities = systemReader ? null : await checkModel(base, reader, deadline.signal);
    const interpreterCapabilities = await checkModel(base, interpreter, deadline.signal, { vision: withImage });
    const target: Target = { url: parseUrl(`${base}/api/chat`), label: "Ollama", signal: deadline.signal };
    const image = request.image.toString("base64");
    const ask = (name: string, capabilities: string[] | null, message: object, format?: object) =>
      chat(target, {
        model: name,
        messages: [{ role: "user", ...message }],
        ...(format ? { format } : {}),
        stream: true,
        keep_alive: KEEP_ALIVE,
        options: { num_predict: NUM_PREDICT, num_ctx: NUM_CTX },
        ...(capabilities?.includes("thinking") ? { think: false } : {}),
      }, name);

    request.onStatus?.(`Lecture avec ${reader}.`);
    const transcription = (systemReader
      ? await systemReader(request.image, deadline.signal)
      : await ask(reader, readerCapabilities, { content: readingPrompt(reader), images: [image] })
    ).slice(0, MAX_TRANSCRIPTION_CHARS).trim();
    if (readableWords(transcription) < MIN_READABLE_WORDS) {
      throw new ProviderError("invalid_output", `${reader} n'a rien transcrit de lisible sur cette page.`, { raw: transcription });
    }

    request.onStatus?.(`Ollama : interprétation avec ${interpreter}.`);
    // La transcription accompagne la réponse : elle dit si une erreur vient de la lecture.
    const trace = (answer: string) => JSON.stringify({ transcription, answer });
    try {
      const answer = await ask(interpreter, interpreterCapabilities, {
        content: structuringPrompt(request.prompt, transcription, withImage),
        ...(withImage ? { images: [image] } : {}),
      }, request.schema);
      return { data: parseModelJson(answer), raw: trace(answer), model, durationMs: Math.round(performance.now() - started) };
    } catch (error) {
      if (error instanceof ProviderError) error.raw = trace(error.raw ?? "");
      throw error;
    }
  } catch (error) {
    throw deadline.signal.aborted ? deadline.signal.reason : error;
  } finally {
    deadline.dispose();
  }
}

export const ollamaOcrProvider: Provider = { id: "ollama-ocr", local: true, defaultModel: DEFAULT_MODEL, doublePassOf: "ollama", extract };
