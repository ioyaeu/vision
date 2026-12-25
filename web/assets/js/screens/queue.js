// File des travaux : avancement, filtre, recherche, liste groupée par document.
import { confirmDeletion } from "../confirm-delete.js";
import { badge, clear, h } from "../dom.js";
import { declaresAssembly } from "../lib/blocks.js";
import { documentCounts, pruneSelection, selectionState, sumCounts, toggleAll } from "../lib/deletion.js";
import { formatDuration, formatNumber } from "../lib/format.js";
import { displayState, estimateRemainingMs, groupByDocument, queriesFor, shouldRefresh } from "../lib/jobs.js";
import { errorMessage } from "../lib/messages.js";

const PAGE = 100;
const REFRESH_MS = 5000;
const FILTERS = ["all", "review", "active", "error"];
/** Comptes demandés avant de confirmer : autant de requêtes à la fois, au plus. */
const COUNTS_AT_ONCE = 20;
/** Plafond du service pour une suppression groupée. */
const MAX_DELETE = 500;
const BADGE = { pending: "neutral", running: "accent", review: "warning", reviewed: "success", error: "danger", cancelled: "neutral" };

export function mount(root, ctx, route) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let filter = FILTERS.includes(route.query.get("filtre")) ? route.query.get("filtre") : "all";
  let search = (route.query.get("q") ?? "").replace(/\p{Cc}/gu, " ").slice(0, 200);
  let wanted = PAGE;
  let jobs = [];
  let total = 0;
  let queue = null;
  let timer = null;
  let ticker = null;
  let searchTimer = null;
  let destroyed = false;
  let generation = 0;
  let lastSnapshot = "";
  // Profils du service : un document dont le profil déclare un assemblage reçoit un lien vers ses blocs.
  let profiles = [];
  ctx.profiles().then((found) => {
    if (destroyed) return;
    profiles = found;
    lastSnapshot = "";
    if (jobs.length > 0) render();
  }).catch(() => {});
  /** Documents cochés (identifiants) et documents affichés, dans l'ordre de la liste. */
  let selected = new Set();
  let shownDocuments = [];
  let deleting = false;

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

  // --- Sélection de documents, pour les supprimer ---
  const selectAll = h("input", {
    type: "checkbox", id: "queue-select-all", dataset: { key: "select-all" },
    onchange: () => {
      selected = toggleAll(shownDocuments, selected);
      for (const box of list.querySelectorAll("input[data-document]")) box.checked = selected.has(Number(box.dataset.document));
      renderSelection();
    },
  });
  const selectedCount = h("p", { class: "queue__selected", "aria-live": "polite" });
  const deleteSelection = h("button", {
    type: "button", class: "btn btn--destructive", text: t("queue.delete.selection"), disabled: true, dataset: { key: "delete-selection" },
    onclick: () => removeDocuments(shownDocuments.filter((id) => selected.has(id)), "delete-selection"),
  });
  const selection = h("div", { class: "queue__selection", role: "group", "aria-label": t("queue.selection"), hidden: true },
    h("div", { class: "check" }, selectAll, h("label", { for: "queue-select-all", text: t("queue.select.all") })),
    selectedCount, deleteSelection);

  const status = h("p", { class: "queue__count", "aria-live": "polite" });
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const list = h("div", { class: "queue__list" });
  const more = h("button", {
    type: "button", class: "btn", hidden: true, text: t("queue.more"),
    onclick: () => {
      wanted += PAGE;
      load();
    },
  });
  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("queue.title") });

  root.append(h("div", { class: "page queue" }, heading, progress, toolbar, alert, selection, status, list, h("div", { class: "queue__more" }, more)));

  function syncHash() {
    const query = new URLSearchParams();
    if (filter !== "all") query.set("filtre", filter);
    if (search.trim() !== "") query.set("q", search.trim());
    const text = query.toString();
    ctx.replaceHash(text ? `#/travaux?${text}` : "#/travaux");
  }

  function setFilter(value) {
    filter = value;
    wanted = PAGE;
    syncHash();
    load();
  }

  function setSearch(value) {
    // Le service refuse les caractères de contrôle dans une recherche.
    const cleaned = value.replace(/\p{Cc}/gu, " ").slice(0, 200);
    if (cleaned === search) return;
    search = cleaned;
    wanted = PAGE;
    syncHash();
    load();
  }

  /**
   * Lit les « count » travaux les plus récents d'une requête. L'API trie par identifiant croissant :
   * on demande d'abord le total, puis la fin de la liste, par tranches qu'elle accepte.
   */
  async function fetchJobs(query, count) {
    const probe = await api.jobs({ ...query, limit: 1, offset: 0 });
    const known = typeof probe.total === "number" ? probe.total : null;
    const start = known === null ? 0 : Math.max(0, known - count);
    const found = [];
    for (let offset = start; offset < start + count; offset += 1000) {
      const limit = Math.min(1000, start + count - offset);
      const page = (await api.jobs({ ...query, limit, offset })).jobs ?? [];
      found.push(...page);
      if (page.length < limit) break;
    }
    // Sans total (service plus ancien) : une page pleine laisse supposer une suite.
    return { jobs: found, total: known ?? found.length + (found.length === count ? 1 : 0) };
  }

  async function load() {
    const mine = ++generation;
    clearTimeout(timer);
    try {
      const [queueState, ...results] = await Promise.all([
        api.queue().catch(() => null),
        ...queriesFor(filter, search).map((query) => fetchJobs(query, wanted)),
      ]);
      if (destroyed || mine !== generation) return;
      queue = queueState;
      jobs = results.flatMap((result) => result.jobs);
      total = results.reduce((sum, result) => sum + result.total, 0);
      alert.hidden = true;
      render();
    } catch (error) {
      if (destroyed || mine !== generation) return;
      alert.textContent = errorMessage(t, error);
      alert.hidden = false;
    }
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (destroyed) return;
    if (shouldRefresh({ jobs, queue, visible: document.visibilityState === "visible" })) timer = setTimeout(load, REFRESH_MS);
  }

  function onVisibility() {
    if (document.visibilityState === "visible") load();
    else {
      clearTimeout(timer);
      clearInterval(ticker);
      ticker = null;
    }
  }
  document.addEventListener("visibilitychange", onVisibility);

  // --- Rendu ---
  function render() {
    renderProgress();
    const snapshot = JSON.stringify([jobs, total, filter, search]);
    if (snapshot === lastSnapshot) return;
    lastSnapshot = snapshot;

    const focused = document.activeElement?.dataset?.key;
    clear(list);
    if (jobs.length === 0) {
      const empty = filter === "all" && search.trim() === "";
      list.append(h("div", { class: "card empty" },
        h("p", { text: t(empty ? "queue.empty" : "queue.emptyFiltered") }),
        empty ? h("a", { class: "btn btn--primary", href: "#/soumettre", text: t("queue.empty.action") }) : null));
    }
    const groups = groupByDocument(jobs);
    shownDocuments = groups.map((group) => group.documentId);
    selected = pruneSelection(selected, shownDocuments);
    for (const group of groups) list.append(renderGroup(group));
    renderSelection();
    status.textContent = jobs.length === 0 ? "" : t("queue.count", { shown: formatNumber(jobs.length, locale), total: formatNumber(Math.max(total, jobs.length), locale) });
    more.hidden = jobs.length >= total;
    if (focused) list.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  function renderSelection() {
    const state = selectionState(shownDocuments, selected);
    selection.hidden = shownDocuments.length === 0;
    selectAll.checked = state === "all";
    selectAll.indeterminate = state === "some";
    selectedCount.textContent = selected.size === 0 ? "" : t("queue.selected", { count: selected.size });
    deleteSelection.disabled = deleting || selected.size === 0 || selected.size > MAX_DELETE;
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

  /** `key` : l'élément d'où part la demande, qui reprend le focus si elle est abandonnée. */
  async function removeDocuments(ids, key) {
    if (deleting || ids.length === 0) return;
    deleting = true;
    renderSelection();
    const back = () => {
      const opener = root.querySelector(`[data-key="${CSS.escape(key)}"]`);
      (opener && !opener.disabled ? opener : heading).focus();
    };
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
      deleting = false;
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
    lastSnapshot = "";
    await load();
    if (destroyed) return;
    if (done) heading.focus();
    else back();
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
    progressBadge.append(queue.paused ? badge("warning", t("queue.paused"))
      : queue.current ? badge("accent", t("state.running")) : badge("neutral", t("queue.idle")));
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
      } else {
        progressText.textContent = t(queue.paused && queue.pending > 0 ? "queue.pausedWaiting" : "queue.nothingRunning");
      }
      const parts = [t("queue.pending", { count: queue.pending })];
      const remaining = queue.paused ? null : estimateRemainingMs(queue, Date.now());
      if (remaining !== null) parts.push(t("queue.estimate", { duration: formatDuration(Math.max(remaining, 1000), locale) }));
      if (queue.paused && queue.current) parts.push(t("queue.pausedAfterCurrent"));
      const transforms = (queue.transforms?.pending ?? 0) + (queue.transforms?.current ? 1 : 0);
      if (transforms > 0) parts.push(t("queue.transforms", { count: transforms }));
      progressDetail.textContent = parts.join(" · ");
    };
    update();
    if (queue.current && document.visibilityState === "visible") ticker = setInterval(update, 1000);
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
      declaresAssembly(profiles, group.jobs[0]?.profileId)
        ? h("a", {
          class: "link group__blocks", href: `#/documents/${group.documentId}/blocs`, text: t("queue.blocks"),
          "aria-label": t("queue.blocks.label", { document: title }), dataset: { key: `blocks-${group.documentId}` },
        })
        : null,
      h("button", {
        type: "button", class: "btn btn--small btn--danger group__delete", text: t("queue.delete"),
        "aria-label": t("queue.delete.label", { name: title }), dataset: { key: `delete-${id}` },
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

  function renderRows(job) {
    const state = displayState(job);
    const model = job.usedModel ?? job.model ?? "";
    const actions = h("td", { class: "jobs__actions" });
    if (job.state === "error" || job.state === "cancelled") {
      actions.append(actionButton(job, "retry", t("queue.retry"), t("queue.retry.label", { page: job.pageName })));
    }
    if (job.state === "pending" || job.state === "running") {
      actions.append(actionButton(job, "cancel", t("queue.cancel"), t("queue.cancel.label", { page: job.pageName })));
    }
    const row = h("tr", { class: `jobs__row jobs__row--${state}` },
      h("th", { scope: "row", class: "jobs__page" },
        h("a", { class: "link", href: `#/travaux/${job.id}`, text: job.pageName, dir: "auto", dataset: { key: `open-${job.id}` } })),
      h("td", { text: job.profileId ?? "" }),
      h("td", { class: "jobs__model", text: model !== "" ? model : (job.provider ?? "") }),
      h("td", {}, badge(BADGE[state] ?? "neutral", t(`state.${state}`))),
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
        lastSnapshot = "";
        load();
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

  load();

  return {
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      clearTimeout(searchTimer);
      clearInterval(ticker);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
