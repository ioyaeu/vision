// Découpage d'un envoi en lots qui tiennent dans une requête.

/** Marge par page pour le nom et l'enveloppe JSON. */
const ENVELOPE = 512;

/**
 * Le service refuse une requête de plus de quatre images de taille maximale (120 Mo par défaut).
 * On reste loin en dessous : des lots courts gardent l'interface réactive et font démarrer le traitement tôt.
 */
export const DEFAULT_LIMITS = Object.freeze({ maxBytes: 24 * 1024 * 1024, maxCount: 20 });

/** Taille d'une page dans la requête : image en base64, nom et enveloppe. */
export function encodedSize(item) {
  return 4 * Math.ceil(item.size / 3) + (item.name ?? "").length * 3 + ENVELOPE;
}

/** Lots dans l'ordre des pages. Une page plus grosse que la limite part seule. */
export function planBatches(items, limits = {}) {
  const { maxBytes, maxCount } = { ...DEFAULT_LIMITS, ...limits };
  const batches = [];
  let batch = [];
  let bytes = 0;
  for (const item of items) {
    const size = encodedSize(item);
    if (batch.length > 0 && (bytes + size > maxBytes || batch.length >= maxCount)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Coupe en deux un lot refusé pour sa taille ; un lot d'une page reste entier. */
export function splitBatch(batch) {
  if (batch.length < 2) return [batch];
  const middle = Math.ceil(batch.length / 2);
  return [batch.slice(0, middle), batch.slice(middle)];
}
