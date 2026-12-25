// Chargement des profils (profiles/<id>/), rendu de la consigne et validation par le schéma du profil.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import type { AssemblyRules, JsonSchema, Profile, ProfileTransform, PromptContext, Validation } from "../types.ts";
import type { Fence } from "../shared/fence.ts";
import { MAX_TAIL_CHARS, fieldError, isEmpty, textFieldError } from "./context.ts";

export { DEFAULT_TAIL_CHARS, MAX_TAIL_CHARS, pageContext, textTail } from "./context.ts";
export type { PageContext, PreviousPage } from "./context.ts";

// {{#nom}} ... {{/nom}} : bloc supprimé quand la variable est vide. {{nom}} : valeur en JSON.
// Les blocs ne s'imbriquent pas. Les valeurs insérées ne sont jamais relues comme gabarit.
const SECTION = /\{\{#(existing|previous|previous_tail)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g;
const VARIABLE = /\{\{(existing|previous|previous_tail)\}\}/g;
const TAG = /\{\{\s*[#/]?\s*\w+\s*\}\}/;
// Consigne d'une transformation : seule variable, le texte du bloc, inséré tel quel.
const TRANSFORM_TEXT = "{{text}}";
const MAX_JOINER_CHARS = 8;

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
    // Assemblage des segments de pages successives en blocs (src/assembly).
    assembly: {
      type: "object",
      properties: {
        textField: { type: "string", minLength: 1 },
        continuesField: { type: "string", minLength: 1 },
        continuesNextField: { type: "string", minLength: 1 },
        keyFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        headingFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true, minItems: 1 },
        closingFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        extraTextFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        joiner: { type: "string", maxLength: MAX_JOINER_CHARS },
      },
      required: ["textField", "continuesField", "keyFields"],
      additionalProperties: false,
    },
    // Transformations du texte d'un bloc ; `prompt` nomme un fichier .md du dossier du profil.
    transforms: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
          label: {
            type: "object",
            properties: { fr: { type: "string", minLength: 1 } },
            additionalProperties: { type: "string", minLength: 1 },
            required: ["fr"],
          },
          prompt: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\\.md$" },
          provider: { type: "string", minLength: 1 },
          model: { type: "string", minLength: 1 },
        },
        required: ["id", "label", "prompt"],
        additionalProperties: false,
      },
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
    const textError = textField === undefined ? undefined : textFieldError(schema, textField);
    if (textError) throw new Error(textError);

    const assembly: AssemblyRules | undefined = manifest.assembly;
    if (assembly) {
      const assemblyErrors = [
        fieldError(schema, assembly.textField, "/assembly/textField", "string"),
        fieldError(schema, assembly.continuesField, "/assembly/continuesField", "boolean"),
        ...(assembly.continuesNextField === undefined ? [] : [fieldError(schema, assembly.continuesNextField, "/assembly/continuesNextField", "boolean")]),
        ...assembly.keyFields.map((field) => fieldError(schema, field, "/assembly/keyFields")),
        ...(assembly.headingFields ?? []).map((field) => fieldError(schema, field, "/assembly/headingFields")),
        ...(assembly.closingFields ?? []).map((field) => fieldError(schema, field, "/assembly/closingFields")),
        ...(assembly.extraTextFields ?? []).map((field) => fieldError(schema, field, "/assembly/extraTextFields", "string")),
      ].filter((error) => error !== undefined);
      if (assemblyErrors.length > 0) throw new Error(assemblyErrors.join(" ; "));
    }
    const declared: ProfileTransform[] = manifest.transforms ?? [];
    if (declared.length > 0 && !assembly) throw new Error("/transforms : une transformation porte sur un bloc et demande « assembly »");
    const double = declared.find((transform, index) => declared.findIndex((other) => other.id === transform.id) !== index);
    if (double) throw new Error(`/transforms : identifiant en double « ${double.id} »`);
    const transforms = declared.map((transform) => {
      const text = read(transform.prompt);
      if (!text.trim()) throw new Error("consigne vide");
      return { ...transform, prompt: text };
    });

    // Libellés facultatifs des champs, par langue, pour l'interface de relecture.
    let labels = {};
    if (existsSync(join(dir, id, "labels.json"))) {
      labels = JSON.parse(read("labels.json"));
      const labelErrors = check(LABELS_SCHEMA, labels);
      if (labelErrors.length > 0) throw new Error(labelErrors.join(" ; "));
    }

    return {
      id, version: manifest.version, schema, prompt, settings: manifest.settings ?? {}, labels,
      ...(assembly && { assembly }), ...(transforms.length > 0 && { transforms }),
    };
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

/**
 * `fence` : encadrement des valeurs venues d'un document (voir shared/fence.ts). Le service en donne
 * toujours un, tiré pour l'appel ; sans lui, la valeur est insérée nue (consigne sans contexte, essais).
 */
export interface RenderOptions { fence?: Fence }

export function renderPrompt(profile: Profile, ctx: PromptContext = {}, { fence }: RenderOptions = {}): string {
  const value = (name: keyof PromptContext) => {
    const json = JSON.stringify(ctx[name]);
    return fence ? `\n${fence(json)}\n` : json;
  };
  return profile.prompt
    .replace(SECTION, (_, name: keyof PromptContext, body: string) => (isEmpty(ctx[name]) ? "" : body))
    .replace(VARIABLE, (_, name: keyof PromptContext) => (isEmpty(ctx[name]) ? "" : value(name)));
}

/** Consigne d'une transformation pour le texte d'un bloc. Le texte inséré n'est jamais relu comme gabarit. */
export function renderTransformPrompt(transform: Pick<ProfileTransform, "prompt">, text: string, { fence }: RenderOptions = {}): string {
  const inserted = fence ? fence(text) : text;
  if (!transform.prompt.includes(TRANSFORM_TEXT)) return `${transform.prompt.trimEnd()}\n\n${inserted}${fence ? "\n" : ""}`;
  return transform.prompt.replaceAll(TRANSFORM_TEXT, () => inserted);
}

export function validateData(profile: Profile, data: unknown): Validation {
  const normalized = normalize(data);
  const errors = check(profile.schema, normalized);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, data: normalized };
}
