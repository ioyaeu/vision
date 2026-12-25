import { createCloudProvider } from "./cloud.ts";
import { catalogItems } from "./cloud.ts";
import type { CatalogSpec, CloudOptions } from "./cloud.ts";
import { isObject } from "../shared/guards.ts";
import { ProviderError, abbreviate } from "./common.ts";
import { dropAddedNulls, toStrictSchema, unwrap, wrapRoot, wrappedPrompt } from "./schema.ts";
import { REASONING_MARGIN } from "./text.ts";
import type { Provider } from "../types.ts";

// Plafond de l'extension.
const MAX_OUTPUT_TOKENS = 4096;

const LABEL = "OpenAI";
// Variable dédiée : le nom générique du fournisseur n'est jamais lu.
const KEY_VARIABLE = "VISION_OPENAI_API_KEY";
const BASE_URL = "https://api.openai.com";

// GET /v1/models ne décrit aucune capacité (id, created, owned_by) : les modèles de conversation
// sont reconnus à leur nom, avec les motifs éprouvés de l'extension Chrome.
const CHAT_MODEL = /^(gpt-|o1|o3|o4|chatgpt-)/i;
const NOT_VISION = /embedding|moderation|tts|whisper|audio|realtime|transcribe|image|dall-e|sora|search|davinci|babbage|instruct/i;
export const openaiCatalog: CatalogSpec = {
  id: "openai",
  label: LABEL,
  keyVariable: KEY_VARIABLE,
  baseUrl: BASE_URL,
  path: "/v1/models",
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  parse(body) {
    const items = isObject(body) ? catalogItems(body.data, "id") : null;
    return items && {
      models: items
        .map((item) => String(item.id))
        .filter((id) => CHAT_MODEL.test(id) && !NOT_VISION.test(id))
        .map((id) => ({ id, vision: true, thinking: false })),
    };
  },
};

export function createOpenAIProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "openai",
      label: LABEL,
      defaultModel: "gpt-5.4",
      keyVariable: KEY_VARIABLE,
      baseUrl: BASE_URL,
      call: (request, model, key) => ({
        path: "/v1/responses",
        headers: { authorization: `Bearer ${key}` },
        body: {
          model,
          // Rien n'est gardé chez le fournisseur : sans cela, l'API « responses » conserve demande et réponse.
          store: false,
          max_output_tokens: MAX_OUTPUT_TOKENS,
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: wrappedPrompt(request.prompt, request.schema) },
                { type: "input_image", image_url: `data:${request.mime};base64,${request.image.toString("base64")}` },
              ],
            },
          ],
          text: {
            format: {
              type: "json_schema",
              name: "extraction",
              strict: true,
              schema: toStrictSchema(wrapRoot(request.schema)),
            },
          },
        },
        finish: (data, raw) => dropAddedNulls(unwrap(data, raw, request.schema), request.schema),
      }),
      // Texte seul, sans format de sortie. Les jetons de raisonnement comptent dans le plafond : marge ajoutée.
      textCall: (request, model, key) => ({
        path: "/v1/responses",
        headers: { authorization: `Bearer ${key}` },
        body: {
          model,
          store: false,
          max_output_tokens: request.maxOutputTokens + REASONING_MARGIN,
          input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }] }],
        },
      }),
      read(response) {
        if (response.status === "failed") {
          const reason = abbreviate(String(response.error?.message ?? "motif inconnu"));
          throw new ProviderError("provider", `OpenAI n'a pas pu traiter la page : ${reason}`);
        }
        // Les modèles à raisonnement placent un élément « reasoning » avant le message.
        const content: { type?: string; text?: string; refusal?: string }[] = (response.output ?? [])
          .flatMap((item: any) => (item?.type === "message" ? item.content ?? [] : []));
        const refusal = content.find((part) => part.type === "refusal");
        if (refusal) throw new ProviderError("provider", `OpenAI a refusé la demande : ${abbreviate(String(refusal.refusal))}`);
        const text = content.filter((part) => part.type === "output_text").map((part) => part.text ?? "").join("");
        const truncated = response.status === "incomplete"
          ? response.incomplete_details?.reason ?? "motif inconnu"
          : undefined;
        return { text, truncated };
      },
      exhausted: (body) => body.includes("insufficient_quota"),
    },
    options,
  );
}

export const openaiProvider = createOpenAIProvider();
