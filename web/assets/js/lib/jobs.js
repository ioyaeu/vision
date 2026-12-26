// Règles de la file et de la relecture, calculées à partir des résumés rendus par l'API.

/** Terminé sans relecture. */
export function needsReview(job) {
  return job.state === "done" && !(job.reviews > 0);
}

/** État présenté : l'état du travail, « review » (à relire) ou « reviewed » (relu) s'il est terminé. */
export function displayState(job) {
  if (job.state !== "done") return job.state;
  return needsReview(job) ? "review" : "reviewed";
}

const ACTIVE = ["pending", "running"];

/** Un travail en attente ou en cours, ou dont une relance n'a pas encore abouti. */
export function hasActive(jobs) {
  return jobs.some((job) => ACTIVE.includes(job.state) || ACTIVE.includes(job.activeAttempt?.state));
}

/** La liste ne se rafraîchit que s'il reste du travail (essais ou transformations de blocs) et si l'onglet est visible. */
export function shouldRefresh({ jobs, queue, visible }) {
  if (!visible) return false;
  return hasActive(jobs) || Boolean(queue && (queue.pending > 0 || queue.current || queue.transforms || queue.publications));
}

const FILTERS = {
  all: [{}],
  review: [{ state: "done", reviewed: "false" }],
  active: [{ state: "running" }, { state: "pending" }],
  error: [{ state: "error" }],
};

/** Paramètres des requêtes « GET /jobs » d'un filtre ; « en cours » réunit deux états. */
export function queriesFor(filter, search, documentId = null) {
  const q = String(search ?? "").trim();
  return (FILTERS[filter] ?? FILTERS.all).map((query) => ({
    ...query, ...(q !== "" && { q }), ...(documentId !== null && documentId !== undefined && { document: documentId }),
  }));
}

/**
 * Adresse de la file pour un filtre et, s'il y en a un, le document montré seul (par son identifiant).
 * Le texte recherché n'y figure jamais : l'adresse reste dans l'historique du navigateur.
 */
export function queueHash(filter, documentId) {
  const query = new URLSearchParams();
  if (filter && filter !== "all") query.set("filtre", filter);
  if (documentId !== null && documentId !== undefined) query.set("document", String(documentId));
  const text = query.toString();
  return text ? `#/travaux?${text}` : "#/travaux";
}

/** Travaux groupés par document, le document le plus récent en haut, les pages dans l'ordre. */
export function groupByDocument(jobs) {
  const groups = new Map();
  for (const job of jobs) {
    let group = groups.get(job.documentId);
    if (!group) {
      group = { documentId: job.documentId, name: job.documentName ?? "", reference: job.documentReference ?? "", jobs: [] };
      groups.set(job.documentId, group);
    }
    group.jobs.push(job);
  }
  const list = [...groups.values()];
  for (const group of list) group.jobs.sort((a, b) => a.pageIndex - b.pageIndex || a.id - b.id);
  return list.sort((a, b) => b.documentId - a.documentId);
}

/** Travail à relire suivant : pages suivantes du même document, puis le plus ancien ailleurs. */
export function nextToReview(jobs, current) {
  const candidates = jobs.filter((job) => job.id !== current.id && needsReview(job));
  const later = candidates
    .filter((job) => job.documentId === current.documentId && job.pageIndex > current.pageIndex)
    .sort((a, b) => a.pageIndex - b.pageIndex);
  if (later.length > 0) return later[0].id;
  const oldest = candidates.sort((a, b) => a.id - b.id);
  return oldest.length > 0 ? oldest[0].id : null;
}

/** Page voisine dans le même document (delta : -1 ou 1), ou null au bord. */
export function neighbor(jobs, id, delta) {
  const current = jobs.find((job) => job.id === id);
  if (!current) return null;
  const pages = jobs
    .filter((job) => job.documentId === current.documentId)
    .sort((a, b) => a.pageIndex - b.pageIndex || a.id - b.id);
  const target = pages[pages.indexOf(current) + delta];
  return target ? target.id : null;
}

const unescapePointer = (part) => part.replace(/~1/g, "/").replace(/~0/g, "~");

/**
 * Range les messages d'une relecture refusée (« /0/champ : message ») par fiche et par champ.
 * Ce qui ne désigne pas un champ reste dans « general », tel quel.
 */
export function fieldErrors(details, multiple) {
  const result = { fields: [], general: [] };
  if (details === undefined || details === null) return result;
  for (const detail of Array.isArray(details) ? details : [details]) {
    const text = typeof detail === "string" ? detail : JSON.stringify(detail);
    const match = /^(\/\S*) : (.*)$/s.exec(text);
    const parts = match ? match[1].split("/").slice(1).map(unescapePointer) : [];
    if (match && multiple && parts.length === 2 && /^\d+$/.test(parts[0]) && parts[1] !== "") {
      result.fields.push({ index: Number(parts[0]), name: parts[1], message: match[2] });
    } else if (match && !multiple && parts.length === 1 && parts[0] !== "") {
      result.fields.push({ index: 0, name: parts[0], message: match[2] });
    } else {
      result.general.push(text);
    }
  }
  return result;
}

/** Réponse brute d'une extraction : en double passe, un JSON { transcription, answer }. */
export function parseRaw(raw) {
  const text = typeof raw === "string" ? raw : "";
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)
      && typeof parsed.transcription === "string" && "answer" in parsed) {
      const answer = typeof parsed.answer === "string" ? parsed.answer : JSON.stringify(parsed.answer, null, 2);
      return { transcription: parsed.transcription, answer };
    }
  } catch {
    // Pas du JSON : la réponse est rendue telle quelle.
  }
  return { transcription: null, answer: text };
}

/**
 * Temps restant estimé : travaux en attente multipliés par la durée médiane du modèle en cours
 * (à défaut, la moyenne des médianes connues), plus le reste du travail en cours. null sans mesure.
 */
export function estimateRemainingMs(queue, now) {
  if (!queue || !(queue.pending > 0 || queue.current)) return null;
  const medians = Object.values(queue.medianDurationMs ?? {}).filter((value) => typeof value === "number" && value > 0);
  if (medians.length === 0) return null;
  const known = queue.current?.model === undefined ? undefined : queue.medianDurationMs[queue.current.model];
  const median = typeof known === "number" && known > 0 ? known : medians.reduce((sum, value) => sum + value, 0) / medians.length;
  let total = queue.pending * median;
  if (queue.current) {
    const elapsed = now - Date.parse(queue.current.startedAt);
    total += Math.max(0, median - (Number.isFinite(elapsed) ? elapsed : 0));
  }
  return Math.round(total);
}
