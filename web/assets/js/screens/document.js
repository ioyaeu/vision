// Écran d'un document, ouvert depuis la file : ses pages, ses blocs assemblés et leur publication, en
// onglets. Les onglets dépendent de ce que déclare le profil : « Pages » toujours, les blocs s'il
// assemble, « Publication » s'il publie. Un profil sans publication n'en montre aucun élément.
import { badge, clear, h } from "../dom.js";
import { documentTitle } from "../lib/blocks.js";
import { formatDuration } from "../lib/format.js";
import { displayState } from "../lib/jobs.js";
import { errorMessage } from "../lib/messages.js";
import { blockWord, nextTab, tabsFor } from "../lib/publication.js";
import { mountBlocks } from "./blocks.js";
import { mountPublication } from "./publication.js";

const SEGMENTS = { pages: null, blocks: "blocs", publication: "publication" };
const BADGE = { pending: "neutral", running: "accent", review: "warning", reviewed: "success", error: "danger", cancelled: "neutral" };
const PAGE_SIZE = 1000;

/** Onglet « Pages » : les pages du document dans l'ordre, chacune ouvrant sa relecture. */
function mountPages(root, ctx, documentId) {
  const { t, api } = ctx;
  let destroyed = false;
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const body = h("tbody");
  const table = h("table", { class: "jobs" },
    h("caption", { class: "visually-hidden", text: t("document.tab.pages") }),
    h("thead", {}, h("tr", {}, ["queue.col.page", "queue.col.model", "queue.col.state", "queue.col.duration"].map((key) => h("th", { scope: "col", text: t(key) })))),
    body);
  root.append(h("div", { class: "document__pages" },
    h("div", { class: "blocks__bar" }, h("a", { class: "link", href: `#/travaux?document=${documentId}`, text: t("document.pages.queue") })),
    alert, h("div", { class: "card group" }, h("div", { class: "group__scroll" }, table))));

  (async () => {
    try {
      const jobs = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = (await api.jobs({ document: documentId, limit: PAGE_SIZE, offset })).jobs ?? [];
        jobs.push(...page);
        if (page.length < PAGE_SIZE) break;
      }
      if (destroyed) return;
      clear(body).append(...jobs.map((job) => {
        const state = displayState(job);
        return h("tr", { class: `jobs__row jobs__row--${state}` },
          h("th", { scope: "row", class: "jobs__page" }, h("a", { class: "link", href: `#/travaux/${job.id}`, text: job.pageName, dir: "auto", dataset: { key: `open-${job.id}` } })),
          h("td", { class: "jobs__model", text: job.usedModel ?? job.model ?? job.provider ?? "" }),
          h("td", {}, badge(BADGE[state] ?? "neutral", t(`state.${state}`))),
          h("td", { class: "tabular", text: formatDuration(job.durationMs, ctx.locale) }));
      }));
    } catch (error) {
      if (destroyed) return;
      alert.textContent = errorMessage(t, error);
      alert.hidden = false;
    }
  })();

  return { destroy() { destroyed = true; } };
}

export function mount(root, ctx, route) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  const documentId = Number(route.parts[1]);
  const wanted = Object.keys(SEGMENTS).find((tab) => SEGMENTS[tab] === (route.parts[2] ?? null)) ?? "pages";
  let destroyed = false;
  let tabs = ["pages"];
  let active = null;
  let panel = null;
  let profile = null;
  let detail = null;
  /** Fournisseurs distants auxquels la transmission des textes a été autorisée sur cet écran, pour tous ses onglets. */
  const consents = new Set();

  ctx.setTitle(t("document.title"));

  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("document.title"), dir: "auto" });
  const summary = h("p", { class: "blocks__summary", "aria-live": "polite" });
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const tablist = h("div", { class: "tabs", role: "tablist", "aria-label": t("document.tabs") });
  const panels = h("div", { class: "tabs__panels" });

  root.append(h("div", { class: "page document" },
    h("div", { class: "blocks__bar" }, h("a", { class: "btn btn--quiet", href: "#/travaux", text: t("review.back") })),
    heading, summary, alert, tablist, panels));

  const tabId = (tab) => `document-tab-${tab}`;
  const panelId = (tab) => `document-panel-${tab}`;
  const hashOf = (tab) => `#/documents/${documentId}${SEGMENTS[tab] ? `/${SEGMENTS[tab]}` : ""}`;

  function tabLabel(tab) {
    if (tab !== "blocks") return t(`document.tab.${tab}`);
    // Les blocs portent le nom que leur donne le profil (« Ordres »).
    const word = blockWord(profile?.assembly?.blockLabel, locale, 2);
    return word ? word.charAt(0).toLocaleUpperCase(locale) + word.slice(1) : t("document.tab.blocks");
  }

  /** En-tête : pages, blocs et publiés ; rien sur la publication pour un profil qui ne publie pas. */
  function renderSummary() {
    if (!detail) return;
    const counts = detail.publication ?? null;
    const blocks = detail.blockCount ?? counts?.blocks ?? detail.blocks ?? null;
    const word = blocks === null ? null : blockWord(profile?.assembly?.blockLabel, locale, blocks);
    summary.textContent = [
      t("document.pages", { count: detail.progress?.total ?? 0 }),
      blocks === null || !tabs.includes("blocks") ? null : word ? `${blocks} ${word}` : t("blocks.count", { count: blocks }),
      counts && tabs.includes("publication") ? t("document.published", { count: counts.published }) : null,
    ].filter(Boolean).join(" · ");
  }

  async function refreshDetail() {
    try {
      const fresh = await api.document(documentId);
      if (destroyed) return;
      detail = { ...fresh, blockCount: detail?.blockCount ?? null };
      renderSummary();
    } catch { /* l'en-tête garde ses derniers chiffres */ }
  }

  function select(tab, { focus = false, replace = true } = {}) {
    if (!tabs.includes(tab)) tab = "pages";
    for (const button of tablist.children) {
      const selected = button.dataset.tab === tab;
      button.setAttribute("aria-selected", selected ? "true" : "false");
      button.tabIndex = selected ? 0 : -1;
      if (selected && focus) button.focus();
    }
    if (tab === active) return;
    // Une saisie non enregistrée dans l'onglet quitté (correction d'une traduction) : même règle que pour quitter l'écran.
    if (panel?.canLeave && !panel.canLeave() && !window.confirm(t("review.leave"))) {
      select(active, { focus, replace: false });
      return;
    }
    active = tab;
    panel?.destroy();
    clear(panels);
    const container = h("div", { class: "tabs__panel", role: "tabpanel", id: panelId(tab), "aria-labelledby": tabId(tab), tabindex: "0" });
    panels.append(container);
    if (replace) ctx.replaceHash(hashOf(tab));
    if (tab === "pages") panel = mountPages(container, ctx, documentId);
    else if (tab === "blocks") {
      panel = mountBlocks(container, ctx, documentId, {
        consents, blockLabel: profile?.assembly?.blockLabel ?? null,
        onChange: (view) => {
          if (detail) detail.blockCount = view.blocks.length;
          renderSummary();
        },
      });
    } else panel = mountPublication(container, ctx, documentId, { profile, consents, onChange: refreshDetail });
  }

  function renderTabs() {
    clear(tablist).append(...tabs.map((tab) => h("button", {
      type: "button", class: "tabs__tab", role: "tab", id: tabId(tab), "aria-controls": panelId(tab), "aria-selected": "false", tabIndex: -1,
      text: tabLabel(tab), dataset: { tab, key: `tab-${tab}` },
      onclick: () => select(tab),
    })));
  }
  // Flèches, Début et Fin déplacent le focus et activent l'onglet atteint.
  tablist.addEventListener("keydown", (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const target = nextTab(tabs, active, event.key);
    if (target === null) return;
    event.preventDefault();
    select(target, { focus: true });
  });

  (async () => {
    try {
      const [found, profiles] = await Promise.all([api.document(documentId), ctx.profiles().catch(() => [])]);
      if (destroyed) return;
      detail = { ...found, blockCount: null };
      profile = profiles.find((candidate) => candidate.id === found.profileId) ?? null;
      tabs = tabsFor(profiles, found.profileId);
      heading.textContent = documentTitle(found);
      renderTabs();
      renderSummary();
      select(wanted, { replace: !tabs.includes(wanted) });
    } catch (error) {
      if (destroyed) return;
      alert.textContent = errorMessage(t, error);
      alert.hidden = false;
    }
  })();

  return {
    canLeave: () => panel?.canLeave?.() ?? true,
    destroy() {
      destroyed = true;
      panel?.destroy();
    },
  };
}
