// Blocs assemblés d'un document : texte lu à gauche, transformations à côté, incertains d'abord.
import { badge, clear, h } from "../dom.js";
import { blockPages, countUncertain, hasRunning, labelOf, sortBlocks, targetView, transformView } from "../lib/blocks.js";
import { formatDateTime } from "../lib/format.js";
import { errorMessage } from "../lib/messages.js";

const REFRESH_MS = 3000;

export function mount(root, ctx, route) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  const documentId = Number(route.parts[1]);
  let view = null;
  let timer = null;
  let destroyed = false;
  let generation = 0;
  let lastSnapshot = "";
  /** Fournisseurs distants pour lesquels la transmission du texte a été demandée explicitement sur cet écran. */
  const consents = new Set();

  ctx.setTitle(t("blocks.title"));

  const heading = h("h1", { class: "page-title", tabindex: "-1", text: t("blocks.title"), dir: "auto" });
  const summary = h("p", { class: "blocks__summary", "aria-live": "polite" });
  const exports = h("div", { class: "blocks__exports", hidden: true },
    h("a", { class: "btn", href: api.blocksExportUrl(documentId, "txt"), download: "", text: t("blocks.export.txt") }),
    h("a", { class: "btn", href: api.blocksExportUrl(documentId, "json"), download: "", text: t("blocks.export.json") }));
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const incomplete = h("p", { class: "notice notice--info", hidden: true, text: t("blocks.incomplete") });
  const list = h("div", { class: "blocks__list" });

  root.append(h("div", { class: "page blocks" },
    h("div", { class: "blocks__bar" }, h("a", { class: "btn btn--quiet", href: "#/travaux", text: t("review.back") }), exports),
    heading, summary, alert, incomplete, list));

  async function load() {
    const mine = ++generation;
    clearTimeout(timer);
    try {
      const result = await api.blocks(documentId);
      if (destroyed || mine !== generation) return;
      view = result;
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
    if (destroyed || document.visibilityState !== "visible") return;
    if (view && hasRunning(view.blocks)) timer = setTimeout(load, REFRESH_MS);
  }

  function onVisibility() {
    if (document.visibilityState === "visible") load();
    else clearTimeout(timer);
  }
  document.addEventListener("visibilitychange", onVisibility);

  function render() {
    const snapshot = JSON.stringify(view);
    if (snapshot === lastSnapshot) return;
    lastSnapshot = snapshot;

    const focused = document.activeElement?.dataset?.key;
    heading.textContent = view.name;
    const blocks = sortBlocks(view.blocks);
    const uncertain = countUncertain(blocks);
    summary.textContent = [
      t("blocks.count", { count: blocks.length }),
      uncertain > 0 ? t("blocks.uncertainCount", { count: uncertain }) : null,
      t("blocks.pages", { done: view.progress.done, total: view.progress.total }),
    ].filter(Boolean).join(" · ");
    incomplete.hidden = view.progress.done >= view.progress.total;
    exports.hidden = blocks.length === 0;

    clear(list);
    if (blocks.length === 0) list.append(h("div", { class: "card empty" }, h("p", { text: t("blocks.empty") })));
    for (const block of blocks) list.append(renderBlock(block));
    if (focused) list.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  const titleOf = (block) => (block.title !== "" ? block.title : t("blocks.untitled"));

  function renderBlock(block) {
    const title = titleOf(block);
    const isUncertain = block.uncertain.length > 0;
    const pages = blockPages(block);
    const header = h("header", { class: "block__header" },
      h("h2", { class: "block__title", text: title, dir: "auto" }),
      h("span", { class: "block__id", text: block.id }),
      isUncertain ? badge("warning", t("blocks.uncertain")) : null,
      h("span", { class: "block__pages" }, `${t("blocks.pagesOf", { count: pages.length })} `,
        pages.map((page, index) => [index > 0 ? ", " : null,
          h("a", { class: "link", href: `#/travaux/${page.jobId}`, text: page.name, dir: "auto", dataset: { key: `page-${block.id}-${page.jobId}` } })])));

    const reasons = isUncertain
      ? h("ul", { class: "notice block__reasons" }, block.uncertain.map((uncertainty) => h("li", {},
        t.has(`blocks.reason.${uncertainty.reason}`) ? t(`blocks.reason.${uncertainty.reason}`) : uncertainty.reason, " ",
        // Motif qui oppose deux pages : la première est nommée aussi.
        uncertainty.previous ? [h("a", { class: "link", href: `#/travaux/${uncertainty.previous.jobId}`, text: uncertainty.previous.name, dir: "auto", dataset: { key: `why-${block.id}-${uncertainty.reason}-${uncertainty.previous.jobId}-before` } }), " → "] : null,
        h("a", { class: "link", href: `#/travaux/${uncertainty.jobId}`, text: uncertainty.name, dir: "auto", dataset: { key: `why-${block.id}-${uncertainty.reason}-${uncertainty.jobId}` } }))))
      : null;

    // Texte lu : chaque partie est précédée d'un repère qui ouvre sa page.
    const read = h("p", { class: "block__text", dir: "auto" });
    for (const part of block.parts) {
      if (part.text === "") continue;
      read.append(part.separator,
        h("a", {
          class: "block__mark", href: `#/travaux/${part.jobId}`, text: t("blocks.part", { number: part.pageIndex + 1 }),
          "aria-label": t("blocks.part.label", { page: part.name }), title: part.name,
        }),
        h("span", { text: part.text }));
    }
    const columns = h("div", { class: "block__columns" },
      h("section", { class: "block__column" },
        h("h3", { class: "block__heading", text: t("blocks.read") }),
        block.text === "" ? h("p", { class: "block__hint", text: t("blocks.noText") }) : read),
      (view.extraTextFields ?? []).map((extra) => renderExtraText(block, extra)),
      view.transforms.map((declared) => renderTransform(block, title, declared)));

    return h("section", { class: `card block${isUncertain ? " block--uncertain" : ""}`, "aria-label": title }, header, reasons, columns);
  }

  /** Texte supplémentaire du bloc (réécriture produite à la lecture des pages) : toujours dit reconstruit. */
  function renderExtraText(block, extra) {
    const found = block.extraTexts?.[extra.field];
    const column = h("section", { class: "block__column block__column--transform" },
      h("div", { class: "block__head" }, h("h3", { class: "block__heading", text: labelOf({ id: extra.field, label: extra.label }, locale) })),
      h("p", { class: "block__hint", text: t("blocks.extra.reconstructed") }));
    if (!found || found.text === "") {
      column.append(h("p", { class: "block__hint", text: t("blocks.extra.none") }));
      return column;
    }
    if (!found.complete) {
      column.append(h("p", { class: "notice block__note block__note--warning" }, t("blocks.extra.incomplete"), " ",
        found.missing.map((page, index) => [index > 0 ? ", " : null,
          h("a", { class: "link", href: `#/travaux/${page.jobId}`, text: page.name, dir: "auto", dataset: { key: `extra-${block.id}-${extra.field}-${page.jobId}` } })])));
    }
    column.append(h("p", { class: "block__text block__text--reconstructed", dir: "auto", text: found.text }));
    return column;
  }

  function renderTransform(block, title, declared) {
    const label = labelOf(declared, locale);
    const shown = transformView(block.transforms.find((transform) => transform.id === declared.id));
    const column = h("section", { class: "block__column block__column--transform" },
      h("div", { class: "block__head" },
        h("h3", { class: "block__heading", text: label }),
        badge(shown.badge, t(`blocks.state.${shown.state}`))));

    if (shown.error) {
      const code = shown.error.code;
      column.append(h("p", { class: "notice notice--error block__note" },
        h("strong", { text: t.has(`joberror.${code}`) ? t(`joberror.${code}`) : code }),
        shown.error.message ? ` — ${shown.error.message}` : ""));
    }
    if (shown.text !== null) {
      column.append(h("p", { class: "block__hint", text: t("blocks.reconstructed") }));
      const facts = [shown.result.model, formatDateTime(shown.result.createdAt, locale)].filter(Boolean).join(" · ");
      if (facts) column.append(h("p", { class: "block__facts", text: facts, dir: "auto" }));
      if (shown.stale) column.append(h("p", { class: "notice block__note block__note--warning", text: t("blocks.stale") }));
      if (shown.uncertain) column.append(h("p", { class: "notice block__note block__note--warning", text: t("blocks.resultUncertain") }));
      column.append(h("p", { class: `block__text block__text--reconstructed${shown.stale ? " is-stale" : ""}`, dir: "auto", text: shown.text }));
    }
    if (declared.retired) {
      // Le profil ne déclare plus cette transformation : son résultat reste lisible, rien ne se relance.
      column.append(h("p", { class: "notice block__note", text: t("blocks.retired") }));
      return column;
    }
    // Où part le texte : la cible résolue par le service, dite avant tout lancement.
    const target = targetView(view, declared.id, consents);
    column.append(h("p", { class: `block__target${target.remote ? " block__target--remote" : ""}`, dir: "auto", dataset: { key: `target-${block.id}-${declared.id}` } },
      !target.known ? t("blocks.target.none")
        : t(target.remote ? "blocks.target.remote" : "blocks.target.local", { provider: target.provider, model: target.model })));
    if (block.text !== "") {
      // Premier lancement vers un fournisseur distant sur cet écran : le bouton le nomme, le clic vaut demande explicite.
      const transmits = shown.action !== "cancel" && target.needsConsent;
      column.append(h("div", { class: "block__actions" }, h("button", {
        type: "button", class: `btn btn--small${shown.action === "run" ? " btn--primary" : ""}`,
        text: transmits ? t("blocks.action.transmit", { provider: target.provider }) : t(`blocks.action.${shown.action}`),
        "aria-label": transmits ? t("blocks.action.transmit.label", { provider: target.provider, transform: label, block: title })
          : t(`blocks.action.${shown.action}.label`, { transform: label, block: title }),
        dataset: { key: `act-${block.id}-${declared.id}` },
        onclick: (event) => act(event.currentTarget, shown.action, block.id, declared.id, transmits ? target.provider : null),
      })));
    }
    return column;
  }

  async function act(button, action, blockId, transformId, consentFor = null) {
    button.disabled = true;
    if (consentFor !== null) consents.add(consentFor);
    try {
      if (action === "cancel") await api.cancelTransform(documentId, blockId, transformId);
      else await api.startTransform(documentId, blockId, transformId);
    } catch (error) {
      ctx.toast(errorMessage(t, error), "error");
    }
    lastSnapshot = "";
    load();
  }

  load();

  return {
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
