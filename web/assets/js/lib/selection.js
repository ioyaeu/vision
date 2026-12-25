// Sélection des pages à soumettre : seules les pages cochées partent, dans l'ordre des noms.

/** Cochée par défaut, sauf une page déjà traitée (reconnue par son empreinte). */
export function defaultSelected(page) {
  return !page.known;
}

/**
 * Vrai si la page peut encore partir : ni envoyée, ni refusée, et pas déjà dans le document que l'on complète
 * (le service rendrait son travail existant).
 */
export function isSendable(page, { target, existingId }) {
  if (page.status === "sent" || page.status === "failed") return false;
  return !(target === "existing" && page.known && page.known.documentId === existingId);
}

/** Pages à envoyer, dans l'ordre d'origine : la reprise après une coupure repart de cette même liste. */
export function pagesToSend(pages, options) {
  return pages.filter((page) => page.selected === true && isSendable(page, options));
}

export function countSelected(pages, options) {
  const sendable = pages.filter((page) => isSendable(page, options));
  return { selected: sendable.filter((page) => page.selected === true).length, total: sendable.length };
}

/** Coche ou décoche tout ; `changeable[i]` faux : la case i garde son état. */
export function applyAll(selected, changeable, value) {
  return selected.map((current, index) => (changeable[index] ? value : current));
}

export function invert(selected, changeable) {
  return selected.map((current, index) => (changeable[index] ? !current : current));
}

/** Plage entre deux vignettes (Maj+clic), bornes comprises, mise à l'état de la vignette cliquée. */
export function applyRange(selected, changeable, from, to, value) {
  const low = Math.max(0, Math.min(from, to));
  const high = Math.min(selected.length - 1, Math.max(from, to));
  return selected.map((current, index) => (index >= low && index <= high && changeable[index] ? value : current));
}

/** Ce qu'il faut dire d'une page déjà traitée : relue, extraite, en cours ou en erreur ; null si elle est nouvelle. */
export function knownKind(known) {
  if (!known) return null;
  if (known.state === "done") return (known.reviews ?? 0) > 0 ? "reviewed" : "extracted";
  return known.state === "pending" || known.state === "running" ? "running" : "error";
}

export function knownSummary(pages) {
  const known = pages.filter((page) => page.known);
  return { known: known.length, total: pages.length, reviewed: known.filter((page) => knownKind(page.known) === "reviewed").length };
}

/** Raccourcis : toutes les nouvelles pages, avec (`alsoKnown`) ou sans les pages déjà traitées. */
export function selectByKnown(pages, changeable, alsoKnown) {
  return pages.map((page, index) => (changeable[index] ? !page.known || alsoKnown : page.selected === true));
}
