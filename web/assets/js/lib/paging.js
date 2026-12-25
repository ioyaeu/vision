// Chargement progressif de la file. L'API trie par identifiant croissant : on lit d'abord la fin (les
// plus récents), puis on remonte. Le rafraîchissement périodique ne relit que cette fin.

/** Première fenêtre : les `size` travaux les plus récents ; null si la liste est vide. */
export function firstWindow(total, size) {
  if (!(total > 0)) return null;
  return { offset: Math.max(0, total - size), limit: Math.min(size, total) };
}

/** Fenêtre précédant ce qui est chargé à partir du rang `start` ; null quand tout est chargé. */
export function olderWindow(start, size) {
  if (!(start > 0)) return null;
  return { offset: Math.max(0, start - size), limit: Math.min(size, start) };
}

/**
 * Fusionne la fin relue d'une requête dans les lignes chargées (`Map` identifiant → { job, source }).
 * Les lignes de cette requête que la fin relue aurait dû contenir et qui n'y sont plus (supprimées, ou ne
 * répondant plus au filtre) sont retirées ; les plus anciennes sont gardées telles quelles. `covered` :
 * la fin relue est toute la requête. Rend les nouvelles lignes et les identifiants relus, sans modifier l'entrée.
 */
export function mergeTail(entries, source, tail, covered) {
  const fresh = new Set(tail.map((job) => job.id));
  const floor = covered || tail.length === 0 ? (covered ? -Infinity : Infinity) : Math.min(...fresh);
  const merged = new Map();
  for (const [id, entry] of entries) {
    if (entry.source === source && id >= floor && !fresh.has(id)) continue;
    merged.set(id, entry);
  }
  for (const job of tail) merged.set(job.id, { job, source });
  return { entries: merged, touched: fresh };
}

const isRunning = (job) => job.state === "running" || job.activeAttempt?.state === "running";

/** Lignes affichées « en cours » que le rafraîchissement n'a pas relues : leur état a pu changer. */
export function staleRunning(entries, touched) {
  return [...entries].filter(([id, entry]) => !touched.has(id) && isRunning(entry.job)).map(([id]) => id);
}

const isActive = (job) => ["pending", "running"].includes(job.state) || ["pending", "running"].includes(job.activeAttempt?.state);

/** Vrai si le travail répond au filtre de la file (pour une ligne relue seule). */
export function matchesFilter(job, filter) {
  if (filter === "review") return job.state === "done" && !(job.reviews > 0);
  if (filter === "active") return isActive(job);
  if (filter === "error") return job.state === "error";
  return true;
}

/** Résumé de file tiré du détail d'un travail (`GET jobs/:id`) : ni données, ni réponses brutes. */
export function summaryOf(detail) {
  const { extraction, reviews, errors, attempts, progress, diff, ...rest } = detail;
  const list = Array.isArray(attempts) ? attempts : [];
  const waiting = list.filter((attempt) => attempt.id !== detail.retainedAttemptId && ["pending", "running"].includes(attempt.state))
    .sort((a, b) => (b.state === "running") - (a.state === "running") || a.id - b.id)[0];
  return {
    ...rest,
    reviews: Array.isArray(reviews) ? reviews.length : reviews ?? 0,
    errors: (errors ?? []).map(({ code, message, at }) => ({ code, message, at })),
    attemptCount: list.length,
    ...(waiting && { activeAttempt: { id: waiting.id, state: waiting.state, provider: waiting.provider, ...(waiting.model !== undefined && { model: waiting.model }) } }),
  };
}

/**
 * Charge la suite tant que la fin de la liste est proche de la zone visible et qu'il reste à charger,
 * une requête à la fois : `poke()` pendant un chargement rend le chargement en cours.
 * Un échec de `load` arrête la boucle et rejette.
 */
export function createAutoLoader({ load, hasMore, isNear }) {
  let running = null;
  async function loop() {
    while (hasMore() && isNear()) await load();
  }
  return {
    poke() {
      running ??= loop().finally(() => {
        running = null;
      });
      return running;
    },
    get busy() {
      return running !== null;
    },
  };
}
