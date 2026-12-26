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

// --- Traductions : une carte par langue, consentement une fois, lots ---

/** Ce que ce bloc donne à transformer : au moins une source non vide (texte, ou champ d'une sortie nommée). */
export function hasSource(block, transform) {
  if (transform?.outputs && typeof transform.outputs === "object") {
    return Object.values(transform.outputs).some((output) => sourceText(block, typeof output?.source === "string" ? { source: output.source } : {}).trim() !== "");
  }
  return sourceText(block, transform).trim() !== "";
}

const isTranslation = (transform) => typeof transform?.language === "string" && !transform.retired;
const targetOf = (view, transformId) => {
  const target = view?.transformTargets?.[transformId];
  return target && typeof target.provider === "string" ? target : null;
};

/**
 * Où partent les textes de cet écran, une entrée par fournisseur (avec ses modèles), et les fournisseurs
 * distants pour lesquels la transmission n'a pas encore été autorisée (`consents`) : le consentement se
 * demande une fois par écran et par fournisseur, jamais sur chaque bouton.
 */
export function consentNeeds(view, consents) {
  const targets = [];
  for (const transform of Array.isArray(view?.transforms) ? view.transforms : []) {
    const target = transform.retired ? null : targetOf(view, transform.id);
    if (!target) continue;
    let entry = targets.find((candidate) => candidate.provider === target.provider);
    if (!entry) targets.push(entry = { provider: target.provider, models: [], remote: target.local !== true });
    if (typeof target.model === "string" && target.model !== "" && !entry.models.includes(target.model)) entry.models.push(target.model);
  }
  return { targets, pending: targets.filter((target) => target.remote && !consents?.has?.(target.provider)).map((target) => target.provider) };
}

/**
 * Ligne montrée à la fin d'un texte du bloc (règle `endFields` du profil : une signature, sortie du texte
 * à la lecture) : la valeur du champ gardé avec le bloc ; null sans la règle ou sans valeur.
 */
export function endLine(view, block, textField) {
  const field = view?.endFields?.[textField];
  const value = typeof field === "string" ? block?.key?.[field] : null;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** La même ligne dans le résultat d'une transformation : la sortie nommée qui a ce champ pour source ; null sinon. */
export function translatedEndLine(view, textField, declared, result) {
  const field = view?.endFields?.[textField];
  if (typeof field !== "string") return null;
  const name = Object.entries(declared?.outputs ?? {}).find(([, output]) => output?.source === field)?.[0];
  const value = name === undefined ? null : result?.outputs?.[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Carte d'une transformation pour un bloc. `translation` : elle déclare une langue. `title` : titre qu'aura
 * l'article dans cette langue (`text` nul : il viendra avec la traduction) et d'où il vient ; null sans
 * titre possible. `ownTitle` : titre propre du texte, traduit, quand l'article est titré autrement (par son
 * numéro). `action` nul : rien à lancer (aucune cible, ou rien à transformer). `locked` : la transmission au
 * fournisseur distant n'est pas encore autorisée sur cet écran. `manual` : date de la correction manuelle
 * que porte le résultat affiché, nul sans correction. `editable` : le résultat peut être corrigé à la main
 * (il existe, aucun calcul n'attend ni ne tourne, la transformation est toujours déclarée).
 */
export function cardView(view, block, declared, consents) {
  const found = (block?.transforms ?? []).find((transform) => transform.id === declared?.id);
  const shown = transformView(found);
  const translation = isTranslation(declared);
  const target = targetOf(view, declared?.id);
  const planned = translation ? view?.titles?.[block?.id]?.[declared.language] ?? null : null;
  const title = planned ? { text: typeof planned.text === "string" ? planned.text : null, origin: planned.origin === "translated" ? "translated" : "composed" } : null;
  const translated = typeof shown.result?.outputs?.title === "string" ? shown.result.outputs.title : null;
  const runnable = shown.action === "cancel" || (target !== null && hasSource(block, declared));
  return {
    ...shown,
    action: runnable ? shown.action : null,
    translation,
    title,
    ownTitle: translated !== null && title?.origin !== "translated" ? translated : null,
    locked: shown.action !== "cancel" && target !== null && target.local !== true && !consents?.has?.(target.provider),
    manual: shown.result?.manual ? String(shown.result.manual.at ?? "") : null,
    editable: shown.result !== null && !shown.busy && Boolean(declared) && !declared.retired,
    glossary: Array.isArray(found?.glossary) ? found.glossary : [],
    glossaryUnset: Array.isArray(found?.glossaryUnset) ? found.glossaryUnset : [],
  };
}

/**
 * Langues (transformations) à mettre en file pour ce bloc : traductions manquantes, périmées ou en erreur.
 * Une traduction corrigée à la main n'en est jamais : un lot ne la relance pas, le service la saute.
 */
export function blockTranslationPlan(view, block) {
  return (Array.isArray(view?.transforms) ? view.transforms : []).filter((transform) => {
    if (!isTranslation(transform) || !targetOf(view, transform.id) || !hasSource(block, transform)) return false;
    const found = (block?.transforms ?? []).find((candidate) => candidate.id === transform.id);
    const state = found?.state ?? "absent";
    if (found?.result?.manual) return false;
    return state === "absent" || state === "stale" || state === "error";
  }).map((transform) => transform.id);
}

const isDoubtful = (block) => isUncertain(block) || Object.values(block?.extraTexts ?? {}).some((extra) => extra?.complete === false);

/**
 * « Traduire tous les blocs complets » : blocs qui partiraient et nombre de traductions ; `doubtful` : blocs
 * incertains ou incomplets qui ont quelque chose à traduire, exclus sauf `includeDoubtful`. `languages` :
 * nombre de traductions que déclare le profil (0 : rien à proposer).
 */
export function translationPlan(view, { includeDoubtful = false } = {}) {
  const plan = { blocks: [], count: 0, doubtful: [], languages: (Array.isArray(view?.transforms) ? view.transforms : []).filter(isTranslation).length };
  for (const block of Array.isArray(view?.blocks) ? view.blocks : []) {
    const wanted = blockTranslationPlan(view, block);
    if (wanted.length === 0) continue;
    if (isDoubtful(block)) plan.doubtful.push({ id: block.id, title: block.title });
    if (isDoubtful(block) && !includeDoubtful) continue;
    plan.blocks.push(block.id);
    plan.count += wanted.length;
  }
  return plan;
}
