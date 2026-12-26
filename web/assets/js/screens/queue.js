// File des travaux : avancement, filtre, recherche, liste groupée par document, chargée au fil du défilement.
import { confirmDeletion } from "../confirm-delete.js";
import { badge, clear, h, rerunButton, trashButton } from "../dom.js";
import { attemptTarget } from "../lib/attempts.js";
import { declaresAssembly } from "../lib/blocks.js";
import { blockWord, declaresPublish } from "../lib/publication.js";
import { documentCounts, pruneSelection, selectionState, sumCounts, toggleAll } from "../lib/deletion.js";
import { formatDuration, formatNumber } from "../lib/format.js";
import { displayState, estimateRemainingMs, groupByDocument, queriesFor, queueHash, shouldRefresh } from "../lib/jobs.js";
import { errorMessage } from "../lib/messages.js";
import { commonTarget } from "../lib/models.js";
import { createAutoLoader, firstWindow, matchesFilter, mergeTail, olderWindow, staleRunning, summaryOf } from "../lib/paging.js";
import { openRerunDialog } from "../rerun-dialog.js";

const PAGE = 100;
/** Recouvrement d'une fenêtre plus ancienne avec ce qui est chargé : une ligne décalée entre-temps n'est pas sautée. */
const OVERLAP = 20;
/** Distance à la fin de la liste, en pixels, sous laquelle la suite se charge. */
const NEAR = 600;
const REFRESH_MS = 5000;
/** Lignes « en cours » hors de la partie rafraîchie, relues une à une : autant par passage, au plus. */
const STALE_AT_ONCE = 10;
const FILTERS = ["all", "review", "active", "error"];
/** Comptes demandés avant de confirmer : autant de requêtes à la fois, au plus. */
const COUNTS_AT_ONCE = 20;
/** Plafonds du service pour une suppression et pour une relance groupées. */
const MAX_DELETE = 500;
const MAX_RERUN = 500;
const BADGE = { pending: "neutral", running: "accent", review: "warning", reviewed: "success", error: "danger", cancelled: "neutral" };

export function mount(root, ctx, route) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let filter = FILTERS.includes(route.query.get("filtre")) ? route.query.get("filtre") : "all";
  // Le texte recherché ne vit que dans le champ : il n'est jamais écrit dans l'adresse (historique du navigateur).
  // Une ancienne adresse qui le portait est encore lue, puis nettoyée.
  let search = (route.query.get("q") ?? "").replace(/\p{Cc}/gu, " ").slice(0, 200);
  /** Document montré seul (lien « voir ce document dans la file ») : par son identifiant, jamais par son nom. */
  let onlyDocument = /^[1-9]\d{0,14}$/.test(route.query.get("document") ?? "") ? Number(route.query.get("document")) : null;
  /** Fournisseurs distants pour lesquels la transmission a été demandée explicitement sur cet écran. */
  const consents = new Set();
  /** Lignes chargées : identifiant → { job, source } ; `sources` : une par requête du filtre. */
  let entries = new Map();
  let sources = [];
  let jobs = [];
  let queue = null;
  let timer = null;
  let ticker = null;
  let searchTimer = null;
  let destroyed = false;
  let generation = 0;
  let loadingOlder = null;
  let olderFailed = false;
  /** Groupes affichés : identifiant de document → { element, snapshot }. */
  const rendered = new Map();
  // Profils du service : un document dont le profil déclare un assemblage reçoit un lien vers ses blocs.
  let profiles = [];
  ctx.profiles().then((found) => {
    if (destroyed) return;
    profiles = found;
    // Les groupes déjà affichés sont redessinés, avec leur lien.
    for (const known of rendered.values()) known.snapshot = "";
    if (jobs.length > 0) render();
  }).catch(() => {});
  /** Blocs et blocs publiés des documents dont le profil publie : identifiant → { blocks, published }, demandés une fois par affichage. */
  const publicationCounts = new Map();
  function loadPublicationCounts(documentId) {
    if (publicationCounts.has(documentId)) return;
    publicationCounts.set(documentId, null);
    api.document(documentId).then((found) => {
      if (destroyed || !found.publication) return;
      publicationCounts.set(documentId, found.publication);
      const known = rendered.get(documentId);
      if (known) known.snapshot = "";
      render();
    }).catch(() => publicationCounts.delete(documentId));
  }
  /** Documents et pages cochés (identifiants), et ce qui est affiché, dans l'ordre de la liste. */
  let selected = new Set();
  let selectedPages = new Set();
  let shownDocuments = [];
  let busy = false;

  ctx.setTitle(t("queue.title"));

  // --- Avancement ---
  const progressText = h("p", { class: "progress__current" });
  const progressDetail = h("p", { class: "progress__detail" });
  const progressBadge = h("div", { class: "progress__badge" });
  const pauseButton = h("button", { type: "button", class: "btn", hidden: true, onclick: togglePause });
  const progress = h("section", { class: "card progress", "aria-label": t("queue.progress") },
    h("div", { class: "progress__text" }, progressBadge, progressText, progressDetail), pauseButton);

  // --- Filtre et recherche ---
  const segmented = h("fieldset", { class: "segmented" }, h("legend", { class: "visually-hidden", text: t("queue.filter") }),
    FILTERS.map((value) => {
      const id = `filter-${value}`;
      return [
        h("input", { type: "radio", name: "filter", id, value, class: "segmented__input", checked: value === filter, onchange: () => setFilter(value) }),
        h("label", { for: id, class: "segmented__label", text: t(`queue.filter.${value}`) }),
      ];
    }));
  const searchInput = h("input", {
    type: "search", id: "queue-search", class: "input", value: search, placeholder: t("queue.search.placeholder"),
    autocomplete: "off", spellcheck: "false",
    oninput: () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => setSearch(searchInput.value), 300);
    },
  });
  const toolbar = h("div", { class: "queue__toolbar" }, segmented,
    h("div", { class: "queue__search" }, h("label", { for: "queue-search", class: "visually-hidden", text: t("queue.search") }), searchInput));
  const onlyNotice = h("p", { class: "notice notice--info queue__only", hidden: onlyDocument === null },
    h("span", { text: t("queue.only", { id: onlyDocument ?? "" }) }), " ",
    h("button", { type: "button", class: "btn btn--small", text: t("queue.only.clear"), dataset: { key: "only-clear" }, onclick: () => {
      onlyDocument = null;
      onlyNotice.hidden = true;
      syncHash();
      restart();
      searchInput.focus();
    } }));

  // --- Sélection de documents et de pages : la barre d'actions n'apparaît qu'avec une sélection ---
  const selectAll = h("input", {
    type: "checkbox", id: "queue-select-all", dataset: { key: "select-all" },
    onchange: () => {
      selected = toggleAll(shownDocuments, selected);
      for (const box of list.querySelectorAll("input[data-document]")) box.checked = selected.has(Number(box.dataset.document));
      renderSelection();
    },
  });
  const selectedCount = h("p", { class: "queue__selected", "aria-live": "polite" });
  const rerunSelection = rerunButton({
    label: t("queue.rerun"), title: t("queue.rerun.selection.hint"), key: "rerun-selection", onclick: () => rerunSelected(),
  });
  const deleteSelection = trashButton({
    title: t("queue.delete.selection"), ariaLabel: t("queue.delete.selection"), label: t("queue.delete.short"), key: "delete-selection",
    onclick: () => removeDocuments(shownDocuments.filter((id) => selected.has(id)), "delete-selection"),
  });
  const actions = h("div", { class: "queue__actions", role: "group", "aria-label": t("queue.selection"), hidden: true },
    selectedCount, rerunSelection, deleteSelection);
  const selection = h("div", { class: "queue__selection", hidden: true },
    h("div", { class: "check" }, selectAll, h("label", { for: "queue-select-all", text: t("queue.select.all") })), actions);

  const status = h("p", { class: "queue__count", "aria-live": "polite" });
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const empty = h("div", { class: "card empty", hidden: true });
  const list = h("div", { class: "queue__list" });
  // Fin de liste : la suite se charge quand elle approche de la zone visible ; le bouton reste le repli au clavier.
  const sentinel = h("div", { class: "queue__sentinel", "aria-hidden": "true" });
  const loading = h("p", { class: "queue__loading", role: "status", "aria-live": "polite" });
  const more = h("button", { type: "button", class: "btn", hidden: true, text: t("queue.more"), onclick: () => loadOlder().catch(() => {}) });
  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("queue.title") });

  root.append(h("div", { class: "page queue" }, heading, progress, toolbar, onlyNotice, alert, selection, status, empty, list,
    sentinel, h("div", { class: "queue__more" }, loading, more)));

  function syncHash() {
    ctx.replaceHash(queueHash(filter, onlyDocument));
  }
  if (route.query.has("q")) syncHash();

  function setFilter(value) {
    filter = value;
    syncHash();
    restart();
  }

  function setSearch(value) {
    // Le service refuse les caractères de contrôle dans une recherche.
    const cleaned = value.replace(/\p{Cc}/gu, " ").slice(0, 200);
    if (cleaned === search) return;
    search = cleaned;
    syncHash();
    restart();
  }

  // --- Chargement : la fin de chaque requête d'abord (les plus récents), puis en remontant ---
  const hasMore = () => !olderFailed && sources.some((source) => source.start > 0);
  const totalOf = () => sources.reduce((sum, source) => sum + source.total, 0);
  const isNear = () => !destroyed && document.visibilityState === "visible" && sentinel.getBoundingClientRect().top < window.innerHeight + NEAR;

  /** Total d'une requête. */
  async function probe(query) {
    const result = await api.jobs({ ...query, limit: 1, offset: 0 });
    return typeof result.total === "number" ? result.total : (result.jobs ?? []).length;
  }

  /** Travaux d'une fenêtre, par tranches que l'API accepte. */
  async function fetchWindow(query, window) {
    const found = [];
    for (let offset = window.offset; offset < window.offset + window.limit; offset += 1000) {
      const limit = Math.min(1000, window.offset + window.limit - offset);
      const page = (await api.jobs({ ...query, limit, offset })).jobs ?? [];
      found.push(...page);
      if (page.length < limit) break;
    }
    return found;
  }

  /** Les `count(source)` travaux les plus récents de chaque requête. */
  async function fetchTails(count) {
    return Promise.all(sources.map(async (source, index) => {
      const total = await probe(source.query);
      const window = firstWindow(total, count(index));
      return { total, window, tail: window ? await fetchWindow(source.query, window) : [] };
    }));
  }

  /** Filtre ou recherche changés : tout repart du début. */
  function restart() {
    sources = queriesFor(filter, search, onlyDocument).map((query) => ({ query, total: 0, start: 0 }));
    entries = new Map();
    olderFailed = false;
    return reload(() => PAGE);
  }

  /** Relit tout ce qui est chargé (après une action : relance, annulation, suppression). */
  function reloadAll() {
    const loaded = sources.map((_source, index) => [...entries.values()].filter((entry) => entry.source === index).length);
    return reload((index) => Math.max(PAGE, loaded[index]));
  }

  async function reload(count) {
    const mine = ++generation;
    clearTimeout(timer);
    try {
      const [queueState, tails] = await Promise.all([api.queue().catch(() => null), fetchTails(count)]);
      if (destroyed || mine !== generation) return;
      queue = queueState;
      const fresh = new Map();
      tails.forEach(({ total, window, tail }, index) => {
        Object.assign(sources[index], { total, start: window?.offset ?? 0 });
        for (const job of tail) fresh.set(job.id, { job, source: index });
      });
      entries = fresh;
      olderFailed = false;
      alert.hidden = true;
      render();
    } catch (error) {
      if (destroyed || mine !== generation) return;
      alert.textContent = errorMessage(t, error);
      alert.hidden = false;
    }
    schedule();
    auto.poke().catch(() => {});
  }

  /**
   * Rafraîchissement périodique : seule la partie récente est relue. Les lignes plus anciennes restent en
   * place ; celles qui étaient « en cours » sont relues une à une, leur état ayant pu changer.
   */
  async function refresh() {
    const mine = generation;
    clearTimeout(timer);
    try {
      const [queueState, tails, running] = await Promise.all([
        api.queue().catch(() => null), fetchTails(() => PAGE),
        filter === "active" ? [] : api.jobs({ state: "running", limit: 50, ...(search.trim() !== "" && { q: search.trim() }), ...(onlyDocument !== null && { document: onlyDocument }) }).then((result) => result.jobs ?? []).catch(() => []),
      ]);
      if (destroyed || mine !== generation) return;
      queue = queueState;
      const touched = new Set();
      tails.forEach(({ total, window, tail }, index) => {
        const covered = !window || window.offset === 0;
        const merged = mergeTail(entries, index, tail, covered);
        entries = merged.entries;
        for (const id of merged.touched) touched.add(id);
        sources[index].total = total;
        if (covered) sources[index].start = 0;
      });
      for (const job of running) {
        const entry = entries.get(job.id);
        if (entry) entries.set(job.id, { ...entry, job });
        touched.add(job.id);
      }
      const stale = staleRunning(entries, touched).slice(0, STALE_AT_ONCE);
      const details = await Promise.all(stale.map((id) => api.job(id).then(summaryOf, (error) => (error.code === "not_found" ? null : undefined))));
      if (destroyed || mine !== generation) return;
      stale.forEach((id, index) => {
        const job = details[index];
        if (job === undefined) return; // relecture impossible pour l'instant : la ligne reste
        if (job && matchesFilter(job, filter)) entries.set(id, { ...entries.get(id), job });
        else entries.delete(id);
      });
      alert.hidden = true;
      render();
    } catch (error) {
      if (destroyed || mine !== generation) return;
      alert.textContent = errorMessage(t, error);
      alert.hidden = false;
    }
    schedule();
  }

  /** Charge la fenêtre qui précède ce qui est affiché ; un seul chargement à la fois. */
  function loadOlder() {
    loadingOlder ??= (async () => {
      const mine = generation;
      olderFailed = false;
      loading.textContent = t("queue.loadingMore");
      more.disabled = true;
      try {
        const pages = await Promise.all(sources.map(async (source) => {
          const window = olderWindow(source.start, PAGE);
          if (!window) return null;
          // Un peu plus que la fenêtre : une ligne qui a glissé d'un rang depuis le chargement précédent n'est pas sautée.
          return { window, found: await fetchWindow(source.query, { offset: window.offset, limit: window.limit + OVERLAP }) };
        }));
        if (destroyed || mine !== generation) return;
        pages.forEach((page, index) => {
          if (!page) return;
          sources[index].start = page.window.offset;
          for (const job of page.found) if (!entries.has(job.id)) entries.set(job.id, { job, source: index });
        });
        alert.hidden = true;
        render();
      } catch (error) {
        if (destroyed || mine !== generation) return;
        // L'échec arrête le chargement automatique ; le bouton permet de réessayer.
        olderFailed = true;
        alert.textContent = errorMessage(t, error);
        alert.hidden = false;
        more.hidden = false;
        throw error;
      } finally {
        loadingOlder = null;
        loading.textContent = "";
        more.disabled = false;
      }
    })();
    return loadingOlder;
  }
  const auto = createAutoLoader({ load: loadOlder, hasMore, isNear });
  const observer = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) auto.poke().catch(() => {});
    }, { rootMargin: `${NEAR}px` })
    : null;
  observer?.observe(sentinel);

  function schedule() {
    clearTimeout(timer);
    if (destroyed) return;
    if (shouldRefresh({ jobs, queue, visible: document.visibilityState === "visible" })) timer = setTimeout(refresh, REFRESH_MS);
  }

  function onVisibility() {
    if (document.visibilityState === "visible") refresh();
    else {
      clearTimeout(timer);
      clearInterval(ticker);
      ticker = null;
    }
  }
  document.addEventListener("visibilitychange", onVisibility);

  // --- Rendu : seuls les documents dont les lignes ont changé sont redessinés, le défilement ne bouge pas ---
  function render() {
    renderProgress();
    jobs = [...entries.values()].map((entry) => entry.job);
    const groups = groupByDocument(jobs);
    shownDocuments = groups.map((group) => group.documentId);
    selected = pruneSelection(selected, shownDocuments);
    selectedPages = pruneSelection(selectedPages, jobs.map((job) => job.id));

    const focused = document.activeElement?.dataset?.key;
    const hadFocus = focused && list.contains(document.activeElement);
    for (const [id, group] of rendered) {
      if (!shownDocuments.includes(id)) {
        group.element.remove();
        rendered.delete(id);
      }
    }
    let previous = null;
    for (const group of groups) {
      const snapshot = JSON.stringify(group);
      let known = rendered.get(group.documentId);
      if (!known || known.snapshot !== snapshot) {
        const element = renderGroup(group);
        if (known) known.element.replaceWith(element);
        known = { element, snapshot };
        rendered.set(group.documentId, known);
      }
      const expected = previous ? previous.nextSibling : list.firstChild;
      if (known.element !== expected) list.insertBefore(known.element, expected);
      previous = known.element;
    }
    if (hadFocus && !list.contains(document.activeElement)) list.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });

    const nothing = jobs.length === 0;
    const unfiltered = filter === "all" && search.trim() === "" && onlyDocument === null;
    empty.hidden = !nothing;
    if (nothing) {
      clear(empty).append(h("p", { text: t(unfiltered ? "queue.empty" : "queue.emptyFiltered") }),
        unfiltered ? h("a", { class: "btn btn--primary", href: "#/soumettre", text: t("queue.empty.action") }) : null);
    }
    renderSelection();
    const total = Math.max(totalOf(), jobs.length);
    status.textContent = nothing ? "" : t("queue.count", { shown: formatNumber(jobs.length, locale), total: formatNumber(total, locale) });
    more.hidden = !(hasMore() || olderFailed) || nothing;
  }

  function renderSelection() {
    const state = selectionState(shownDocuments, selected);
    selection.hidden = shownDocuments.length === 0;
    selectAll.checked = state === "all";
    selectAll.indeterminate = state === "some";
    const parts = [];
    if (selected.size > 0) parts.push(t("queue.selected.documents", { count: selected.size }));
    if (selectedPages.size > 0) parts.push(t("queue.selected.pages", { count: selectedPages.size }));
    actions.hidden = parts.length === 0;
    selectedCount.textContent = parts.join(t("queue.selected.and"));
    rerunSelection.disabled = busy;
    // La suppression groupée porte sur les documents cochés.
    deleteSelection.hidden = selected.size === 0;
    deleteSelection.disabled = busy || selected.size > MAX_DELETE;
  }

  /** Comptes de ce que la suppression emporterait, lus du service : la liste affichée peut être partielle. */
  async function readDocuments(ids) {
    const found = [];
    for (let start = 0; start < ids.length; start += COUNTS_AT_ONCE) {
      found.push(...await Promise.all(ids.slice(start, start + COUNTS_AT_ONCE).map((id) => api.document(id))));
    }
    return found;
  }

  const describe = (counts) => ["documents", "pages", "extractions", "reviews"]
    .filter((key) => key !== "documents" || counts.documents > 0)
    .map((key) => t(`delete.count.${key}`, { count: counts[key] })).join(", ");

  /** L'élément d'où part une demande reprend le focus si elle est abandonnée. */
  const backTo = (key) => () => {
    const opener = root.querySelector(`[data-key="${CSS.escape(key)}"]`);
    (opener && !opener.disabled && !opener.hidden ? opener : heading).focus();
  };

  async function removeDocuments(ids, key) {
    if (busy || ids.length === 0) return;
    busy = true;
    renderSelection();
    const back = backTo(key);
    let done = null;
    try {
      const documents = await readDocuments(ids);
      if (destroyed) return;
      const counts = sumCounts(documents.map(documentCounts));
      const names = documents.map((document) => document.name || t("queue.document", { id: document.id }));
      const answer = await confirmDeletion({ t, kind: "documents", names, counts });
      if (destroyed || !answer.confirmed) return;
      const result = ids.length === 1
        ? await api.deleteDocument(ids[0], answer.deleteReviews)
        : await api.deleteDocuments(ids, answer.deleteReviews);
      done = result.deleted;
    } catch (error) {
      // Supprimé entre-temps, ou relecture arrivée depuis l'annonce : rien n'est parti, la liste est relue.
      if (!destroyed) ctx.toast(error.code === "not_found" ? t("delete.gone") : errorMessage(t, error), "error");
      done = false;
    } finally {
      busy = false;
      if (!destroyed) {
        renderSelection();
        if (done === null) back();
      }
    }
    if (destroyed) return;
    if (done) {
      for (const id of ids) selected.delete(id);
      ctx.toast(t("delete.done", { summary: describe(done) }), "success");
    }
    await reloadAll();
    if (destroyed) return;
    if (done) heading.focus();
    else back();
  }

  // --- Relance avec une autre cible : un document, ou la sélection (documents et pages cochés) ---
  /** Travaux de toutes les pages d'un document : la liste affichée peut être partielle. */
  async function jobIdsOf(documentId) {
    const ids = [];
    for (let offset = 0; ; offset += 1000) {
      const page = (await api.jobs({ document: documentId, limit: 1000, offset })).jobs ?? [];
      ids.push(...page.map((job) => job.id));
      if (page.length < 1000) return ids;
    }
  }

  /** `send(target)` crée les essais et rend la réponse du service. */
  async function rerun({ key, title, intro, names, targets, send }) {
    if (busy) return;
    busy = true;
    renderSelection();
    const back = backTo(key);
    try {
      // La cible n'est proposée que si tous les éléments ont la même ; sinon la boîte demande de choisir.
      const target = commonTarget(targets);
      const chosen = await openRerunDialog(ctx, { title, intro, names, target, mixed: target === null && targets.length > 0, consents });
      if (destroyed || !chosen) return;
      const result = await send(chosen);
      if (destroyed) return;
      ctx.toast(t("rerun.done", { count: result.attempts?.length ?? 0 }), "success");
      selected = new Set();
      selectedPages = new Set();
      for (const box of list.querySelectorAll("input[data-document], input[data-page]")) box.checked = false;
      await reloadAll();
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    } finally {
      busy = false;
      if (!destroyed) {
        renderSelection();
        back();
      }
    }
  }

  function rerunDocument(group, title) {
    return rerun({
      key: `rerun-${group.documentId}`, title: t("rerun.title.document"), names: [title],
      intro: t("rerun.intro.pages", { count: group.jobs.length }), targets: group.jobs.map(attemptTarget),
      send: (target) => api.rerunDocument(group.documentId, target),
    });
  }

  function rerunSelected() {
    const documents = shownDocuments.filter((id) => selected.has(id));
    const pages = jobs.filter((job) => selectedPages.has(job.id) && !selected.has(job.documentId));
    const concerned = [...jobs.filter((job) => selected.has(job.documentId)), ...pages];
    if (concerned.length === 0) return undefined;
    const names = [
      ...groupByDocument(jobs).filter((group) => selected.has(group.documentId)).map((group) => group.name || t("queue.document", { id: group.documentId })),
      ...pages.map((job) => job.pageName),
    ];
    return rerun({
      key: "rerun-selection", title: t("rerun.title.selection"), names, intro: t("rerun.intro.selection"), targets: concerned.map(attemptTarget),
      send: async (target) => {
        const ids = [...(await Promise.all(documents.map(jobIdsOf))).flat(), ...pages.map((job) => job.id)];
        if (ids.length > MAX_RERUN) throw Object.assign(new Error(t("rerun.tooMany", { count: ids.length, max: MAX_RERUN })), { code: "too_many" });
        return api.rerunJobs(ids, target);
      },
    });
  }

  function renderProgress() {
    clearInterval(ticker);
    ticker = null;
    clear(progressBadge);
    if (!queue) {
      progressText.textContent = t("queue.progress.unavailable");
      progressDetail.textContent = "";
      pauseButton.hidden = true;
      return;
    }
    // Un essai de page ou, quand aucun n'attend, la transformation d'un bloc.
    const transform = queue.transforms?.current ?? null;
    const running = queue.current ?? transform;
    progressBadge.append(queue.paused ? badge("warning", t("queue.paused"))
      : running ? badge("accent", t("state.running")) : badge("neutral", t("queue.idle")));
    pauseButton.hidden = false;
    pauseButton.textContent = t(queue.paused ? "queue.resume" : "queue.pause");

    const update = () => {
      clear(progressText);
      if (queue.current) {
        const elapsed = Date.now() - Date.parse(queue.current.startedAt);
        progressText.append(
          h("a", { class: "link", href: `#/travaux/${queue.current.jobId}`, text: t("queue.current", { id: queue.current.jobId }) }),
          ` · ${queue.current.model ?? queue.current.provider} · `,
          h("span", { class: "tabular", text: formatDuration(Math.max(0, elapsed), locale) }));
      } else if (transform) {
        const elapsed = Date.now() - Date.parse(transform.startedAt);
        progressText.append(
          h("a", { class: "link", href: `#/documents/${transform.documentId}/blocs`, text: t("queue.currentTransform", { id: transform.documentId }) }),
          ` · ${transform.model ?? transform.provider} · `,
          h("span", { class: "tabular", text: formatDuration(Math.max(0, elapsed), locale) }));
      } else if (queue.publications?.current) {
        const sending = queue.publications.current;
        progressText.append(
          h("a", { class: "link", href: `#/documents/${sending.documentId}/publication`, text: t("queue.currentPublication", { id: sending.documentId }) }),
          " · ", h("span", { class: "tabular", text: formatDuration(Math.max(0, Date.now() - Date.parse(sending.startedAt)), locale) }));
      } else {
        const waiting = queue.pending + (queue.transforms?.pending ?? 0) + (queue.publications?.pending ?? 0);
        progressText.textContent = t(queue.paused && waiting > 0 ? "queue.pausedWaiting" : "queue.nothingRunning");
      }
      const parts = [t("queue.pending", { count: queue.pending })];
      const remaining = queue.paused ? null : estimateRemainingMs(queue, Date.now());
      if (remaining !== null) parts.push(t("queue.estimate", { duration: formatDuration(Math.max(remaining, 1000), locale) }));
      if (queue.paused && running) parts.push(t("queue.pausedAfterCurrent"));
      const transforms = (queue.transforms?.pending ?? 0) + (queue.transforms?.current ? 1 : 0);
      if (transforms > 0) parts.push(t("queue.transforms", { count: transforms }));
      progressDetail.textContent = parts.join(" · ");
    };
    update();
    if (running && document.visibilityState === "visible") ticker = setInterval(update, 1000);
  }

  function renderGroup(group) {
    const title = group.name !== "" ? group.name : t("queue.document", { id: group.documentId });
    const done = group.jobs.filter((job) => job.state === "done").length;
    const id = group.documentId;
    const box = h("input", {
      type: "checkbox", class: "group__select", checked: selected.has(id), "aria-label": t("queue.select.document", { name: title }),
      dataset: { key: `select-${id}`, document: String(id) },
      onchange: () => {
        if (box.checked) selected.add(id);
        else selected.delete(id);
        renderSelection();
      },
    });
    const header = h("header", { class: "group__header" },
      box,
      h("h2", { class: "group__title", text: title, dir: "auto" }),
      group.reference !== "" ? h("span", { class: "group__reference", text: group.reference, dir: "auto" }) : null,
      h("span", { class: "group__count", text: t("queue.group.count", { done, count: group.jobs.length }) }),
      h("a", {
        class: "link group__blocks", href: `#/documents/${group.documentId}`, text: t("queue.open"),
        "aria-label": t("queue.open.label", { document: title }), dataset: { key: `document-${group.documentId}` },
      }),
      publicationLink(group, title),
      declaresAssembly(profiles, group.jobs[0]?.profileId)
        ? h("a", {
          class: "link group__blocks", href: `#/documents/${group.documentId}/blocs`, text: t("queue.blocks"),
          "aria-label": t("queue.blocks.label", { document: title }), dataset: { key: `blocks-${group.documentId}` },
        })
        : null,
      // Ligne dense : icône seule, le libellé complet est dans l'infobulle et le nom accessible.
      rerunButton({
        title: t("queue.rerun.label", { name: title }), ariaLabel: t("queue.rerun.label", { name: title }), key: `rerun-${id}`,
        onclick: () => rerunDocument(group, title),
      }),
      trashButton({
        title: t("queue.delete"), ariaLabel: t("queue.delete.label", { name: title }), key: `delete-${id}`,
        onclick: () => removeDocuments([id], `delete-${id}`),
      }));

    const head = h("thead", {}, h("tr", {},
      ["queue.col.page", "queue.col.profile", "queue.col.model", "queue.col.state", "queue.col.duration"].map((key) =>
        h("th", { scope: "col", text: t(key) })),
      h("th", { scope: "col" }, h("span", { class: "visually-hidden", text: t("queue.col.actions") }))));
    const body = h("tbody");
    for (const job of group.jobs) body.append(...renderRows(job));
    return h("section", { class: "card group" }, header,
      h("div", { class: "group__scroll" }, h("table", { class: "jobs" }, h("caption", { class: "visually-hidden", text: title }), head, body)));
  }

  /** Compteur d'un document dont le profil publie (« 5 ordres, 2 publiés ») : il mène à l'onglet Publication. Rien pour un autre profil. */
  function publicationLink(group, title) {
    const profileId = group.jobs[0]?.profileId;
    if (!declaresPublish(profiles, profileId)) return null;
    loadPublicationCounts(group.documentId);
    const counts = publicationCounts.get(group.documentId);
    if (!counts) return null;
    const label = profiles.find((profile) => profile.id === profileId)?.assembly?.blockLabel;
    const word = blockWord(label, locale, counts.blocks);
    const blocks = word ? `${counts.blocks} ${word}` : t("blocks.count", { count: counts.blocks });
    return h("a", {
      class: "link group__blocks", href: `#/documents/${group.documentId}/publication`, text: t("queue.publication", { blocks, count: counts.published }),
      "aria-label": t("queue.publication.label", { document: title, blocks, count: counts.published }), dataset: { key: `publication-${group.documentId}` },
    });
  }

  function renderRows(job) {
    const state = displayState(job);
    const model = job.usedModel ?? job.model ?? "";
    const waiting = job.activeAttempt ?? null;
    const actions = h("td", { class: "jobs__actions" });
    if (job.state === "error" || job.state === "cancelled") {
      actions.append(actionButton(job, "retry", t("queue.retry"), t("queue.retry.label", { page: job.pageName })));
    }
    if (job.state === "pending" || job.state === "running" || waiting) {
      actions.append(actionButton(job, "cancel", t("queue.cancel"), t("queue.cancel.label", { page: job.pageName })));
    }
    const pick = h("input", {
      type: "checkbox", class: "jobs__select", checked: selectedPages.has(job.id), "aria-label": t("queue.select.page", { page: job.pageName }),
      dataset: { key: `page-${job.id}`, page: String(job.id) },
      onchange: () => {
        if (pick.checked) selectedPages.add(job.id);
        else selectedPages.delete(job.id);
        renderSelection();
      },
    });
    const row = h("tr", { class: `jobs__row jobs__row--${state}` },
      h("th", { scope: "row", class: "jobs__page" }, h("div", { class: "jobs__name" }, pick,
        h("a", { class: "link", href: `#/travaux/${job.id}`, text: job.pageName, dir: "auto", dataset: { key: `open-${job.id}` } }))),
      h("td", { text: job.profileId ?? "" }),
      h("td", { class: "jobs__model" }, model !== "" ? model : (job.provider ?? ""),
        job.attemptCount > 1 ? h("span", { class: "jobs__attempts", text: t("queue.attempts", { count: job.attemptCount }) }) : null),
      h("td", {}, h("div", { class: "jobs__states" }, badge(BADGE[state] ?? "neutral", t(`state.${state}`)),
        // Relance pas encore aboutie : son état, à côté de celui de l'essai retenu.
        waiting ? badge(BADGE[waiting.state] ?? "neutral", t(`queue.rerun.${waiting.state}`, { model: waiting.model ?? waiting.provider ?? "" })) : null)),
      h("td", { class: "tabular", text: formatDuration(job.durationMs, locale) }),
      actions);
    const rows = [row];
    const failure = job.state === "error" ? job.errors?.at(-1) : null;
    if (failure) {
      const label = t.has(`joberror.${failure.code}`) ? t(`joberror.${failure.code}`) : failure.code;
      rows.push(h("tr", { class: "jobs__error" }, h("td", { colspan: "6" },
        h("strong", { text: label }), failure.message ? ` — ${failure.message}` : "")));
    }
    return rows;
  }

  function actionButton(job, action, label, ariaLabel) {
    return h("button", {
      type: "button", class: "btn btn--small", text: label, "aria-label": ariaLabel, dataset: { key: `${action}-${job.id}` },
      onclick: async (event) => {
        event.currentTarget.disabled = true;
        try {
          await api[action](job.id);
        } catch (error) {
          ctx.toast(errorMessage(t, error), "error");
        }
        reloadAll();
      },
    });
  }

  async function togglePause() {
    if (!queue) return;
    pauseButton.disabled = true;
    try {
      queue = await (queue.paused ? api.resume() : api.pause());
      renderProgress();
      schedule();
    } catch (error) {
      ctx.toast(errorMessage(t, error), "error");
    }
    pauseButton.disabled = false;
  }

  restart();

  return {
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      clearTimeout(searchTimer);
      clearInterval(ticker);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
