import { createCloudProvider } from "./cloud.ts";
import { catalogItems } from "./cloud.ts";
import type { CatalogSpec, CloudOptions } from "./cloud.ts";
import { isObject } from "../shared/guards.ts";
import { ProviderError } from "./common.ts";
import { toGeminiSchema } from "./schema.ts";
import { REASONING_MARGIN } from "./text.ts";
import type { Provider } from "../types.ts";

const LABEL = "Gemini";
// Variable dédiée : le nom générique du fournisseur n'est jamais lu.
const KEY_VARIABLE = "VISION_GEMINI_API_KEY";
const BASE_URL = "https://generativelanguage.googleapis.com";
const MODELS_PATH = "/v1beta/models";

// models.list : aucun champ ne dit si un modèle lit des images ; seuls ceux qui ne proposent pas
// generateContent (plongements, réponses attribuées) sont écartés.
// Motif de l'extension Chrome : modèles qui proposent generateContent sans lire de document.
const NOT_VISION = /embedding|aqa|imagen|veo|tts|learnlm|gemma/i;

export const geminiCatalog: CatalogSpec = {
  id: "gemini",
  label: LABEL,
  keyVariable: KEY_VARIABLE,
  baseUrl: BASE_URL,
  path: MODELS_PATH,
  headers: (key) => ({ "x-goog-api-key": key }),
  parse(body) {
    const items = isObject(body) ? catalogItems(body.models, "name") : null;
    if (!items) return null;
    const models = items
      .filter((item) => !Array.isArray(item.supportedGenerationMethods) || item.supportedGenerationMethods.includes("generateContent"))
      .map((item) => ({ id: String(item.name).replace(/^models\//, ""), vision: true, thinking: item.thinking === true }))
      .filter((model) => !NOT_VISION.test(model.id));
    const next = isObject(body) && typeof body.nextPageToken === "string" && body.nextPageToken ? body.nextPageToken : undefined;
    return { models, nextPath: next ? `${MODELS_PATH}?pageToken=${encodeURIComponent(next)}` : undefined };
  },
};

export function createGeminiProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "gemini",
      label: LABEL,
      defaultModel: "gemini-2.5-flash",
      keyVariable: KEY_VARIABLE,
      baseUrl: BASE_URL,
      call: (request, model, key) => {
        const contents = [
          {
            parts: [
              { text: request.prompt },
              { inline_data: { mime_type: request.mime, data: request.image.toString("base64") } },
            ],
          },
        ];
        const json = { responseMimeType: "application/json" };
        const free = { contents, generationConfig: json };
        return {
          path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          // En en-tête plutôt que dans l'adresse, qui finit dans les journaux.
          headers: { "x-goog-api-key": key },
          // Schéma imposé sauf demande contraire : la sortie contrainte peut faire négliger des règles fines de la consigne.
          body: request.enforceSchema === false
            ? free
            : { contents, generationConfig: { ...json, responseJsonSchema: toGeminiSchema(request.schema) } },
          // Certains modèles refusent le schéma ; la réponse est validée ensuite de toute façon.
          withoutSchema: free,
        };
      },
      // Texte seul. Le plafond porte une marge : les jetons de réflexion y sont tenus pour comptés.
      textCall: (request, model, key) => ({
        path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        headers: { "x-goog-api-key": key },
        body: {
          contents: [{ parts: [{ text: request.prompt }] }],
          generationConfig: { maxOutputTokens: request.maxOutputTokens + REASONING_MARGIN },
        },
      }),
      read(response) {
        const candidate = response.candidates?.[0];
        if (!candidate) {
          const reason = response.promptFeedback?.blockReason ?? "aucune proposition";
          throw new ProviderError("provider", `Gemini n'a pas traité la page (${reason}).`);
        }
        const parts: { text?: string; thought?: boolean }[] = candidate.content?.parts ?? [];
        const text = parts.filter((part) => !part.thought).map((part) => part.text ?? "").join("");
        const finish: string | undefined = candidate.finishReason;
        return { text, truncated: finish && finish !== "STOP" ? finish : undefined };
      },
    },
    options,
  );
}

export const geminiProvider = createGeminiProvider();
