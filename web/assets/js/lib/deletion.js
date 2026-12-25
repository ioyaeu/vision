// Suppression de documents et de pages : comptes annoncés avant de confirmer, garde-fou des relectures,
// sélection dans la file.

const EMPTY = { documents: 0, pages: 0, extractions: 0, reviews: 0 };
const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);

/** Ce que la suppression d'un document emporte, d'après `GET documents/:id`. */
export function documentCounts(document) {
  const counts = document?.counts ?? {};
  return { documents: 1, pages: count(counts.pages), extractions: count(counts.extractions), reviews: count(counts.reviews) };
}

/** Ce que la suppression d'une page emporte, d'après son travail ; sa dernière page emporte le document. */
export function pageCounts(job) {
  return {
    documents: job?.progress?.total === 1 ? 1 : 0,
    pages: 1,
    extractions: job?.extraction ? 1 : 0,
    reviews: Array.isArray(job?.reviews) ? job.reviews.length : count(job?.reviews),
  };
}

export function sumCounts(list) {
  return list.reduce((sum, item) => ({
    documents: sum.documents + count(item.documents),
    pages: sum.pages + count(item.pages),
    extractions: sum.extractions + count(item.extractions),
    reviews: sum.reviews + count(item.reviews),
  }), EMPTY);
}

/** Avec des relectures, la suppression exige la case supplémentaire. */
export function canConfirm(counts, acknowledged) {
  return count(counts?.reviews) === 0 || acknowledged === true;
}

/** État de « tout sélectionner » : seuls les documents affichés comptent. */
export function selectionState(shown, selected) {
  const picked = shown.filter((id) => selected.has(id)).length;
  if (picked === 0) return "none";
  return picked === shown.length ? "all" : "some";
}

/** Tout cocher ; si tout l'est déjà, tout décocher. */
export function toggleAll(shown, selected) {
  return new Set(selectionState(shown, selected) === "all" ? [] : shown);
}

/** Un document qui n'est plus affiché quitte la sélection : on ne supprime que ce que l'on voit. */
export function pruneSelection(selected, shown) {
  const visible = new Set(shown);
  return new Set([...selected].filter((id) => visible.has(id)));
}
