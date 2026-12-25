import { geminiProvider } from "./gemini.ts";
import { mistralProvider } from "./mistral.ts";
import { ollamaOcrProvider } from "./ollama-ocr.ts";
import { ollamaProvider } from "./ollama.ts";
import { openaiProvider } from "./openai.ts";
import type { Provider } from "../types.ts";

export { ProviderError } from "./common.ts";

export const DEFAULT_PROVIDER = "ollama";

const PROVIDERS: readonly Provider[] = [ollamaProvider, ollamaOcrProvider, geminiProvider, openaiProvider, mistralProvider];

export function listProviders(): Provider[] {
  return [...PROVIDERS];
}

export function getProvider(id: string): Provider {
  const provider = PROVIDERS.find((candidate) => candidate.id === id);
  if (!provider) {
    throw new Error(`Fournisseur inconnu : « ${id} » (disponibles : ${PROVIDERS.map((p) => p.id).join(", ")}).`);
  }
  return provider;
}
