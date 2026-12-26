// Blocs assemblés d'un document (onglet de l'écran du document), incertains d'abord. Chaque bloc tient en
// une rangée : le texte lu, puis une carte par langue (titre de l'article et traduction), côte à côte ; les
// textes supplémentaires (orthographe ancienne) se lisent dans un volet replié sous le texte lu.
// Le fournisseur des traductions et le consentement à lui transmettre les textes sont dits une fois, en
// tête de l'onglet. Une transformation retirée du profil n'a pas de carte : ses résultats gardés se lisent
// dans un volet replié, au bas des blocs qui en ont.
import { badge, clear, h, rerunButton, trashButton } from "../dom.js";
import { attemptTarget } from "../lib/attempts.js";
import { blockPages, blockTranslationPlan, cardView, columnsOf, countUncertain, endLine, hasRunning, labelOf, retiredResults, sortBlocks, translatedEndLine, translationPlan } from "../lib/blocks.js";
import { markParts } from "../lib/markdown.js";
import { blockWord } from "../lib/publication.js";
import { markdownView } from "../markdown-view.js";
import { transmitBanner } from "../transmit-banner.js";
import { formatDateTime } from "../lib/format.js";
import { errorMessage } from "../lib/messages.js";
import { commonTarget } from "../lib/models.js";
import { openRerunDialog } from "../rerun-dialog.js";

const REFRESH_MS = 3000;

/**
 * `onChange` : appelé quand les blocs ont été relus (l'en-tête du document se met à jour). `consents` :
 * fournisseurs distants auxquels la transmission a été autorisée sur l'écran du document, partagés entre
 * ses onglets. `blockLabel` : nom d'un bloc selon le profil (« ordre »).
 */
export function mountBlocks(root, ctx, documentId, { onChange = () => {}, consents = new Set(), blockLabel = null } = {}) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let view = null;
  let timer = null;
  let destroyed = false;
  let generation = 0;
  let lastSnapshot = "";
  let includeDoubtful = false;

  const summary = h("p", { class: "blocks__summary", "aria-live": "polite" });
  const exports = h("div", { class: "blocks__exports", hidden: true },
    h("a", { class: "btn", href: api.blocksExportUrl(documentId, "txt"), download: "", text: t("blocks.export.txt") }),
    h("a", { class: "btn", href: api.blocksExportUrl(documentId, "json"), download: "", text: t("blocks.export.json") }));
  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const incomplete = h("p", { class: "notice notice--info", hidden: true, text: t("blocks.incomplete") });
  const list = h("div", { class: "blocks__list" });
  const transmit = h("div", { class: "blocks__transmit" });
  const batch = h("div", { class: "blocks__batch", hidden: true });

  root.append(h("div", { class: "blocks" },
    h("div", { class: "blocks__bar" }, summary, exports), alert, incomplete, transmit, batch, list));

  /** Texte d'un bloc en lecture : mis en forme quand le profil le déclare en Markdown, tel quel sinon. */
  function textBox(text, className, lang = null) {
    return view?.markup === "markdown" ? markdownView(text, { class: className, lang }) : h("p", { class: className, dir: "auto", lang, text });
  }

  /** Ligne de fin d'un texte (signature), alignée comme dans l'article ; rien sans valeur. */
  function endLineBox(text, lang = null) {
    return text === null ? null : h("p", { class: "block__endline", dir: "auto", lang, text });
  }

  async function load() {
    const mine = ++generation;
    clearTimeout(timer);
    try {
      const result = await api.blocks(documentId);
      if (destroyed || mine !== generation) return;
      view = result;
      alert.hidden = true;
      render();
      onChange(view);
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
    const blocks = sortBlocks(view.blocks);
    const uncertain = countUncertain(blocks);
    summary.textContent = [
      t("blocks.count", { count: blocks.length }),
      uncertain > 0 ? t("blocks.uncertainCount", { count: uncertain }) : null,
      t("blocks.pages", { done: view.progress.done, total: view.progress.total }),
    ].filter(Boolean).join(" · ");
    incomplete.hidden = view.progress.done >= view.progress.total;
    exports.hidden = blocks.length === 0;

    renderTools();
    clear(list);
    if (blocks.length === 0) list.append(h("div", { class: "card empty" }, h("p", { text: t("blocks.empty") })));
    for (const block of blocks) list.append(renderBlock(block));
    if (focused) list.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  /** En tête de l'onglet : où partent les textes, le consentement s'il manque, et « traduire tous les blocs complets ». */
  function renderTools() {
    clear(transmit);
    const banner = transmitBanner(t, view, consents, (provider) => {
      consents.add(provider);
      lastSnapshot = "";
      render();
      (batch.querySelector("[data-key=translate-all]:not([disabled])") ?? list.querySelector("[data-key^=act-]:not([disabled])"))?.focus();
    });
    if (banner) transmit.append(banner);

    const plan = translationPlan(view, { includeDoubtful });
    clear(batch);
    batch.hidden = plan.languages === 0 || view.blocks.length === 0;
    if (batch.hidden) return;
    const locked = transmit.querySelector(".transmit__ask") !== null;
    const word = (count) => blockWord(blockLabel, locale, count) ?? t(count > 1 ? "blocks.word.other" : "blocks.word.one");
    const boxId = `blocks-doubtful-${documentId}`;
    batch.append(
      h("button", {
        type: "button", class: "btn btn--primary", disabled: plan.count === 0 || locked,
        text: t("blocks.translate.all", { blocks: word(2), count: plan.count }),
        title: locked ? t("blocks.transmit.locked") : null, dataset: { key: "translate-all" },
        onclick: (event) => translate(event.currentTarget, { includeUncertain: includeDoubtful }),
      }),
      plan.doubtful.length > 0 ? h("div", { class: "blocks__doubtful" },
        h("div", { class: "check" },
          h("input", { type: "checkbox", id: boxId, checked: includeDoubtful, dataset: { key: "include-doubtful" }, onchange: (event) => {
            includeDoubtful = event.currentTarget.checked;
            lastSnapshot = "";
            render();
          } }),
          h("label", { for: boxId, text: t("blocks.translate.include", { count: plan.doubtful.length, blocks: word(plan.doubtful.length) }) })),
        h("p", { class: "block__hint", dir: "auto", text: t("blocks.translate.excluded", { names: plan.doubtful.slice(0, 8).map((item) => item.title || item.id).join(", ") + (plan.doubtful.length > 8 ? "…" : "") }) })) : null);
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
    const pageMark = (part) => h("a", {
      class: "block__mark", href: `#/travaux/${part.jobId}`, text: t("blocks.part", { number: part.pageIndex + 1 }),
      "aria-label": t("blocks.part.label", { page: part.name }), title: part.name,
    });
    let read;
    if (view.markup === "markdown") {
      // Profil en Markdown : le texte est mis en forme d'un seul tenant, les repères posés à leur place.
      const { text, marked } = markParts(block.parts);
      read = markdownView(text, { class: "block__text", mark: (index) => (marked[index] ? pageMark(marked[index]) : null) });
    } else {
      read = h("p", { class: "block__text", dir: "auto" });
      for (const part of block.parts) {
        if (part.text === "") continue;
        read.append(part.separator, pageMark(part), h("span", { text: part.text }));
      }
    }
    const wanted = blockTranslationPlan(view, block);
    const locked = wanted.some((id) => cardView(view, block, view.transforms.find((transform) => transform.id === id), consents).locked);
    // Un geste pour les langues qui manquent ou sont périmées ; absent quand le profil n'en déclare qu'une.
    const languages = translationPlan(view).languages;
    if (languages > 1) {
      header.append(h("div", { class: "block__tools" }, h("button", {
        type: "button", class: "btn btn--small", disabled: wanted.length === 0 || locked,
        text: t(languages === 2 ? "blocks.translate.both" : "blocks.translate.every"),
        "aria-label": t("blocks.translate.block.label", { block: title }),
        title: locked ? t("blocks.transmit.locked") : wanted.length === 0 ? t("blocks.translate.nothing") : null,
        dataset: { key: `both-${block.id}` },
        onclick: (event) => translate(event.currentTarget, { blockIds: [block.id] }),
      })));
    }

    // Une rangée stable : le texte lu, puis une carte par langue, côte à côte. Les textes supplémentaires
    // (orthographe ancienne, relue page par page face à l'image) restent consultables, repliés sous le texte lu.
    const cards = columnsOf(view, block).map((declared) => renderTransform(block, title, declared));
    const row = h("div", { class: "block__row" },
      h("section", { class: "block__column" },
        h("div", { class: "block__head" }, h("h3", { class: "block__heading", text: t("blocks.read") })),
        h("div", { class: "block__meta" }),
        h("div", { class: "block__body" }, block.text === "" ? h("p", { class: "block__hint", text: t("blocks.noText") }) : read,
          endLineBox(endLine(view, block, view.textField)),
          (view.extraTextFields ?? []).map((extra) => renderExtraText(block, extra))),
        h("div", { class: "block__actions" })),
      cards);

    return h("section", { class: `card block${isUncertain ? " block--uncertain" : ""}`, "aria-label": title }, header, reasons, row, renderRetired(block, title));
  }

  /** Résultats gardés de transformations que le profil ne déclare plus : volet replié, seulement s'il y en a. */
  function renderRetired(block, title) {
    const kept = retiredResults(view, block);
    if (kept.length === 0) return null;
    return h("details", { class: "block__retired" },
      h("summary", { class: "block__retired-summary", text: t("blocks.retired.summary", { count: kept.length }), dataset: { key: `retired-${block.id}` } }),
      h("p", { class: "block__hint", text: t("blocks.retired") }),
      kept.map(({ id, label, result }) => {
        const name = labelOf({ id, label }, locale);
        const facts = [result.model, formatDateTime(result.createdAt, locale)].filter(Boolean).join(" · ");
        return h("section", { class: "block__retired-item", "aria-label": name },
          h("div", { class: "block__head" },
            h("h3", { class: "block__heading", text: name, dir: "auto" }),
            trashButton({
              title: t("blocks.retired.delete"), ariaLabel: t("blocks.retired.delete.label", { transform: name, block: title }), label: t("blocks.retired.delete"),
              key: `retired-delete-${block.id}-${id}`,
              onclick: async (event) => {
                if (!window.confirm(t("blocks.retired.deleteConfirm", { transform: name, block: title }))) return;
                event.currentTarget.disabled = true;
                try {
                  await api.deleteTransformResult(documentId, block.id, id);
                } catch (error) {
                  ctx.toast(errorMessage(t, error), "error");
                }
                lastSnapshot = "";
                load();
              },
            })),
          facts ? h("p", { class: "block__facts", text: facts, dir: "auto" }) : null,
          textBox(result.text, "block__text block__text--reconstructed"));
      }));
  }

  /** Relance les pages auxquelles un texte manque, par la boîte de relance commune, préremplie avec elles. */
  async function rerunPages(pages, key) {
    try {
      const jobs = await Promise.all(pages.map((page) => api.job(page.jobId)));
      const targets = jobs.map((job) => attemptTarget(job));
      const target = commonTarget(targets);
      const chosen = await openRerunDialog(ctx, {
        title: t("rerun.title.selection"), intro: t("rerun.intro.pages", { count: pages.length }), names: pages.map((page) => page.name),
        target, mixed: target === null && targets.length > 0, consents,
      });
      if (destroyed || !chosen) return;
      const result = await api.rerunJobs(pages.map((page) => page.jobId), chosen);
      if (destroyed) return;
      ctx.toast(t("rerun.done", { count: result.attempts?.length ?? 0 }), "success");
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
    }
    if (destroyed) return;
    lastSnapshot = "";
    await load();
    list.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
  }

  /** Texte supplémentaire du bloc (réécriture produite à la lecture des pages) : toujours dit reconstruit. */
  function renderExtraText(block, extra) {
    const found = block.extraTexts?.[extra.field];
    const label = labelOf({ id: extra.field, label: extra.label }, locale);
    const incomplete = Boolean(found && found.text !== "" && !found.complete);
    // Fermé par défaut ; le résumé dit déjà si le texte est incomplet pour une partie du bloc.
    const panel = h("details", { class: "block__extra" },
      h("summary", { class: "block__retired-summary", dataset: { key: `extra-${block.id}-${extra.field}` } },
        label, incomplete ? [" ", badge("warning", t("blocks.extra.incomplete.badge"))] : null),
      h("p", { class: "block__hint", text: t("blocks.extra.reconstructed") }));
    if (!found || found.text === "") {
      panel.append(h("p", { class: "block__hint", text: t("blocks.extra.none") }));
      return panel;
    }
    if (incomplete) {
      // Les pages en cause sur une ligne, puis de quoi les relancer d'un geste.
      const key = `extra-rerun-${block.id}-${extra.field}`;
      panel.append(h("div", { class: "notice block__note block__note--warning" },
        h("p", { class: "block__missing" }, h("span", { text: `${t("blocks.extra.incomplete")} ` }),
          found.missing.map((page, index) => [index > 0 ? h("span", { text: ", " }) : null,
            h("a", { class: "link", href: `#/travaux/${page.jobId}`, text: page.name, dir: "auto", dataset: { key: `extra-${block.id}-${extra.field}-${page.jobId}` } })])),
        h("div", { class: "block__actions" }, rerunButton({
          title: t("blocks.extra.rerun.hint"), label: t("blocks.extra.rerun", { count: found.missing.length }), key,
          onclick: () => rerunPages(found.missing, key),
        }))));
    }
    panel.append(textBox(found.text, "block__text block__text--reconstructed"));
    const signed = endLineBox(endLine(view, block, extra.field));
    if (signed) panel.append(signed);
    return panel;
  }

  /**
   * Carte d'une transformation : pour une traduction, la langue, le titre qu'aura l'article et d'où il vient,
   * la traduction, son état, le glossaire appliqué et UN bouton. Fournisseur et modèle sont dits une fois,
   * dans le bandeau de l'onglet.
   */
  function renderTransform(block, title, declared) {
    const label = labelOf(declared, locale);
    const shown = cardView(view, block, declared, consents);
    const meta = h("div", { class: "block__meta" });
    const body = h("div", { class: "block__body" });
    const column = h("section", { class: "block__column block__column--transform", "aria-label": `${label} — ${title}` },
      h("div", { class: "block__head" },
        h("h3", { class: "block__heading", text: label }),
        badge(shown.badge, t(`blocks.state.${shown.state}`))),
      meta, body);

    if (shown.translation) {
      // Le titre de l'article dans cette langue : composé (numéro) ou traduit avec le texte.
      if (shown.title === null) meta.append(h("p", { class: "block__hint", text: t("blocks.title.none") }));
      else {
        meta.append(
          shown.title.text === null ? null : h("p", { class: "block__pubtitle", dir: "auto", lang: declared.language, text: shown.title.text, dataset: { key: `title-${block.id}-${declared.id}` } }),
          h("p", { class: "block__hint", text: t(shown.title.text === null ? "blocks.title.pending" : `blocks.title.${shown.title.origin}`) }));
      }
      if (shown.ownTitle !== null) meta.append(h("p", { class: "block__hint", dir: "auto" }, `${t("blocks.title.own")} `, h("span", { lang: declared.language, text: shown.ownTitle })));
    }

    if (shown.error) {
      const code = shown.error.code;
      body.append(h("div", { class: "notice notice--error block__note" },
        h("p", {}, h("strong", { text: t.has(`joberror.${code}`) ? t(`joberror.${code}`) : code }), shown.error.message ? ` — ${shown.error.message}` : ""),
        // Réponse refusée du modèle : repliée, en texte seul.
        typeof shown.error.raw === "string" && shown.error.raw !== "" ? h("details", { class: "block__glossary" },
          h("summary", { class: "block__retired-summary", text: t("blocks.error.raw"), dataset: { key: `raw-${block.id}-${declared.id}` } }),
          h("pre", { class: "block__raw", dir: "auto", text: shown.error.raw })) : null));
    }
    if (shown.text !== null) {
      if (shown.stale) body.append(h("p", { class: "notice block__note block__note--warning", text: t(shown.translation ? "blocks.stale.translation" : "blocks.stale") }));
      if (shown.uncertain) body.append(h("p", { class: "notice block__note block__note--warning", text: t("blocks.resultUncertain") }));
      body.append(textBox(shown.text, `block__text block__text--reconstructed${shown.stale ? " is-stale" : ""}`, shown.translation ? declared.language : null));
      // Signature traduite : seulement pour la traduction du texte assemblé, à la fin, comme dans l'article.
      const signed = declared.source === undefined ? endLineBox(translatedEndLine(view, view.textField, declared, shown.result), shown.translation ? declared.language : null) : null;
      if (signed) body.append(signed);
      body.append(h("p", { class: "block__facts", dir: "auto", title: t("blocks.reconstructed"),
        text: [t("blocks.madeBy", { model: shown.result.model ?? "" }), formatDateTime(shown.result.createdAt, locale)].filter(Boolean).join(" · ") }));
      // Glossaire du profil appliqué à cette traduction : replié, pour voir pourquoi un mot a été rendu ainsi.
      const count = shown.glossary.length + shown.glossaryUnset.length;
      if (count > 0) {
        body.append(h("details", { class: "block__glossary" },
          h("summary", { class: "block__retired-summary", text: t("blocks.glossary", { count }), dataset: { key: `glossary-${block.id}-${declared.id}` } }),
          h("p", { class: "block__hint", text: t("blocks.glossary.help") }),
          h("ul", { class: "block__glossary-list" },
            shown.glossary.map((line) => h("li", { dir: "auto", text: `${line.source} → ${line.target}${line.note ? ` (${line.note})` : ""}` })),
            shown.glossaryUnset.map((source) => h("li", { dir: "auto", text: `${source} — ${t("blocks.glossary.unset")}` })))));
      }
    } else if (!shown.error) {
      body.append(h("p", { class: "block__hint", text: t(shown.busy ? "blocks.waiting" : shown.translation ? "blocks.notTranslated" : "blocks.notDone") }));
    }

    const actions = h("div", { class: "block__actions" });
    if (shown.action !== null) {
      const kind = shown.translation && shown.action === "run" ? "translate" : shown.action;
      actions.append(h("button", {
        type: "button", class: `btn btn--small${shown.action === "run" ? " btn--primary" : ""}`,
        text: t(`blocks.action.${kind}`), disabled: shown.locked,
        "aria-label": t(`blocks.action.${kind}.label`, { transform: label, block: title }),
        title: shown.locked ? t("blocks.transmit.locked") : null,
        dataset: { key: `act-${block.id}-${declared.id}` },
        onclick: (event) => act(event.currentTarget, shown.action, block.id, declared.id),
      }));
    } else if (view.transformTargets?.[declared.id] == null) {
      actions.append(h("p", { class: "block__hint", text: t("blocks.target.none") }));
    }
    column.append(actions);
    return column;
  }

  async function act(button, action, blockId, transformId) {
    button.disabled = true;
    try {
      if (action === "cancel") await api.cancelTransform(documentId, blockId, transformId);
      else await api.startTransform(documentId, blockId, transformId);
    } catch (error) {
      ctx.toast(errorMessage(t, error), "error");
    }
    lastSnapshot = "";
    load();
  }

  /** Met en file les traductions qui manquent ou sont périmées, pour un bloc ou pour tous les blocs complets. */
  async function translate(button, body) {
    button.disabled = true;
    try {
      const result = await api.translateBlocks(documentId, body);
      ctx.toast(t("blocks.translate.queued", { count: result.queued?.length ?? 0 }), "success");
    } catch (error) {
      ctx.toast(errorMessage(t, error), "error");
    }
    lastSnapshot = "";
    load();
  }

  load();

  return {
    reload: load,
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
