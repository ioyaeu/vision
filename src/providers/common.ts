// Éléments communs aux fournisseurs : erreur, délai et annulation, lecture du JSON, adresse de base.
import type { ExtractRequest, ProviderErrorCode } from "../types.ts";

export class ProviderError extends Error {
  code: ProviderErrorCode;
  raw?: string;
  retryable: boolean;

  constructor(code: ProviderErrorCode, message: string, details: { raw?: string; retryable?: boolean } = {}) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.retryable = details.retryable ?? false;
    if (details.raw !== undefined) this.raw = details.raw;
  }
}

const MAX_TIMER_MS = 2 ** 31 - 1;
const MAX_DETAIL_CHARS = 300;

// Un texte venu d'un serveur est abrégé avant d'être repris dans un message.
export const abbreviate = (text: string): string => text.slice(0, MAX_DETAIL_CHARS);

// Un seul signal pour le délai du travail et l'annulation ; sa raison est l'erreur à lever.
export function createDeadline(request: Pick<ExtractRequest, "timeoutMs" | "signal">, label: string): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const cancel = () => controller.abort(new ProviderError("aborted", "Appel annulé."));
  let timer: NodeJS.Timeout | undefined;

  if (request.signal?.aborted) {
    cancel();
  } else {
    request.signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => {
      const seconds = Math.round(request.timeoutMs / 1000);
      controller.abort(new ProviderError("timeout", `Délai dépassé : ${label} n'a pas terminé en ${seconds} s.`));
    }, Math.min(request.timeoutMs, MAX_TIMER_MS));
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", cancel);
    },
  };
}

export function parseModelJson(text: string): unknown {
  let cleaned = text.trim().replace(/^```(?:json)?\s*/i, "");
  // Sans expression régulière : « \s*```$ » est quadratique sur une longue suite de blancs.
  if (cleaned.endsWith("```")) cleaned = cleaned.slice(0, -3).trimEnd();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new ProviderError("invalid_output", "La réponse du modèle n'est pas un JSON valide.", { raw: text });
  }
}

export function endpoint(baseUrl: string | undefined, fallback: string): string {
  const base = (baseUrl ?? "").trim().replace(/\/+$/, "") || fallback;
  return base.includes("://") ? base : `http://${base}`;
}

export function parseUrl(url: string): URL {
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    // L'adresse n'est pas citée : elle peut porter des identifiants.
    throw new ProviderError("unreachable", "Adresse de serveur invalide.");
  }
  return parsed;
}
