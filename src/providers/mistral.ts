// Mistral : annotation de document avec les modèles OCR, complétion multimodale avec les autres.
import { createCloudProvider } from "./cloud.ts";
import { catalogItems } from "./cloud.ts";
import type { CatalogSpec, CloudOptions } from "./cloud.ts";
import { isObject } from "../shared/guards.ts";
import { ProviderError } from "./common.ts";
import { unwrap, wrapRoot, wrappedPrompt } from "./schema.ts";
import type { Provider } from "../types.ts";

const LABEL = "Mistral";
// Variable dédiée : le nom générique du fournisseur n'est jamais lu.
const KEY_VARIABLE = "VISION_MISTRAL_API_KEY";
const BASE_URL = "https://api.mistral.ai";

// GET /v1/models décrit les capacités : sont gardés les modèles de vision et ceux d'OCR (lus par
// /v1/ocr). Une carte sans capacités est gardée, vision tenue pour vraie.
export const mistralCatalog: CatalogSpec = {
  id: "mistral",
  label: LABEL,
  keyVariable: KEY_VARIABLE,
  baseUrl: BASE_URL,
  path: "/v1/models",
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  parse(body) {
    // La documentation montre tantôt { data: [...] }, tantôt un tableau nu.
    const items = catalogItems(isObject(body) ? body.data : body, "id");
    if (!items) return null;
    const models = items
      .filter((item) => item.archived !== true)
      // Le nom en « ocr » vaut aussi : c'est la règle de l'extension, pour les cartes qui ne déclarent pas la capacité.
      .filter((item) => !isObject(item.capabilities) || item.capabilities.vision === true || item.capabilities.ocr === true || /ocr/i.test(String(item.id)))
      .map((item) => ({
        id: String(item.id),
        vision: true,
        thinking: isObject(item.capabilities) && item.capabilities.reasoning === true,
      }));
    return { models };
  },
};

export function createMistralProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "mistral",
      label: LABEL,
      defaultModel: "mistral-ocr-latest",
      keyVariable: KEY_VARIABLE,
      baseUrl: BASE_URL,
      call: (request, model, key) => {
        const headers = { authorization: `Bearer ${key}` };
        const prompt = wrappedPrompt(request.prompt, request.schema);
        const image = `data:${request.mime};base64,${request.image.toString("base64")}`;
        const format = { type: "json_schema", json_schema: { name: "extraction", schema: wrapRoot(request.schema) } };
        const finish = (data: unknown, raw: string) => unwrap(data, raw, request.schema);

        if (/ocr/i.test(model)) {
          return {
            path: "/v1/ocr",
            headers,
            finish,
            body: {
              model,
              document: { type: "image_url", image_url: image },
              include_image_base64: false,
              document_annotation_format: format,
              document_annotation_prompt: prompt,
            },
          };
        }
        return {
          path: "/v1/chat/completions",
          headers,
          finish,
          body: {
            model,
            response_format: format,
            messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: image }] }],
          },
        };
      },
      // Texte seul : complétion de conversation. Un modèle d'OCR ne lit que des documents.
      textCall: (request, model, key) => {
        if (/ocr/i.test(model)) {
          throw new ProviderError("provider", `Mistral : « ${model} » est un modèle d'OCR, qui ne transforme pas de texte. Choisissez un modèle de conversation.`);
        }
        return {
          path: "/v1/chat/completions",
          headers: { authorization: `Bearer ${key}` },
          body: { model, max_tokens: request.maxOutputTokens, messages: [{ role: "user", content: request.prompt }] },
        };
      },
      read(response) {
        const annotation = response.document_annotation;
        if (annotation) return { text: typeof annotation === "string" ? annotation : JSON.stringify(annotation) };
        const choice = response.choices?.[0];
        const content = choice?.message?.content;
        const text = Array.isArray(content) ? content.map((part) => part.text ?? "").join("") : content;
        // Tout autre motif que « stop » (length, model_length, error) laisse la réponse inachevée.
        const reason: string | undefined = choice?.finish_reason;
        const unfinished = reason === "length" ? "plafond de sortie atteint" : reason;
        return { text, truncated: reason && reason !== "stop" ? unfinished : undefined };
      },
    },
    options,
  );
}

export const mistralProvider = createMistralProvider();
