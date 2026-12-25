// Mistral : annotation de document avec les modèles OCR, complétion multimodale avec les autres.
import { createCloudProvider } from "./cloud.ts";
import type { CloudOptions } from "./cloud.ts";
import { unwrap, wrapRoot, wrappedPrompt } from "./schema.ts";
import type { Provider } from "../types.ts";

export function createMistralProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "mistral",
      label: "Mistral",
      defaultModel: "mistral-ocr-latest",
      keyVariable: "MISTRAL_API_KEY",
      baseUrl: "https://api.mistral.ai",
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
