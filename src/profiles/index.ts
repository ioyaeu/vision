// Chargement des profils (profiles/<id>/), rendu de la consigne et validation par le schéma du profil.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import type { JsonSchema, Profile, PromptContext, Validation } from "../types.ts";
import { MAX_TAIL_CHARS, isEmpty, textFieldError } from "./context.ts";

export { DEFAULT_TAIL_CHARS, MAX_TAIL_CHARS, pageContext, textTail } from "./context.ts";
export type { PageContext, PreviousPage } from "./context.ts";

// {{#nom}} ... {{/nom}} : bloc supprimé quand la variable est vide. {{nom}} : valeur en JSON.
// Les blocs ne s'imbriquent pas. Les valeurs insérées ne sont jamais relues comme gabarit.
const SECTION = /\{\{#(existing|previous|previous_tail)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g;
const VARIABLE = /\{\{(existing|previous|previous_tail)\}\}/g;
const TAG = /\{\{\s*[#/]?\s*\w+\s*\}\}/;

const MANIFEST_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    version: { type: "string", minLength: 1 },
    settings: {
      type: "object",
      properties: {
        provider: { type: "string" },
        model: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1 },
        // Contexte de la page précédente : données et fin du texte (0 caractère : pas de fin de texte).
        context: {
          type: "object",
          properties: {
            previous: { type: "boolean" },
            tailChars: { type: "integer", minimum: 0, maximum: MAX_TAIL_CHARS },
          },
          additionalProperties: false,
        },
        // Champ de texte du schéma dont la fin est rappelée à la page suivante.
        textField: { type: "string", minLength: 1 },
        // Fournisseurs auxquels le schéma n'est pas imposé : il reste décrit par la consigne, la réponse est validée ensuite.
        freeOutput: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
      },
      additionalProperties: false,
    },
  },
  required: ["version"],
  additionalProperties: false,
};

// labels.json : { "<langue>": { "<champ>": { "label": "…", "help": "…" } } }
const LABELS_SCHEMA: JsonSchema = {
  type: "object",
  additionalProperties: {
    type: "object",
    additionalProperties: {
      type: "object",
      properties: { label: { type: "string" }, help: { type: "string" } },
    },
  },
};

const validators = new WeakMap<JsonSchema, ValidateFunction>();

function compile(schema: JsonSchema): ValidateFunction {
  let validate = validators.get(schema);
  if (!validate) {
    // Une instance par schéma : deux profils peuvent porter le même $id.
    // « format » n'est qu'une annotation en 2020-12 : sans validateFormats, Ajv refuserait le schéma.
    validate = new Ajv2020({ allErrors: true, allowUnionTypes: true, validateFormats: false }).compile(schema);
    validators.set(schema, validate);
  }
  return validate;
}

// Nomme le champ fautif sans jamais reprendre sa valeur (données personnelles).
function describeError({ instancePath, message, params }: ErrorObject): string {
  const path = instancePath || "/";
  const unknownField = params.additionalProperty ?? params.unevaluatedProperty;
  if (unknownField !== undefined) return `${path} : champ inconnu « ${unknownField} »`;
  if (params.missingProperty !== undefined) return `${path} : champ manquant « ${params.missingProperty} »`;
  return `${path} : ${message}`;
}

// Chaînes sans espaces de bord, vide = null. Ne modifie pas l'entrée.
function normalize(value: unknown): unknown {
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== "object") return value;
  // fromEntries garde une clé "__proto__" comme champ ordinaire, donc refusable.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalize(item)]));
}

function check(schema: JsonSchema, data: unknown): string[] {
  const validate = compile(schema);
  return validate(data) ? [] : (validate.errors ?? []).map(describeError);
}

function loadProfile(dir: string, id: string): Profile {
  let file = "";
  const read = (name: string) => readFileSync(join(dir, id, (file = name)), "utf8");
  try {
    const schema = JSON.parse(read("schema.json"));
    if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
      throw new Error("le schéma doit être un objet JSON");
    }
    compile(schema);

    const prompt = read("prompt.md");
    if (!prompt.trim()) throw new Error("consigne vide");
    const unknownTag = prompt.replace(SECTION, "$2").replace(VARIABLE, "").match(TAG);
    if (unknownTag) throw new Error(`balise inconnue ou non fermée : ${unknownTag[0]}`);

    const manifest = JSON.parse(read("profile.json"));
    const errors = check(MANIFEST_SCHEMA, manifest);
    if (errors.length > 0) throw new Error(errors.join(" ; "));
    const { textField } = manifest.settings ?? {};
    const fieldError = textField === undefined ? undefined : textFieldError(schema, textField);
    if (fieldError) throw new Error(fieldError);

    // Libellés facultatifs des champs, par langue, pour l'interface de relecture.
    let labels = {};
    if (existsSync(join(dir, id, "labels.json"))) {
      labels = JSON.parse(read("labels.json"));
      const labelErrors = check(LABELS_SCHEMA, labels);
      if (labelErrors.length > 0) throw new Error(labelErrors.join(" ; "));
    }

    return { id, version: manifest.version, schema, prompt, settings: manifest.settings ?? {}, labels };
  } catch (error) {
    throw new Error(`Profil « ${id} » : ${file} : ${(error as Error).message}`, { cause: error });
  }
}

export function loadProfiles(dir: string): Map<string, Profile> {
  const ids = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
  return new Map(ids.map((id) => [id, loadProfile(dir, id)]));
}

export function renderPrompt(profile: Profile, ctx: PromptContext = {}): string {
  return profile.prompt
    .replace(SECTION, (_, name: keyof PromptContext, body: string) => (isEmpty(ctx[name]) ? "" : body))
    .replace(VARIABLE, (_, name: keyof PromptContext) => (isEmpty(ctx[name]) ? "" : JSON.stringify(ctx[name])));
}

export function validateData(profile: Profile, data: unknown): Validation {
  const normalized = normalize(data);
  const errors = check(profile.schema, normalized);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, data: normalized };
}
