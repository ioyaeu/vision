// Catalogue de messages : langue choisie, repli sur le français, paramètres et pluriel.

export const SUPPORTED = ["fr", "en"];
export const FALLBACK = "fr";

/** Choix mémorisé, sinon première langue du navigateur prise en charge, sinon le français. */
export function pickLocale(stored, preferred = []) {
  if (SUPPORTED.includes(stored)) return stored;
  for (const tag of preferred) {
    const language = String(tag).toLowerCase().split("-")[0];
    if (SUPPORTED.includes(language)) return language;
  }
  return FALLBACK;
}

/**
 * Rend t(clé, paramètres). Avec un paramètre « count », la forme « clé.one » ou « clé.other »
 * est choisie selon la langue. Une clé inconnue est rendue telle quelle.
 */
export function createTranslator(catalogs, locale) {
  const chain = [catalogs[locale], catalogs[FALLBACK]].filter(Boolean);
  const plural = new Intl.PluralRules(locale in catalogs ? locale : FALLBACK);
  const find = (key) => {
    for (const catalog of chain) if (typeof catalog[key] === "string") return catalog[key];
    return undefined;
  };
  const lookup = (key, params) => {
    if (typeof params?.count === "number") {
      const form = find(`${key}.${plural.select(params.count)}`) ?? find(`${key}.other`);
      if (form !== undefined) return form;
    }
    return find(key);
  };
  const t = (key, params) => {
    const text = lookup(key, params);
    if (text === undefined) return key;
    return text.replace(/\{(\w+)\}/g, (whole, name) =>
      params && params[name] !== undefined && params[name] !== null ? String(params[name]) : whole);
  };
  t.has = (key) => find(key) !== undefined || find(`${key}.other`) !== undefined;
  t.locale = locale;
  return t;
}

/** Message d'une erreur de l'API : traduit par son code, sinon le texte du service. */
export function errorMessage(t, error) {
  const code = error?.code;
  if (typeof code === "string" && t.has(`error.${code}`)) return t(`error.${code}`);
  if (typeof error?.message === "string" && error.message !== "") return error.message;
  return t("error.unknown");
}

/** Clés du premier catalogue absentes du second. */
export function missingKeys(reference, other) {
  return Object.keys(reference).filter((key) => !(key in other)).sort();
}
