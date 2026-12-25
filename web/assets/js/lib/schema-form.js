// Formulaire tiré du schéma JSON d'un profil. Aucun champ propre à un profil ici.

/** Noms de champs présentés en zone de texte, quel que soit le profil. */
const LONG_TEXT_NAMES = new Set(["comments", "comment", "notes", "note", "remarks", "description", "summary", "text"]);
const LONG_TEXT_LENGTH = 200;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const typesOf = (property) => (Array.isArray(property.type) ? property.type : property.type === undefined ? [] : [property.type]);

/**
 * Type de champ. Un booléen requis et sans null est une case à cocher (« checkbox ») ; un booléen qui
 * peut rester vide (« boolean ») garde ses trois valeurs : vide, oui, non.
 */
function kindOf(name, property, types, required) {
  if (Array.isArray(property.enum)) return "select";
  const concrete = types.filter((type) => type !== "null");
  if (concrete.length !== 1) return concrete.length === 0 ? "text" : "json";
  switch (concrete[0]) {
    case "string":
      // « text_… » : variante du texte d'un segment (réécriture, traduction), aussi longue que lui.
      return LONG_TEXT_NAMES.has(name) || name.startsWith("text_") || property.maxLength >= LONG_TEXT_LENGTH ? "textarea" : "text";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return required && !types.includes("null") ? "checkbox" : "boolean";
    default:
      return "json";
  }
}

function labelOf(labels, locale, name, key) {
  for (const language of [locale, "fr"]) {
    const text = labels?.[language]?.[name]?.[key];
    if (typeof text === "string" && text.trim() !== "") return text;
  }
  return null;
}

/**
 * Décrit le formulaire d'un profil : une fiche par élément si la racine est un tableau,
 * une seule fiche si c'est un objet. Les champs suivent l'ordre du schéma.
 */
export function buildForm(schema, labels = {}, locale = "fr") {
  const multiple = isObject(schema) && (schema.type === "array" || isObject(schema.items));
  const record = multiple ? schema.items : schema;
  const properties = isObject(record) && isObject(record.properties) ? record.properties : {};
  const required = new Set(isObject(record) && Array.isArray(record.required) ? record.required : []);

  const fields = Object.entries(properties).map(([name, raw]) => {
    const property = isObject(raw) ? raw : {};
    const types = typesOf(property);
    const kind = kindOf(name, property, types, required.has(name));
    const options = kind === "select" ? property.enum.filter((value) => value !== null) : [];
    const nullable = kind === "select"
      ? property.enum.includes(null)
      : types.length === 0 || types.includes("null");
    return {
      name,
      kind,
      label: labelOf(labels, locale, name, "label") ?? name,
      help: labelOf(labels, locale, name, "help") ?? "",
      options,
      nullable,
      required: required.has(name),
      integer: types.includes("integer") && !types.includes("number"),
    };
  });
  return { multiple, fields };
}

/** Fiche dont tous les champs sont vides ; une case à cocher y est décochée. */
export function emptyRecord(form) {
  return Object.fromEntries(form.fields.map((field) => [field.name, field.kind === "checkbox" ? false : null]));
}

/** Un texte vide ou fait d'espaces vaut null, comme pour le service. */
export function normalizeValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  return value;
}
