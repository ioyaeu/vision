// Choix d'un fournisseur et de ses modèles : double passe, modèle proposé par défaut, montages, état d'une clé.

/** Nom composé « lecteur+interprète[+image] » de la double passe ; null si ce n'en est pas un. */
export function splitModel(model) {
  if (typeof model !== "string") return null;
  const [reader, interpreter, mode, ...rest] = model.split("+");
  if (!reader || !interpreter || (mode !== undefined && mode !== "image") || rest.length > 0) return null;
  return { reader, interpreter, withImage: mode === "image" };
}

export function joinModel({ reader, interpreter, withImage }) {
  return `${reader}+${interpreter}${withImage ? "+image" : ""}`;
}

/**
 * Fournisseurs à proposer. La variante en double passe d'un fournisseur n'est pas un choix de plus :
 * elle devient le mode « double passe » de celui-ci.
 */
export function providerChoices(providers) {
  const list = Array.isArray(providers) ? providers : [];
  const ids = new Set(list.map((provider) => provider.id));
  const variant = (provider) => ({ id: provider.id, defaultModel: provider.defaultModel ?? "" });
  return list.flatMap((provider) => {
    const base = { id: provider.id, local: provider.local === true, defaultModel: provider.defaultModel ?? "", default: provider.default === true };
    if (provider.doublePassOf !== undefined && provider.doublePassOf !== null) {
      // Sans son fournisseur de lecture directe, la double passe reste proposée seule.
      return ids.has(provider.doublePassOf) ? [] : [{ ...base, doublePass: variant(provider) }];
    }
    const double = list.find((candidate) => candidate.doublePassOf === provider.id);
    return [{ ...base, doublePass: double ? variant(double) : null }];
  });
}

const familyOf = (id) => id.split(":")[0];
// Noms et familles qui évoquent la lecture de documents (qwen3-vl, llama3.2-vision, deepseek-ocr…).
const READS_DOCUMENTS = /vl|vision|ocr/i;

/** Le plus petit ; une taille inconnue passe après les autres, et l'ordre de la liste départage. */
function smallest(models) {
  const size = (model) => (typeof model.sizeBytes === "number" ? model.sizeBytes : Infinity);
  return models.reduce((best, model) => (size(model) < size(best) ? model : best));
}

/**
 * Modèle à proposer : celui voulu s'il est disponible (`substituted` et `missing` signalent le
 * remplacement). Sinon, dans l'ordre : un modèle de la même famille (même nom avant « : ») ; pour
 * lire une image, un modèle dont le nom ou la famille évoque la lecture de documents ; le premier
 * de la liste. À égalité, le plus petit. Liste indisponible ou vide : le modèle voulu est gardé.
 * `vision: false` admet les modèles qui ne lisent pas d'images (interprète sans l'image).
 * `avoid` (un nom ou une liste : les lecteurs du système) n'est proposé d'office que si rien d'autre ne convient.
 */
export function pickModel(models, wanted, { vision = true, avoid } = {}) {
  const candidates = (Array.isArray(models) ? models : []).filter((model) => !vision || model.vision !== false);
  const asked = typeof wanted === "string" ? wanted : "";
  if (candidates.length === 0) return { id: asked, substituted: false };
  if (asked !== "" && candidates.some((model) => model.id === asked)) return { id: asked, substituted: false };
  const avoided = [avoid].flat();
  const free = candidates.filter((model) => !avoided.includes(model.id));
  const pool = free.length > 0 ? free : candidates;
  if (asked === "") return { id: pool[0].id, substituted: false };
  const family = pool.filter((model) => familyOf(model.id) === familyOf(asked));
  const readers = vision ? pool.filter((model) => READS_DOCUMENTS.test(familyOf(model.id)) || READS_DOCUMENTS.test(model.family ?? "")) : [];
  const chosen = family.length > 0 ? smallest(family) : readers.length > 0 ? smallest(readers) : pool[0];
  return { id: chosen.id, substituted: true, missing: asked };
}

/** Interprètes proposables : tous quand l'image ne leur est pas transmise, sinon ceux qui lisent des images. */
export function interpreterChoices(interpreters, withImage) {
  const list = Array.isArray(interpreters) ? interpreters : [];
  return withImage ? list.filter((model) => model.vision !== false) : list;
}

const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

/** Champs de l'API ({ provider, model?, reader?, withImage? }) pour une sélection de l'écran. */
export function toTarget(selection, providers) {
  const choice = providerChoices(providers).find((item) => item.id === selection.provider);
  if (selection.mode === "double" && choice?.doublePass) {
    const reader = trimmed(selection.reader);
    const interpreter = trimmed(selection.interpreter);
    if (reader === "" || interpreter === "") return { provider: choice.doublePass.id };
    return { provider: choice.doublePass.id, model: interpreter, reader, withImage: selection.withImage === true };
  }
  const model = trimmed(selection.model);
  return model === "" ? { provider: selection.provider } : { provider: selection.provider, model };
}

/** Sélection de l'écran pour des champs de l'API (montage, réglage d'un profil) ; null si le fournisseur est inconnu. */
export function toSelection(target, providers) {
  const list = Array.isArray(providers) ? providers : [];
  const provider = list.find((item) => item.id === target?.provider);
  if (!provider) return null;
  if (provider.doublePassOf !== undefined && provider.doublePassOf !== null) {
    const base = list.some((item) => item.id === provider.doublePassOf) ? provider.doublePassOf : provider.id;
    const passes = trimmed(target.reader) !== ""
      ? { reader: trimmed(target.reader), interpreter: trimmed(target.model), withImage: target.withImage === true }
      : splitModel(target.model) ?? splitModel(provider.defaultModel) ?? { reader: "", interpreter: "", withImage: false };
    return { provider: base, mode: "double", model: "", ...passes };
  }
  return { provider: provider.id, mode: "direct", model: trimmed(target.model) || (provider.defaultModel ?? ""), reader: "", interpreter: "", withImage: false };
}

/** Vrai quand on quitte un fournisseur local pour un fournisseur distant ; faux au premier affichage. */
export function crossesToRemote(wasLocal, isLocal) {
  return wasLocal === true && isLocal === false;
}

/**
 * Fournisseur distant auquel une cible ({ provider, … }) transmet les pages : son identifiant, ou null
 * si le fournisseur est local. Un fournisseur inconnu de la liste n'est pas présumé local.
 */
export function remoteProviderOf(target, providers) {
  if (!target || typeof target.provider !== "string") return null;
  const provider = (Array.isArray(providers) ? providers : []).find((item) => item.id === target.provider);
  return provider?.local === true ? null : target.provider;
}

/**
 * Cible commune à tous les éléments d'une relance groupée : la cible si toutes sont identiques, sinon
 * null (la boîte demande alors de choisir, elle ne présume pas celle du premier élément).
 */
export function commonTarget(targets) {
  const list = (Array.isArray(targets) ? targets : []).filter(Boolean);
  if (list.length === 0) return null;
  const key = (target) => JSON.stringify([target.provider, target.model ?? null, target.reader ?? null, target.withImage === true]);
  return list.every((target) => key(target) === key(list[0])) ? list[0] : null;
}

/** Vrai tant que la transmission à ce fournisseur distant n'a pas été demandée explicitement (`consents` : ceux déjà demandés). */
export function needsConsent(remoteProvider, consents) {
  return typeof remoteProvider === "string" && remoteProvider !== "" && !consents?.has?.(remoteProvider);
}

/** Durée médiane mesurée sur ce poste pour un modèle (GET /queue), ou null. */
export function medianFor(medians, id) {
  if (medians === null || typeof medians !== "object" || !Object.hasOwn(medians, id)) return null;
  return typeof medians[id] === "number" && Number.isFinite(medians[id]) ? medians[id] : null;
}

/** État d'une clé d'API : absente, de l'environnement, enregistrée, ou enregistrée mais illisible. */
export function keyState(key) {
  if (key?.source === "env") return "env";
  if (key?.source === "stored") return key.unreadable === true ? "unreadable" : "stored";
  return "none";
}

/**
 * Variable d'environnement dédiée à la clé d'un fournisseur distant, telle que le service la lit.
 * Seul ce nom préfixé compte : aucune autre variable du poste n'est prise en compte.
 */
export function keyVariable(providerId) {
  return `VISION_${String(providerId).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
}
