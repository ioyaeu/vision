// Appels HTTP par node:http : le fetch de Node abandonne après 300 s sans en-têtes de réponse,
// ici seuls le délai du travail et l'annulation interrompent l'appel.
import http from "node:http";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { ProviderError, abbreviate } from "./common.ts";

const SEND_CHUNK_BYTES = 64 * 1024;
// Une réponse légitime reste sous 1 Mo : au-delà, le serveur est défaillant ou ce n'est pas le bon.
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

export interface Target {
  url: URL;
  label: string;
  signal: AbortSignal;
}

function lost({ url, label }: Target, code?: string): ProviderError {
  const reason = code ?? "connexion interrompue";
  return new ProviderError("unreachable", `Impossible de joindre ${label} à ${url.origin} (${reason}).`, {
    retryable: true,
  });
}

// Lecture sans corps (catalogue de modèles, version) : même transport et mêmes erreurs que postJson.
export function getJson(target: Target, headers: Record<string, string> = {}): Promise<IncomingMessage> {
  const { url, signal } = target;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const transport = url.protocol === "https:" ? https : http;
    const outgoing = transport.request(url, { method: "GET", agent: false, signal, headers }, (response) => {
      response.on("error", () => {}); // relevée à la lecture
      resolve(response);
    });
    outgoing.on("error", (error: NodeJS.ErrnoException) => reject(signal.aborted ? signal.reason : lost(target, error.code)));
    outgoing.end();
  });
}

export function postJson(target: Target, body: unknown, headers: Record<string, string> = {}): Promise<IncomingMessage> {
  const { url, signal } = target;
  const payload = Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const transport = url.protocol === "https:" ? https : http;
    let refused = false;
    const outgoing = transport.request(
      url,
      {
        method: "POST",
        agent: false, // connexion neuve, sans délai d'inactivité hérité
        signal,
        headers: { ...headers, "content-type": "application/json", "content-length": payload.length },
      },
      (response) => {
        refused = (response.statusCode ?? 0) >= 400;
        response.on("error", () => {}); // relevée à la lecture
        response.on("close", () => {
          if (!outgoing.writableEnded) outgoing.destroy();
        });
        resolve(response);
      },
    );
    outgoing.on("socket", (socket) => socket.setKeepAlive(true, 60_000));
    outgoing.on("error", (error: NodeJS.ErrnoException) => reject(signal.aborted ? signal.reason : lost(target, error.code)));
    // Envoi par blocs : un refus arrivé avant la fin (clé, image trop grosse) est ainsi lu avant que
    // l'écriture suivante n'échoue sur la connexion que le serveur ferme. Le reste n'est pas envoyé.
    let sent = 0;
    const sendNext = () => {
      if (refused || outgoing.destroyed) return;
      if (sent >= payload.length) return void outgoing.end();
      const chunk = payload.subarray(sent, (sent += SEND_CHUNK_BYTES));
      outgoing.write(chunk, (error) => {
        if (!error) setImmediate(sendNext);
      });
    };
    sendNext();
  });
}

// Morceaux de la réponse ; abandonner l'itération ferme la connexion.
export async function* readChunks(response: IncomingMessage, target: Target): AsyncGenerator<string> {
  response.setEncoding("utf8");
  let received = 0;
  try {
    for await (const chunk of response) {
      received += Buffer.byteLength(chunk as string);
      if (received > MAX_RESPONSE_BYTES) break; // abandonner l'itération ferme la connexion
      yield chunk as string;
    }
  } catch {
    throw target.signal.aborted ? target.signal.reason : lost(target);
  }
  if (target.signal.aborted) throw target.signal.reason;
  if (received > MAX_RESPONSE_BYTES) {
    const limit = MAX_RESPONSE_BYTES / 1024 / 1024;
    throw new ProviderError("provider", `${target.label} à ${target.url.origin} : réponse trop volumineuse (plus de ${limit} Mo).`);
  }
  if (!response.complete) throw lost(target);
}

export async function readText(response: IncomingMessage, target: Target): Promise<string> {
  let text = "";
  for await (const chunk of readChunks(response, target)) text += chunk;
  return text;
}

// Message d'erreur porté par le corps d'une réponse, abrégé.
export function errorDetail(body: string): string {
  let detail: unknown = body;
  try {
    const parsed = JSON.parse(body);
    detail = parsed?.error?.message ?? parsed?.error ?? parsed?.message ?? parsed?.detail ?? body;
  } catch {
    // corps non JSON : repris tel quel
  }
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  return abbreviate(text);
}
