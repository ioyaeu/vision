// Écran du document et onglet Publication : règles d'affichage, calculées à partir des réponses de l'API.

const STATES = ["to_translate", "translating", "translation_stale", "ready", "draft", "online", "modified", "attached", "blocked"];
// Une pastille de couleur accompagne toujours le libellé de l'état, jamais l'inverse.
const BADGES = {
  to_translate: "neutral", translating: "accent", translation_stale: "warning", ready: "accent", draft: "success",
  online: "success", modified: "warning", attached: "neutral", blocked: "danger",
};

const profileOf = (profiles, profileId) => (Array.isArray(profiles) ? profiles : []).find((profile) => profile.id === profileId);

/** Le profil du document déclare-t-il un gabarit de publication ? */
export function declaresPublish(profiles, profileId) {
  const profile = profileOf(profiles, profileId);
  return Boolean(profile?.assembly && profile.publish);
}

/** Onglets de l'écran d'un document : Pages toujours, les blocs si le profil assemble, Publication s'il publie. */
export function tabsFor(profiles, profileId) {
  const profile = profileOf(profiles, profileId);
  return ["pages", ...(profile?.assembly ? ["blocks"] : []), ...(profile?.assembly && profile.publish ? ["publication"] : [])];
}

/** Onglet qu'atteint une touche depuis l'onglet courant ; null : la touche ne déplace pas. */
export function nextTab(tabs, current, key) {
  const index = tabs.indexOf(current);
  if (key === "Home") return tabs[0] ?? null;
  if (key === "End") return tabs.at(-1) ?? null;
  if (key === "ArrowRight") return tabs[(index + 1) % tabs.length] ?? null;
  if (key === "ArrowLeft") return tabs[(index - 1 + tabs.length) % tabs.length] ?? null;
  return null;
}

/** Nom d'un bloc selon le profil (« ordre », « ordres ») ; null si le profil n'en donne pas. */
export function blockWord(label, locale, count) {
  const forms = label?.[locale] ?? label?.fr;
  if (!forms) return null;
  const form = new Intl.PluralRules(label?.[locale] ? locale : "fr").select(count) === "one" ? forms.one : forms.other;
  return typeof form === "string" && form !== "" ? form : null;
}

const ONLINE = ["publish", "future", "private", "pending"];

/**
 * Statut d'un article qui n'est plus un brouillon, tel que l'écran le nomme : « publish » (en ligne),
 * « future » (programmé), « private », « pending », « other » pour tout autre statut ; null pour un
 * brouillon, un article disparu ou inconnu. Le statut relu au dernier envoi l'emporte sur celui gardé.
 */
export function onlineKind(cell) {
  const late = cell?.outcome?.reason === "online_article" || cell?.outcome?.reason === "provisional_changed" ? cell.outcome.status : undefined;
  const status = typeof late === "string" ? late : cell?.article?.status;
  if (typeof status !== "string" || status === "" || status === "draft" || status === "missing") return null;
  return ONLINE.includes(status) ? status : "other";
}

/**
 * Ce qu'il faut montrer d'une langue pour un bloc : état, pastille, raisons (blocages puis dernière issue
 * non aboutie), articles équivalents trouvés, et ce qu'on peut faire.
 */
export function cellView(cell) {
  const state = STATES.includes(cell?.state) ? cell.state : "blocked";
  const reasons = (Array.isArray(cell?.blockers) ? cell.blockers : []).map(({ code, detail }) => ({ code, detail }));
  const outcome = cell?.outcome ?? null;
  if (outcome && typeof outcome.reason === "string" && !reasons.some((reason) => reason.code === outcome.reason)) {
    reasons.push({ code: outcome.reason, detail: outcome.detail ?? "", ...(typeof outcome.message === "string" && { message: outcome.message }) });
  }
  const translation = cell?.translation ?? null;
  return {
    state,
    badge: BADGES[state],
    label: `publication.state.${state}`,
    reasons,
    candidates: Array.isArray(outcome?.candidates) ? outcome.candidates : [],
    categories: Array.isArray(outcome?.categories) ? outcome.categories : [],
    /** L'article existe et son contenu a changé depuis le dernier envoi. */
    outdated: cell?.action === "update" && Boolean(cell?.article) && state !== "attached",
    canPublish: cell?.action === "create" || cell?.action === "update",
    /** L'article n'est plus un brouillon : un envoi remplacerait un contenu en ligne, programmé, privé ou en attente. */
    online: onlineKind(cell),
    /** « run » : à traduire ; « redo » : une traduction existe ; null : rien à lancer (aucune traduction, ou en cours). */
    translate: translation === null || translation === "pending" ? null : translation === "absent" || translation === "error" ? "run" : "redo",
    article: cell?.article ?? null,
    /** Article en ligne à un autre jour que celui de son ordre : `{ site, expected }` ; null sinon. */
    lostDate: typeof cell?.lostDate?.site === "string" && typeof cell.lostDate.expected === "string" ? { site: cell.lostDate.site, expected: cell.lostDate.expected } : null,
  };
}

/** Articles en ligne dont la date est perdue, un par ligne : `{ id, title, language, site, expected }`. */
export const lostDatesOf = (view) => (view?.blocks ?? []).flatMap((block) => (view.languages ?? []).flatMap((language) => {
  const { lostDate } = cellView(block.languages?.[language]);
  return lostDate ? [{ id: block.id, title: block.title, language, ...lostDate }] : [];
}));

/** Raisons connues des articles laissés tels quels au rétablissement des dates ; une autre est dite « other ». */
const DATE_REASONS = ["busy", "remote_missing", "not_online", "changed", "protected_html", "future_date", "refused", "went_offline", "content_changed"];
/** Nombre d'articles laissés par raison, dans l'ordre où elles se présentent : `[["changed", 2], …]`. */
export function skippedByReason(skipped) {
  const counts = new Map();
  for (const { reason } of Array.isArray(skipped) ? skipped : []) {
    const known = DATE_REASONS.includes(reason) ? reason : "other";
    counts.set(known, (counts.get(known) ?? 0) + 1);
  }
  return [...counts];
}

/** Confirmations explicites qu'un envoi de cette langue demande : état du bloc, puis ce que le site a répondu. */
export function confirmationsFor(block, cell) {
  const reason = cell?.outcome?.reason;
  const article = cell?.article;
  return [
    ...(block?.uncertain ? ["uncertain"] : []),
    ...((block?.unreviewed ?? []).length > 0 ? ["unreviewed"] : []),
    ...(cell?.state === "modified" || reason === "modified_remotely" || reason === "attached_untouched" || reason === "provisional_changed" || (cell?.state === "attached" && article?.attached) ? ["overwrite"] : []),
    // Remplacer un contenu qui n'est plus un brouillon : confirmation nommée, redemandée à chaque envoi.
    ...(cell?.action && onlineKind(cell) !== null ? ["online"] : []),
    ...(reason === "categories_missing" ? ["createCategories"] : []),
    // Un équivalent existe sur le site : en créer un autre quand même se confirme (le rattacher se fait par son bouton).
    ...(reason === "equivalent_found" && !article ? ["createAnyway"] : []),
  ];
}

/** Relecture d'un bloc : incertain d'abord, sinon pages restant à relire, sinon relu. */
export function reviewView(block) {
  const pages = (block?.unreviewed ?? []).length;
  if (block?.uncertain) return { state: "uncertain", badge: "danger", pages };
  return pages > 0 ? { state: "unreviewed", badge: "warning", pages } : { state: "reviewed", badge: "success", pages: 0 };
}

/**
 * « Publier tous les blocs prêts » : ce qui partira et ce qui est bloqué, tout ou rien par bloc.
 * `confirm` : confirmations cochées ; `confirmations` : nombre de blocs que chacune ferait partir.
 */
export function batchPlan(view, confirm) {
  const plan = { ready: [], blocked: [], upToDate: [], online: [], confirmations: { uncertain: 0, unreviewed: 0, online: 0 } };
  const languages = Array.isArray(view?.languages) ? view.languages : [];
  for (const block of Array.isArray(view?.blocks) ? view.blocks : []) {
    const cells = languages.map((language) => block.languages?.[language]).filter(Boolean);
    const reasons = cells.flatMap((cell) => (Array.isArray(cell.blockers) ? cell.blockers : []));
    if (block.job?.state === "pending" || block.job?.state === "running") reasons.push({ code: "busy" });
    if (reasons.length === 0 && cells.every((cell) => cell.action === null)) {
      plan.upToDate.push(block.id);
      continue;
    }
    // Articles du bloc qui ne sont plus des brouillons et qu'un envoi remplacerait : nommés, jamais envoyés sans « online ».
    const live = reasons.length > 0 ? [] : languages.filter((language) => block.languages?.[language]?.action && onlineKind(block.languages[language]) !== null)
      .map((language) => ({ id: block.id, title: block.title, language, status: block.languages[language].article?.status ?? "" }));
    plan.online.push(...live);
    const needs = reasons.length > 0 ? [] : [...(block.uncertain ? ["uncertain"] : []), ...((block.unreviewed ?? []).length > 0 ? ["unreviewed"] : []), ...(live.length > 0 ? ["online"] : [])];
    for (const need of needs) plan.confirmations[need] += 1;
    const missing = needs.filter((need) => !confirm?.[need]);
    if (reasons.length === 0 && missing.length === 0) {
      plan.ready.push({ id: block.id, title: block.title, languages: languages.filter((language) => block.languages?.[language]?.action) });
    } else {
      const unique = [...reasons, ...missing.map((code) => ({ code }))]
        .filter((reason, index, all) => all.findIndex((other) => other.code === reason.code && other.detail === reason.detail) === index);
      plan.blocked.push({ id: block.id, title: block.title, reasons: unique });
    }
  }
  return plan;
}

/** Vrai tant qu'une publication ou une traduction attend ou tourne : l'écran se rafraîchit. */
export function isBusy(view) {
  return (Array.isArray(view?.blocks) ? view.blocks : []).some((block) =>
    block.job?.state === "pending" || block.job?.state === "running" ||
    Object.values(block.languages ?? {}).some((cell) => cell?.state === "translating"));
}

/** Adresse d'un article, seulement si c'est une adresse http(s) complète ; null sinon : aucun autre schéma d'adresse n'est admis. */
export function safeLink(link) {
  if (typeof link !== "string") return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? link : null;
  } catch {
    return null;
  }
}

/** Rubriques propres à un site, saisies « Mère > Fille ; Autre ». */
export function parseSiteCategories(text) {
  return String(text ?? "").split(";").map((item) => item.trim()).filter(Boolean).map((item) => {
    const parts = item.split(">").map((part) => part.trim()).filter(Boolean);
    return parts.length > 1 ? { name: parts.at(-1), parent: parts.at(-2) } : { name: parts[0] ?? item };
  });
}

export function siteCategoriesText(categories) {
  return (Array.isArray(categories) ? categories : []).map((category) => (category.parent ? `${category.parent} > ${category.name}` : category.name)).join(" ; ");
}
