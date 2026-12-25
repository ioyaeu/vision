// Lecture en flux du JSONL de l'extension : une image et la fiche relue par ligne.
import { isObject } from "../shared/guards.ts";
import { createReadStream } from "node:fs";

export type RejectCode =
  | "invalid_json" | "invalid_shape" | "missing_image" | "missing_reference" | "invalid_reference";
export type Person = Record<string, unknown>;
export interface ReferencePage { base64: string; mime: string; persons: Person[] }
export type ParsedLine = { ok: true; page: ReferencePage } | { ok: false; code: RejectCode };

// Découpe sur « \n » seulement : readline couperait aussi sur U+2028, licite dans une chaîne JSON.
export async function* readLines(path: string): AsyncGenerator<{ line: number; text: string }> {
  let parts: string[] = [];
  let line = 0;
  const emit = () => {
    let text = parts.join("");
    parts = [];
    if (++line === 1) text = text.replace(/^\uFEFF/, "");
    return { line, text };
  };
  for await (const chunk of createReadStream(path, { encoding: "utf8" }) as AsyncIterable<string>) {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      parts.push(chunk.slice(start, end));
      yield emit();
      start = end + 1;
    }
    if (start < chunk.length) parts.push(chunk.slice(start));
  }
  if (parts.length > 0) yield emit();
}

function findImage(messages: unknown[]): { mime: string; base64: string } | null {
  for (const message of messages) {
    if (!isObject(message) || message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isObject(part) || part.type !== "image_url" || !isObject(part.image_url)) continue;
      const url = part.image_url.url;
      const match = typeof url === "string" ? /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
      if (match) return { mime: match[1]!, base64: match[2]! };
    }
  }
  return null;
}

export function parseLine(text: string): ParsedLine {
  const reject = (code: RejectCode): ParsedLine => ({ ok: false, code });
  let entry: unknown;
  try {
    entry = JSON.parse(text);
  } catch {
    return reject("invalid_json");
  }
  if (!isObject(entry) || !Array.isArray(entry.messages)) return reject("invalid_shape");

  const image = findImage(entry.messages);
  if (!image) return reject("missing_image");

  const answer: unknown = entry.messages.findLast((m: unknown) => isObject(m) && m.role === "assistant");
  if (!isObject(answer) || typeof answer.content !== "string") return reject("missing_reference");

  let reference: unknown;
  try {
    reference = JSON.parse(answer.content);
  } catch {
    return reject("invalid_reference");
  }
  const persons = Array.isArray(reference) ? reference : [reference];
  if (!persons.every(isObject)) return reject("invalid_reference");

  return { ok: true, page: { ...image, persons } };
}
