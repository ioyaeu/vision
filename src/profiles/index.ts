// Chargement des profils (profiles/<id>/), rendu de la consigne et validation par le schéma du profil.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import type { AssemblyRules, GlossaryEntry, GlossaryLine, JsonSchema, Profile, ProfileTransform, PromptContext, PublishTemplate, Validation } from "../types.ts";
import type { Fence } from "../shared/fence.ts";
import { blockFields, publishErrors } from "../publishing/template.ts";
import { MAX_TAIL_CHARS, fieldError, isEmpty, textFieldError } from "./context.ts";
import { glossaryErrors, renderGlossary } from "./glossary.ts";
import { outputContract } from "./outputs.ts";

export { DEFAULT_TAIL_CHARS, MAX_TAIL_CHARS, pageContext, textTail } from "./context.ts";
export type { PageContext, PreviousPage } from "./context.ts";

// {{#nom}} ... {{/nom}} : bloc supprimé quand la variable est vide. {{nom}} : valeur en JSON.
// Les blocs ne s'imbriquent pas. Les valeurs insérées ne sont jamais relues comme gabarit.
const SECTION = /\{\{#(existing|previous|previous_tail)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g;
const VARIABLE = /\{\{(existing|previous|previous_tail)\}\}/g;
const TAG = /\{\{\s*[#/]?\s*\w+\s*\}\}/;
// Consigne d'une transformation : seule variable, le texte du bloc, inséré tel quel.
const TRANSFORM_TEXT = "{{text}}";
// Glossaire du profil utile au texte : là où la consigne le demande, sinon juste avant le texte.
const TRANSFORM_GLOSSARY = "{{glossary}}";
const TRANSFORM_TAGS = /\{\{(text|glossary)\}\}\n?/g;
// Consigne d'une transformation à sorties nommées : `{{nom}}` reçoit la source de la sortie, `{{#nom}}…{{/nom}}`
// n'est gardé que si elle est demandée, `{{output}}` reçoit la forme de la réponse attendue.
const OUTPUT_NAME = "^[a-z][a-z0-9_]{0,31}$";
const RESERVED_OUTPUTS = ["glossary", "output"];
const OUTPUT_SECTION = /\{\{#([a-z][a-z0-9_]*)\}\}\n?([\s\S]*?)\{\{\/\1\}\}\n?/g;
const OUTPUT_TAG = /\{\{([a-z][a-z0-9_]*)\}\}\n?/g;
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
        // Champs gardés avec le bloc comme les champs clés, sans entrer dans son titre.
        extraKeyFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        // Nom d'un bloc dans l'interface, par langue : { "fr": { "one": "ordre", "other": "ordres" } }.
        blockLabel: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { one: { type: "string", minLength: 1, maxLength: 40 }, other: { type: "string", minLength: 1, maxLength: 40 } },
            required: ["one", "other"],
            additionalProperties: false,
          },
        },
        joiner: { type: "string", maxLength: MAX_JOINER_CHARS },
        // Seul un en-tête ouvre un bloc tant que le bloc courant n'est pas clos par un champ de fin.
        openUntilClosed: { type: "boolean" },
        // Champs dont la présence ouvre un bloc sans en-tête, quand rien n'annonçait de suite.
        startFields: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
        // Balisage des textes des segments : un sous-ensemble fermé de Markdown, converti à la publication.
        markup: { enum: ["markdown"] },
        // Champ gardé avec le bloc, montré à la fin d'un texte du bloc : { "text": "signature" }.
        endFields: { type: "object", additionalProperties: { type: "string", minLength: 1 } },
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
          // Champ gardé avec le bloc dont la valeur est transformée à la place du texte assemblé.
          source: { type: "string", minLength: 1 },
          // Sorties nommées, rendues par un seul appel : chacune porte sur le texte assemblé ou sur un champ du bloc.
          outputs: {
            type: "object",
            minProperties: 1,
            maxProperties: 8,
            propertyNames: { pattern: OUTPUT_NAME },
            additionalProperties: {
              type: "object",
              properties: { source: { type: "string", minLength: 1 } },
              additionalProperties: false,
            },
          },
          // Glossaire du profil joint à la consigne, pour la langue cible déclarée.
          glossary: { type: "boolean" },
          language: { type: "string", pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$" },
        },
        required: ["id", "label", "prompt"],
        additionalProperties: false,
      },
    },
    // Gabarit de publication : sa forme est vérifiée par src/publishing/template.ts, avec des messages qui nomment le point en cause.
    publish: {},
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
        ...(assembly.startFields ?? []).map((field) => fieldError(schema, field, "/assembly/startFields")),
        ...(assembly.extraTextFields ?? []).map((field) => fieldError(schema, field, "/assembly/extraTextFields", "string")),
        ...(assembly.extraKeyFields ?? []).map((field) => fieldError(schema, field, "/assembly/extraKeyFields")),
        ...Object.entries(assembly.endFields ?? {}).flatMap(([text, field]) => [
          [assembly.textField, ...(assembly.extraTextFields ?? [])].includes(text) ? undefined : `/assembly/endFields : « ${text} » n'est pas un texte du bloc (textField, extraTextFields)`,
          blockFields(assembly).includes(field) ? undefined : `/assembly/endFields : « ${field} » n'est pas un champ gardé avec le bloc (keyFields, extraKeyFields)`,
        ]),
        assembly.openUntilClosed === true && (assembly.closingFields ?? []).length === 0
          ? "/assembly/openUntilClosed : la règle demande au moins un champ de fin (closingFields), sans quoi aucun bloc ne se clôt" : undefined,
      ].filter((error) => error !== undefined);
      if (assemblyErrors.length > 0) throw new Error(assemblyErrors.join(" ; "));
    }
    const declared: ProfileTransform[] = manifest.transforms ?? [];
    if (declared.length > 0 && !assembly) throw new Error("/transforms : une transformation porte sur un bloc et demande « assembly »");
    const double = declared.find((transform, index) => declared.findIndex((other) => other.id === transform.id) !== index);
    if (double) throw new Error(`/transforms : identifiant en double « ${double.id} »`);
    const unsourced = declared.find((transform) => transform.source !== undefined && !(assembly && blockFields(assembly).includes(transform.source)));
    if (unsourced) throw new Error(`/transforms : « source » de « ${unsourced.id} » doit nommer un champ gardé avec le bloc (keyFields, extraKeyFields)`);
    const mute = declared.find((transform) => transform.glossary === true && transform.language === undefined);
    if (mute) throw new Error(`/transforms : « ${mute.id} » emploie le glossaire et doit déclarer sa langue cible (« language »)`);
    for (const transform of declared) {
      if (!transform.outputs) continue;
      const at = `/transforms : « ${transform.id} »`;
      if (transform.source !== undefined) throw new Error(`${at} déclare « source » et « outputs » : l'un ou l'autre`);
      for (const [name, output] of Object.entries(transform.outputs)) {
        if (RESERVED_OUTPUTS.includes(name)) throw new Error(`${at} : « ${name} » est un nom réservé, pas une sortie`);
        if (output.source !== undefined && !blockFields(assembly!).includes(output.source)) {
          throw new Error(`${at} : la source de la sortie « ${name} » doit nommer un champ gardé avec le bloc (keyFields, extraKeyFields)`);
        }
      }
      if (Object.values(transform.outputs).filter((output) => output.source === undefined).length > 1) throw new Error(`${at} : une seule sortie peut porter sur le texte assemblé`);
    }
    const transforms = declared.map((transform) => {
      const text = read(transform.prompt);
      if (!text.trim()) throw new Error("consigne vide");
      if (transform.outputs) {
        const names = Object.keys(transform.outputs);
        const known = (name: string) => names.includes(name);
        const flat = text.replace(OUTPUT_SECTION, (whole, name: string, body: string) => (known(name) ? body : whole));
        const unknownTag = flat.replace(OUTPUT_TAG, (whole, name: string) => (known(name) || RESERVED_OUTPUTS.includes(name) ? "" : whole)).match(TAG);
        if (unknownTag) throw new Error(`balise inconnue ou non fermée : ${unknownTag[0]}`);
        for (const tag of ["output", ...names]) {
          if (!text.includes(`{{${tag}}}`)) throw new Error(`la consigne d'une transformation à sorties nommées doit porter la balise {{${tag}}}`);
        }
        // Sans sorties nommées, le glossaire précède le texte quand la balise manque ; ici il n'est posé qu'à sa balise.
        // Elle est donc exigée, hors des passages réservés à une sortie (retirés quand la sortie n'est pas demandée) :
        // sinon la traduction se ferait sans le glossaire que l'écran montre comme appliqué.
        if (transform.glossary === true && !text.replace(OUTPUT_SECTION, (whole, name: string) => (known(name) ? "" : whole)).includes(TRANSFORM_GLOSSARY)) {
          throw new Error(`/transforms : « ${transform.id} » a des sorties nommées et emploie le glossaire : sa consigne doit porter la balise ${TRANSFORM_GLOSSARY}, hors des passages réservés à une sortie`);
        }
      }
      return { ...transform, prompt: text };
    });

    // Glossaire facultatif du profil : équivalents imposés aux traductions.
    let glossary: GlossaryEntry[] | undefined;
    if (existsSync(join(dir, id, "glossary.json"))) {
      const parsed: unknown = JSON.parse(read("glossary.json"));
      const glossaryProblems = glossaryErrors(parsed);
      if (glossaryProblems.length > 0) throw new Error(glossaryProblems.join(" ; "));
      glossary = parsed as GlossaryEntry[];
    }

    file = "profile.json";
    const publish: PublishTemplate | undefined = manifest.publish;
    if (publish !== undefined) {
      const publishProblems = publishErrors(publish, { assembly, transforms });
      if (publishProblems.length > 0) throw new Error(publishProblems.join(" ; "));
    }

    // Libellés facultatifs des champs, par langue, pour l'interface de relecture.
    let labels = {};
    if (existsSync(join(dir, id, "labels.json"))) {
      labels = JSON.parse(read("labels.json"));
      const labelErrors = check(LABELS_SCHEMA, labels);
      if (labelErrors.length > 0) throw new Error(labelErrors.join(" ; "));
    }

    return {
      id, version: manifest.version, schema, prompt, settings: manifest.settings ?? {}, labels,
      ...(assembly && { assembly }), ...(transforms.length > 0 && { transforms }), ...(publish !== undefined && { publish }),
      ...(glossary !== undefined && { glossary }),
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
export interface RenderOptions {
  fence?: Fence;
  /** Termes du glossaire du profil à joindre à la consigne d'une transformation (déjà choisis pour le texte et la langue). */
  glossary?: readonly GlossaryLine[];
}

export function renderPrompt(profile: Profile, ctx: PromptContext = {}, { fence }: RenderOptions = {}): string {
  const value = (name: keyof PromptContext) => {
    const json = JSON.stringify(ctx[name]);
    return fence ? `\n${fence(json)}\n` : json;
  };
  return profile.prompt
    .replace(SECTION, (_, name: keyof PromptContext, body: string) => (isEmpty(ctx[name]) ? "" : body))
    .replace(VARIABLE, (_, name: keyof PromptContext) => (isEmpty(ctx[name]) ? "" : value(name)));
}

/**
 * Consigne d'une transformation pour le texte d'un bloc. Le texte et le glossaire sont posés en une seule
 * passe : ni l'un ni l'autre n'est relu comme gabarit, et une balise écrite dans le texte reste du texte.
 */
export function renderTransformPrompt(
  transform: Pick<ProfileTransform, "prompt" | "outputs">, text: string | Record<string, string>, { fence, glossary = [] }: RenderOptions = {},
): string {
  if (typeof text !== "string") return renderOutputsPrompt(transform, text, { fence, glossary });
  const inserted = fence ? fence(text) : text;
  const section = renderGlossary(glossary);
  const hasText = transform.prompt.includes(TRANSFORM_TEXT);
  const hasGlossary = transform.prompt.includes(TRANSFORM_GLOSSARY);
  const body = transform.prompt.replace(TRANSFORM_TAGS, (whole, name: string) => {
    const end = whole.endsWith("\n") ? "\n" : "";
    if (name === "glossary") return section === "" ? "" : `${section}${end}`;
    // Sans balise de glossaire, il précède le texte : c'est une consigne, pas une donnée du document.
    return `${!hasGlossary && section !== "" ? `${section}\n\n` : ""}${inserted}${end}`;
  });
  if (hasText) return body;
  return `${body.trimEnd()}\n\n${!hasGlossary && section !== "" ? `${section}\n\n` : ""}${inserted}${fence ? "\n" : ""}`;
}

/**
 * Consigne d'une transformation à sorties nommées : `sources` porte, par sortie demandée, ce qu'elle
 * transforme. Les passages réservés à une sortie non demandée sont retirés d'abord, sur la consigne seule ;
 * puis sources, glossaire et forme de la réponse sont posés en une passe, sans jamais être relus.
 */
function renderOutputsPrompt(transform: Pick<ProfileTransform, "prompt" | "outputs">, sources: Record<string, string>, { fence, glossary = [] }: RenderOptions): string {
  const declared = Object.keys(transform.outputs ?? {});
  const requested = declared.filter((name) => Object.hasOwn(sources, name));
  const section = renderGlossary(glossary);
  const kept = transform.prompt.replace(OUTPUT_SECTION, (whole, name: string, body: string) => (declared.includes(name) ? (requested.includes(name) ? body : "") : whole));
  return kept.replace(OUTPUT_TAG, (whole, name: string) => {
    const end = whole.endsWith("\n") ? "\n" : "";
    if (name === "glossary") return section === "" ? "" : `${section}${end}`;
    if (name === "output") return `${outputContract(requested)}${end}`;
    if (!declared.includes(name)) return whole;
    if (!requested.includes(name)) return "";
    return `${fence ? fence(sources[name]!) : sources[name]!}${end}`;
  });
}

export function validateData(profile: Profile, data: unknown): Validation {
  const normalized = normalize(data);
  const errors = check(profile.schema, normalized);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, data: normalized };
}
