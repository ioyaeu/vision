// Adaptation du schéma d'un profil aux contraintes des API. La validation reste faite ailleurs,
// contre le schéma d'origine : ces transformations ne le modifient jamais.
import { isObject } from "../shared/guards.ts";
import { ProviderError } from "./common.ts";
import type { JsonSchema } from "../types.ts";

type Node = Record<string, unknown>;

const WRAPPER_KEY = "items";

export { isObject };

// Applique `transform` à une copie de chaque sous-schéma, les feuilles d'abord.
function mapSchema(schema: unknown, transform: (node: Node) => Node): unknown {
  if (!isObject(schema)) return schema;
  const node: Node = { ...schema };
  const map = (child: unknown) => mapSchema(child, transform);
  for (const key of ["properties", "$defs", "definitions"]) {
    const children = node[key];
    if (isObject(children)) {
      node[key] = Object.fromEntries(Object.entries(children).map(([name, child]) => [name, map(child)]));
    }
  }
  for (const key of ["items", "additionalProperties"]) {
    if (isObject(node[key])) node[key] = map(node[key]);
  }
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    const children = node[key];
    if (Array.isArray(children)) node[key] = children.map(map);
  }
  return transform(node);
}

function resolveRef(ref: string, root: unknown): unknown {
  if (!ref.startsWith("#/")) return undefined;
  return ref.slice(2).split("/").reduce<unknown>((node, key) => (isObject(node) ? node[key] : undefined), root);
}

function allowsNull(schema: unknown, root: unknown): boolean {
  if (!isObject(schema)) return true;
  if (typeof schema.$ref === "string") return allowsNull(resolveRef(schema.$ref, root), root);
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) return false;
  if ("const" in schema && schema.const !== null) return false;
  const branches = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(branches)) return branches.some((branch) => allowsNull(branch, root));
  return schema.type === undefined || [schema.type].flat().includes("null");
}

export function needsWrapper(schema: JsonSchema): boolean {
  return !(schema.type === "object" || (schema.type === undefined && isObject(schema.properties)));
}

// L'emballage déplace la racine : seules les références vers les définitions restent justes.
function refuseRootRefs(schema: JsonSchema): void {
  mapSchema(schema, (node) => {
    if (typeof node.$ref === "string" && !/^#\/(\$defs|definitions)\//.test(node.$ref)) {
      throw new ProviderError(
        "provider",
        `Schéma non pris en charge : référence « ${node.$ref} » (sous une racine non objet, seules « #/$defs/… » sont admises).`,
      );
    }
    return node;
  });
}

// Les null ajoutés dans une union à plusieurs formes ne pourraient pas être retirés au retour : mieux
// vaut refuser le schéma que rejeter ensuite une réponse juste.
function refuseObjectUnion(branches: unknown): void {
  if (!Array.isArray(branches)) return;
  const forms = branches.filter((branch) => !(isObject(branch) && branch.type === "null"));
  if (forms.length > 1 && forms.some((form) => isObject(form) && (form.properties || form.items || form.$ref))) {
    throw new ProviderError("provider", "Schéma non pris en charge par OpenAI : union de plusieurs objets ou listes.");
  }
}

// Place un schéma à racine non objet sous la propriété `items`.
export function wrapRoot(schema: JsonSchema): JsonSchema {
  const { $schema: _, $defs, definitions, ...inner } = schema;
  if (!needsWrapper(schema)) return { ...inner, ...($defs ? { $defs } : {}), ...(definitions ? { definitions } : {}) };
  refuseRootRefs(schema);
  return {
    type: "object",
    additionalProperties: false,
    required: [WRAPPER_KEY],
    properties: { [WRAPPER_KEY]: inner },
    ...($defs ? { $defs } : {}),
    ...(definitions ? { definitions } : {}),
  };
}

function nullable(schema: unknown, root: unknown): unknown {
  if (!isObject(schema) || allowsNull(schema, root)) return schema;
  if (schema.type === undefined || "const" in schema) return { anyOf: [schema, { type: "null" }] };
  const types = [schema.type].flat();
  const values = schema.enum;
  return {
    ...schema,
    type: types.includes("null") ? types : [...types, "null"],
    ...(Array.isArray(values) && !values.includes(null) ? { enum: [...values, null] } : {}),
  };
}

const NOT_STRICT = ["$schema", "$id", "$comment", "default", "examples", "minLength", "maxLength"];

// Mode strict d'OpenAI : objets fermés, toutes les propriétés exigées, les facultatives annulables.
export function toStrictSchema(schema: JsonSchema): JsonSchema {
  return mapSchema(schema, (node) => {
    for (const key of NOT_STRICT) delete node[key];
    if (node.oneOf) {
      node.anyOf = node.oneOf;
      delete node.oneOf;
    }
    refuseObjectUnion(node.anyOf);
    if (isObject(node.properties)) {
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      node.properties = Object.fromEntries(
        Object.entries(node.properties).map(([name, child]) => [name, required.has(name) ? child : nullable(child, schema)]),
      );
      node.required = Object.keys(node.properties as Node);
      node.additionalProperties = false;
      node.type ??= "object";
    }
    return node;
  }) as JsonSchema;
}

// Retire les null que le mode strict a fait ajouter là où le schéma d'origine ne les admet pas.
export function dropAddedNulls(data: unknown, schema: unknown, root: unknown = schema): unknown {
  if (!isObject(schema)) return data;
  if (typeof schema.$ref === "string") return dropAddedNulls(data, resolveRef(schema.$ref, root), root);
  const branches = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(branches)) {
    const others = branches.filter((branch) => !(isObject(branch) && branch.type === "null"));
    return others.length === 1 ? dropAddedNulls(data, others[0], root) : data;
  }
  if (Array.isArray(data)) return data.map((item) => dropAddedNulls(item, schema.items, root));
  const { properties } = schema;
  if (!isObject(data) || !isObject(properties)) return data;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.fromEntries(
    Object.entries(data).flatMap(([name, value]) => {
      const child = Object.hasOwn(properties, name) ? properties[name] : undefined;
      if (value === null && child !== undefined && !required.has(name) && !allowsNull(child, root)) return [];
      return [[name, dropAddedNulls(value, child, root)]];
    }),
  );
}

// Gemini n'admet `null` que comme type : une liste fermée annulable devient un `anyOf`.
export function toGeminiSchema(schema: JsonSchema): JsonSchema {
  return mapSchema(schema, (node) => {
    delete node.$schema;
    const { type, enum: values, ...rest } = node;
    if (!Array.isArray(values) || !values.includes(null)) return node;
    const types = [type].flat().filter((name) => name && name !== "null");
    return {
      ...rest,
      anyOf: [{ type: types[0] ?? "string", enum: values.filter((value) => value !== null) }, { type: "null" }],
    };
  }) as JsonSchema;
}

// Consigne complétée quand la racine a été emballée.
export function wrappedPrompt(prompt: string, schema: JsonSchema): string {
  if (!needsWrapper(schema)) return prompt;
  return `${prompt}\n\nOUTPUT FORMAT: return a single JSON object {"${WRAPPER_KEY}": <the JSON described above>}.`;
}

// Retire l'enveloppe de la réponse.
export function unwrap(data: unknown, raw: string, schema: JsonSchema): unknown {
  if (!needsWrapper(schema)) return data;
  if (isObject(data) && Object.hasOwn(data, WRAPPER_KEY)) return data[WRAPPER_KEY];
  // Le modèle a parfois rendu le tableau nu malgré la consigne.
  if (Array.isArray(data)) return data;
  throw new ProviderError("invalid_output", `La réponse ne contient pas la propriété « ${WRAPPER_KEY} ».`, { raw });
}
