import { createCloudProvider } from "./cloud.ts";
import type { CloudOptions } from "./cloud.ts";
import { ProviderError } from "./common.ts";
import { toGeminiSchema } from "./schema.ts";
import type { Provider } from "../types.ts";

export function createGeminiProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "gemini",
      label: "Gemini",
      defaultModel: "gemini-2.5-flash",
      keyVariable: "GEMINI_API_KEY",
      baseUrl: "https://generativelanguage.googleapis.com",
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
        return {
          path: `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          // En en-tête plutôt que dans l'adresse, qui finit dans les journaux.
          headers: { "x-goog-api-key": key },
          body: { contents, generationConfig: { ...json, responseJsonSchema: toGeminiSchema(request.schema) } },
          // Certains modèles refusent le schéma ; la réponse est validée ensuite de toute façon.
          withoutSchema: { contents, generationConfig: json },
        };
      },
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
