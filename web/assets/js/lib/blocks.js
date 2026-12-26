// Écran des blocs assemblés : règles d'affichage, calculées à partir de la réponse de l'API.

const STATES = ["absent", "pending", "running", "done", "stale", "error"];
const BADGES = { absent: "neutral", pending: "neutral", running: "accent", done: "success", stale: "warning", error: "danger" };
// Ce que le bouton propose : lancer, annuler ce qui attend ou tourne, refaire un résultat existant.
const ACTIONS = { absent: "run", pending: "cancel", running: "cancel", done: "redo", stale: "redo", error: "run" };

const isUncertain = (block) => Array.isArray(block?.uncertain) && block.uncertain.length > 0;

/** Blocs incertains d'abord ; dans chaque groupe, l'ordre du document est gardé. */
export function sortBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  return [...list.filter(isUncertain), ...list.filter((block) => !isUncertain(block))];
}

export function countUncertain(blocks) {
  return (Array.isArray(blocks) ? blocks : []).filter(isUncertain).length;
}

/** Pages dont vient un bloc, sans doublon, numérotées comme dans le document (à partir de 1). */
export function blockPages(block) {
  const pages = new Map();
  for (const part of Array.isArray(block?.parts) ? block.parts : []) {
    if (!pages.has(part.jobId)) pages.set(part.jobId, { jobId: part.jobId, name: part.name, number: part.pageIndex + 1 });
  }
  return [...pages.values()];
}

/** Vrai tant qu'une transformation attend ou tourne : l'écran se rafraîchit. */
export function hasRunning(blocks) {
  return (Array.isArray(blocks) ? blocks : []).some((block) =>
    (block.transforms ?? []).some((transform) => transform.state === "pending" || transform.state === "running"));
}

/**
 * Ce qu'il faut montrer d'une transformation pour un bloc : état, couleur de la pastille, action du
 * bouton, texte du dernier résultat (gardé pendant qu'un nouveau se calcule) et ses marques.
 */
export function transformView(transform) {
  const state = STATES.includes(transform?.state) ? transform.state : "absent";
  const result = transform?.result ?? null;
  return {
    state,
    badge: BADGES[state],
    action: ACTIONS[state],
    busy: state === "pending" || state === "running",
    text: typeof result?.text === "string" ? result.text : null,
    stale: result?.stale === true,
    uncertain: result?.uncertain === true,
    result,
    error: state === "error" ? transform.error ?? null : null,
  };
}

/** Le profil du document déclare-t-il un assemblage ? */
export function declaresAssembly(profiles, profileId) {
  return (Array.isArray(profiles) ? profiles : []).some((profile) => profile.id === profileId && Boolean(profile.assembly));
}

/** Libellé d'une transformation : langue demandée, sinon le français, sinon son identifiant. */
export function labelOf(transform, locale) {
  for (const language of [locale, "fr"]) {
    const text = transform?.label?.[language];
    if (typeof text === "string" && text.trim() !== "") return text;
  }
  return String(transform?.id ?? "");
}

/**
 * Où part le texte d'un bloc pour une transformation, d'après la cible résolue par le service
 * (`view.transformTargets`). `needsConsent` : la cible est distante et la transmission à ce fournisseur
 * n'a pas encore été demandée explicitement sur cet écran (`consents`).
 */
export function targetView(view, transformId, consents) {
  const target = view?.transformTargets?.[transformId];
  if (!target || typeof target.provider !== "string") return { known: false, provider: "", model: "", remote: false, needsConsent: false };
  const remote = target.local !== true;
  return {
    known: true, provider: target.provider, model: typeof target.model === "string" ? target.model : "", remote,
    needsConsent: remote && !consents?.has?.(target.provider),
  };
}

/** Valeur que transforme une transformation pour un bloc : le texte assemblé, ou le champ du bloc qu'elle déclare comme source. */
export function sourceText(block, transform) {
  if (typeof transform?.source !== "string") return typeof block?.text === "string" ? block.text : "";
  const value = block?.key?.[transform.source];
  return typeof value === "string" ? value : "";
}

/**
 * Transformations qui ont une colonne sur ce bloc : celles que le profil déclare, jamais une
 * transformation retirée. Celle qui porte sur un champ du bloc (un titre) n'a de colonne que si ce champ
 * a une valeur ou si un résultat en est gardé.
 */
export function columnsOf(view, block) {
  return (Array.isArray(view?.transforms) ? view.transforms : []).filter((transform) => {
    if (transform.retired) return false;
    if (typeof transform.source !== "string") return true;
    const kept = (block?.transforms ?? []).find((candidate) => candidate.id === transform.id)?.result;
    return sourceText(block, transform) !== "" || Boolean(kept);
  });
}

/** Résultats gardés par ce bloc pour des transformations que le profil ne déclare plus. */
export function retiredResults(view, block) {
  return (Array.isArray(view?.transforms) ? view.transforms : []).filter((transform) => transform.retired).flatMap((transform) => {
    const result = (block?.transforms ?? []).find((candidate) => candidate.id === transform.id)?.result;
    return result ? [{ id: transform.id, label: transform.label, result }] : [];
  });
}

/** Titre de l'écran d'un document : son nom et, si elle existe, sa référence. */
export function documentTitle(found) {
  const name = typeof found?.name === "string" ? found.name : "";
  const reference = typeof found?.reference === "string" ? found.reference.trim() : "";
  return reference !== "" ? `${name} — ${reference}` : name;
}
