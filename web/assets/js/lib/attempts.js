// Essais d'une page : cible à reprendre dans le sélecteur, suivi d'un essai en cours, lecture de la comparaison.

const ACTIVE = ["pending", "running"];

/** Champs de l'API ({ provider, model?, reader?, withImage? }) qui reproduisent la cible d'un essai. */
export function attemptTarget(attempt) {
  if (!attempt || typeof attempt.provider !== "string") return null;
  if (attempt.reader) {
    return { provider: attempt.provider, model: attempt.interpreter ?? "", reader: attempt.reader, withImage: attempt.withImage === true };
  }
  return attempt.model ? { provider: attempt.provider, model: attempt.model } : { provider: attempt.provider };
}

/** Modèle à afficher : celui de la proposition, sinon celui demandé, sinon le fournisseur (son modèle par défaut). */
export function attemptModel(attempt) {
  return attempt?.usedModel || attempt?.model || attempt?.provider || "";
}

/** Vrai tant qu'un essai de la page attend ou tourne (travail complet, ou résumé de la file). */
export function hasActiveAttempt(job) {
  if (!job) return false;
  if (Array.isArray(job.attempts)) return job.attempts.some((attempt) => ACTIVE.includes(attempt.state));
  return ACTIVE.includes(job.state) || ACTIVE.includes(job.activeAttempt?.state);
}

/** Change quand un essai apparaît, disparaît ou change d'état, ou quand l'essai retenu change. */
export function attemptsSignature(job) {
  return JSON.stringify([job?.retainedAttemptId ?? null, (job?.attempts ?? []).map((attempt) => [attempt.id, attempt.state, attempt.tries ?? 0])]);
}

/** Marque d'un état de comparaison : un signe, pour que l'état se lise sans la couleur. */
export const STATUS_MARKS = { same: "=", form: "≈", different: "≠", missing: "−", extra: "+", both_empty: "" };

export function isDifference(status) {
  return status === "different" || status === "missing" || status === "extra";
}

/** Texte d'une valeur extraite ou relue ; vide pour une valeur absente. */
export function displayValue(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Lignes du tableau de comparaison : une par personne et par champ. `differs` : face à la relecture, un
 * essai au moins s'en écarte ; sans relecture, les essais ne disent pas tous la même chose.
 */
export function comparisonRows(comparison) {
  const attempts = comparison?.attempts ?? [];
  return (comparison?.persons ?? []).flatMap((person, index) => (comparison.fields ?? []).map((field) => {
    const cells = attempts.map((attempt) => {
      const cell = person.attempts?.[attempt.id];
      return { attemptId: attempt.id, present: cell?.present === true, value: cell?.values?.[field] ?? null, status: cell?.statuses?.[field] ?? null };
    });
    const differs = comparison.review
      ? cells.some((cell) => isDifference(cell.status))
      : new Set(cells.map((cell) => displayValue(cell.value).trim())).size > 1;
    return { person: index, field, inReview: person.review !== null && person.review !== undefined, review: person.review?.[field] ?? null, cells, differs };
  }));
}

/** Champs comparés et champs concordants d'un essai face à la relecture ; null sans relecture. */
export function tally(comparison, attemptId) {
  if (!comparison?.review) return null;
  let compared = 0;
  let agree = 0;
  for (const person of comparison.persons ?? []) {
    for (const status of Object.values(person.attempts?.[attemptId]?.statuses ?? {})) {
      compared++;
      if (!isDifference(status)) agree++;
    }
  }
  return { compared, agree };
}
