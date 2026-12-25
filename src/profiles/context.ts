// Contexte tiré de la page précédente d'un document : ses données et la fin de son texte.
import type { ExtractionContext, JsonSchema, Profile, PromptContext } from "../types.ts";

export const DEFAULT_TAIL_CHARS = 300;
export const MAX_TAIL_CHARS = 2000;

/** Ce que la base garde de la page précédente. `review` absent : aucune relecture. */
export interface PreviousPage { data: unknown; raw: string; review?: { data: unknown } }
export interface PageContext { prompt: PromptContext; trace: ExtractionContext }

const NO_CONTEXT: ExtractionContext = { data: null, tail: null };

export function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  return typeof value === "object" && Object.keys(value).length === 0;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Les `chars` derniers caractères du texte, espaces de fin retirés. Un caractère est ce qui s'affiche
 * comme tel : ni émoji ni lettre à diacritique combinant n'est coupé en deux.
 */
export function textTail(text: string, chars: number): string {
  const trimmed = text.trimEnd();
  if (chars <= 0) return "";
  // Un caractère compte au moins une unité UTF-16 : inutile de découper un texte déjà assez court.
  if (trimmed.length <= chars) return trimmed;
  const starts = [...graphemes.segment(trimmed)].map((segment) => segment.index);
  return starts.length <= chars ? trimmed : trimmed.slice(starts[starts.length - chars]);
}

/** Champs décrits par le schéma : ceux de l'objet, ou ceux des éléments quand le schéma est une liste. */
function schemaFields(schema: JsonSchema): Record<string, unknown> {
  const root = schema.type === "array" ? schema.items : schema;
  return isObject(root) && isObject(root.properties) ? root.properties : {};
}

/**
 * Message d'erreur si `field` n'est pas un champ du schéma, ou pas du type attendu (« string »,
 * « boolean » ; sans type attendu, tout champ du schéma convient), sinon undefined.
 */
export function fieldError(schema: JsonSchema, field: string, where: string, expected?: "string" | "boolean"): string | undefined {
  const fields = schemaFields(schema);
  if (!Object.hasOwn(fields, field)) return `${where} : champ inconnu du schéma « ${field} »`;
  if (expected === undefined) return undefined;
  const type = isObject(fields[field]) ? fields[field].type : undefined;
  const matches = type === expected || (Array.isArray(type) && type.includes(expected));
  const name = expected === "string" ? "de texte" : "booléen";
  return matches ? undefined : `${where} : « ${field} » n'est pas un champ ${name} du schéma`;
}

/** Message d'erreur si `field` n'est pas un champ de texte du schéma, sinon undefined. */
export const textFieldError = (schema: JsonSchema, field: string): string | undefined =>
  fieldError(schema, field, "/settings/textField", "string");

/** Texte du champ ; dans une liste, celui du dernier élément où il n'est pas vide. */
function fieldText(data: unknown, field: string): string {
  const items = Array.isArray(data) ? data.toReversed() : [data];
  for (const item of items) {
    const value = isObject(item) && Object.hasOwn(item, field) ? item[field] : undefined;
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/** Transcription gardée par la double passe : la réponse brute est alors { transcription, answer }. */
function transcriptionOf(raw: string): string {
  if (!raw.startsWith("{")) return "";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || Object.keys(parsed).length !== 2) return "";
    return typeof parsed.transcription === "string" && typeof parsed.answer === "string" ? parsed.transcription : "";
  } catch {
    return "";
  }
}

/**
 * Contexte à joindre à la consigne d'une page, et sa provenance. Seul ce que la consigne emploie est
 * préparé et tracé ; la trace ne reprend aucune donnée de la page précédente.
 */
export function pageContext(profile: Profile | undefined, page: PreviousPage | undefined): PageContext {
  const { context = {}, textField } = profile?.settings ?? {};
  if (!profile || !page || context.previous === false) return { prompt: {}, trace: NO_CONTEXT };
  const uses = (name: keyof PromptContext) => profile.prompt.includes(`{{${name}}}`) || profile.prompt.includes(`{{#${name}}}`);
  const source = page.review ? "review" : "extraction";
  const data = page.review ? page.review.data : page.data;
  const prompt: PromptContext = {};
  const trace: ExtractionContext = { ...NO_CONTEXT };

  if (uses("previous") && !isEmpty(data)) {
    prompt.previous = data;
    trace.data = source;
  }
  const chars = context.tailChars ?? DEFAULT_TAIL_CHARS;
  if (uses("previous_tail") && chars > 0) {
    const fromField = textField === undefined ? "" : textTail(fieldText(data, textField), chars);
    const tail = fromField || textTail(transcriptionOf(page.raw), chars);
    if (tail) {
      prompt.previous_tail = tail;
      trace.tail = fromField ? source : "transcription";
    }
  }
  return { prompt, trace };
}
