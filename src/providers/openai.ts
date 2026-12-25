import { createCloudProvider } from "./cloud.ts";
import type { CloudOptions } from "./cloud.ts";
import { ProviderError, abbreviate } from "./common.ts";
import { dropAddedNulls, toStrictSchema, unwrap, wrapRoot, wrappedPrompt } from "./schema.ts";
import type { Provider } from "../types.ts";

// Plafond de l'extension.
const MAX_OUTPUT_TOKENS = 4096;

export function createOpenAIProvider(options: CloudOptions = {}): Provider {
  return createCloudProvider(
    {
      id: "openai",
      label: "OpenAI",
      defaultModel: "gpt-5.4",
      keyVariable: "OPENAI_API_KEY",
      baseUrl: "https://api.openai.com",
      call: (request, model, key) => ({
        path: "/v1/responses",
        headers: { authorization: `Bearer ${key}` },
        body: {
          model,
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
