// Onglet « Publication » d'un document : un tableau, une ligne par bloc, une colonne « relecture » puis
// une colonne par langue. Une case ouvre le bloc dans cette langue, présenté comme sur le site. Le HTML
// de l'aperçu n'est jamais injecté : ses parties sont rendues en texte. Toute publication part vers un
// site externe : le premier envoi de l'écran se fait par un bouton qui nomme la destination. Un article
// qui n'est plus un brouillon (en ligne, programmé, privé, en attente) n'est jamais présenté comme un
// brouillon : le texte, le bouton et la confirmation disent que son contenu sera remplacé.
import { append, badge, clear, h } from "../dom.js";
import { labelOf, targetView } from "../lib/blocks.js";
import { formatDateTime, formatDay } from "../lib/format.js";
import { errorMessage } from "../lib/messages.js";
import { batchPlan, blockWord, cellView, confirmationsFor, isBusy, lostDatesOf, reviewView, safeLink, skippedByReason } from "../lib/publication.js";
import { markdownView } from "../markdown-view.js";
import { dismissOnBackdrop, trapFocus } from "../modal.js";
import { transmitBanner } from "../transmit-banner.js";

const REFRESH_MS = 3000;
const MAX_LISTED = 8;
let serial = 0;

/** Boîte modale commune : rend ce que `settle(value)` reçoit ; fermée autrement, elle rend null. */
function openModal(build) {
  const id = `publication-${++serial}`;
  return new Promise((resolve) => {
    let settled = false;
    const element = h("dialog", { class: "confirm article", "aria-labelledby": `${id}-title` });
    const onHash = () => settle(null);
    function settle(value) {
      if (settled) return;
      settled = true;
      window.removeEventListener("hashchange", onHash);
      if (element.open) element.close();
      element.remove();
      resolve(value);
    }
    const focus = build({ element, id, settle });
    trapFocus(element);
    dismissOnBackdrop(element, () => settle(null));
    element.addEventListener("cancel", (event) => {
      event.preventDefault();
      settle(null);
    });
    element.addEventListener("close", () => settle(null));
    window.addEventListener("hashchange", onHash);
    document.body.append(element);
    element.showModal();
    focus?.focus();
  });
}

/** `profile` : profil du document (libellé des blocs) ; `onChange` : appelé quand le nombre de publiés a pu changer. */
export function mountPublication(root, ctx, documentId, { profile = null, consents: providerConsents = new Set(), onChange = () => {} } = {}) {
  const { t, api } = ctx;
  const locale = ctx.locale;
  let view = null;
  let blocksView = null;
  let destinationId = null;
  let timer = null;
  let destroyed = false;
  let generation = 0;
  let lastSnapshot = "";
  let lastPublished = null;
  /**
   * Destinations vers lesquelles un envoi a été demandé explicitement sur cet écran. `providerConsents` :
   * fournisseurs distants de traduction autorisés sur l'écran du document, partagés avec l'onglet des blocs.
   */
  const consents = new Set();

  const alert = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const notice = h("div", { class: "notice notice--info", hidden: true });
  const destinationSelect = h("select", { class: "select select--compact", id: "publication-destination", onchange: () => {
    destinationId = Number(destinationSelect.value);
    lastSnapshot = "";
    load();
  } });
  const destinationBox = h("div", { class: "publication__destination", hidden: true },
    h("label", { for: "publication-destination", class: "field__label", text: t("publication.destination") }), destinationSelect);
  const refreshButton = h("button", { type: "button", class: "btn", text: t("publication.refresh"), title: t("publication.refresh.hint"), dataset: { key: "publication-refresh" }, onclick: refreshRemote });
  const publishAllButton = h("button", { type: "button", class: "btn btn--primary", text: t("publication.all"), dataset: { key: "publication-all" }, onclick: publishAll });
  const status = h("p", { class: "blocks__summary", "aria-live": "polite" });
  const datesBox = h("div", { class: "notice notice--warning", role: "status", hidden: true });
  const tableBox = h("div", { class: "card group publication__table", hidden: true });
  const orphansBox = h("div", { class: "publication__orphans", hidden: true });
  const transmit = h("div", { class: "blocks__transmit" });

  root.append(h("div", { class: "publication" },
    h("div", { class: "blocks__bar" }, destinationBox, h("div", { class: "blocks__exports" }, refreshButton, publishAllButton)),
    status, alert, notice, datesBox, transmit, tableBox, orphansBox));

  const destination = () => view?.destinations.find((candidate) => candidate.id === view.destinationId) ?? null;
  const languageName = (language) => (t.has(`publication.language.${language}`) ? t(`publication.language.${language}`) : language.toUpperCase());
  const titleOf = (block) => (block.title !== "" ? block.title : t("blocks.untitled"));
  const statusName = (status) => (t.has(`publication.status.${status}`) ? t(`publication.status.${status}`) : status);
  const lostDateText = ({ site, expected }) => t("publication.dates.cell", { site: formatDay(site, locale), expected: formatDay(expected, locale) });
  const reasonText = (reason) => {
    const key = `publication.reason.${reason.code}`;
    const text = t.has(key) ? t(key, { detail: reason.detail ?? "" }) : reason.code;
    return reason.message ? `${text} ${reason.message}` : text;
  };
  /** Libellé d'un envoi : au premier de l'écran vers cette destination, le bouton la nomme. */
  const sendLabel = (fallback) => {
    const target = destination();
    return target && !consents.has(target.id) ? t("publication.send.to", { destination: target.name }) : fallback;
  };

  async function load() {
    const mine = ++generation;
    clearTimeout(timer);
    try {
      const [result, blocks] = await Promise.all([api.publication(documentId, destinationId ?? undefined), api.blocks(documentId)]);
      if (destroyed || mine !== generation) return;
      view = result;
      blocksView = blocks;
      destinationId = view.destinationId;
      alert.hidden = true;
      render();
      if (lastPublished !== null && lastPublished !== view.counts.published) onChange();
      lastPublished = view.counts.published;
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
    if (view && isBusy(view)) timer = setTimeout(load, REFRESH_MS);
  }
  function onVisibility() {
    if (document.visibilityState === "visible") load();
    else clearTimeout(timer);
  }
  document.addEventListener("visibilitychange", onVisibility);

  function render() {
    const snapshot = JSON.stringify([view, blocksView?.transformTargets, [...providerConsents]]);
    if (snapshot === lastSnapshot) return;
    lastSnapshot = snapshot;
    const focused = document.activeElement?.dataset?.key;

    // Où partent les textes à traduire, et le consentement s'il manque : une fois, en tête de l'onglet.
    clear(transmit);
    const translations = (blocksView?.transforms ?? []).filter((transform) => typeof transform.language === "string" && !transform.retired);
    const banner = translations.length > 0 ? transmitBanner(t, { ...blocksView, transforms: translations }, providerConsents, (provider) => {
      providerConsents.add(provider);
      render();
    }) : null;
    if (banner) transmit.append(banner);

    clear(destinationSelect).append(...view.destinations.map((candidate) =>
      h("option", { value: String(candidate.id), text: candidate.name, selected: candidate.id === view.destinationId })));
    // Le choix n'est proposé que s'il y a plusieurs destinations ; une seule est nommée telle quelle.
    destinationBox.hidden = view.destinations.length < 2;
    const target = destination();
    clear(notice);
    notice.hidden = true;
    if (!target) {
      notice.append(h("p", { text: t("publication.noDestination") }), h("a", { class: "link", href: "#/reglages", text: t("publication.settings") }));
      notice.hidden = false;
    } else if (!target.ready) {
      notice.append(h("p", { text: t("publication.noToken", { destination: target.name }) }), h("a", { class: "link", href: "#/reglages", text: t("publication.settings") }));
      notice.hidden = false;
    }
    const usable = Boolean(target?.ready);
    // Articles en ligne qui ne portent plus la date de leur ordre : dit une fois, avec de quoi la remettre.
    const lost = view.lostDates ?? 0;
    clear(datesBox);
    datesBox.hidden = lost === 0;
    if (lost > 0) {
      datesBox.append(
        h("p", { class: "notice__title", text: t("publication.dates.lost", { count: lost }) }),
        h("p", { text: t("publication.dates.why") }),
        h("button", { type: "button", class: "btn", disabled: !usable, text: t("publication.dates.restore"), dataset: { key: "publication-dates" }, onclick: restoreDates }));
    }
    refreshButton.disabled = !usable || view.counts.published === 0;
    const plan = batchPlan(view, { uncertain: true, unreviewed: true, online: true });
    publishAllButton.disabled = !usable || plan.ready.length === 0;
    publishAllButton.textContent = t("publication.all");
    const label = view.blockLabel ?? profile?.assembly?.blockLabel;
    const word = blockWord(label, locale, view.counts.blocks);
    const single = blockWord(label, locale, 1);
    status.textContent = [
      word ? `${view.counts.blocks} ${word}` : t("blocks.count", { count: view.counts.blocks }),
      t("document.published", { count: view.counts.published }),
      target && view.destinations.length < 2 ? t("publication.destination.one", { destination: target.name }) : null,
    ].filter(Boolean).join(" · ");

    clear(tableBox);
    tableBox.hidden = false;
    if (view.blocks.length === 0) tableBox.append(h("p", { class: "empty", text: t("blocks.empty") }));
    else {
      tableBox.append(h("div", { class: "group__scroll" }, h("table", { class: "jobs publication__grid" },
        h("caption", { class: "visually-hidden", text: t("document.tab.publication") }),
        h("thead", {}, h("tr", {},
          h("th", { scope: "col", text: single ? single.charAt(0).toLocaleUpperCase(locale) + single.slice(1) : t("publication.col.block") }),
          h("th", { scope: "col", text: t("publication.col.review") }),
          view.languages.map((language) => h("th", { scope: "col", text: languageName(language) })))),
        h("tbody", {}, view.blocks.map(renderRow)))));
    }

    clear(orphansBox);
    orphansBox.hidden = view.orphans.length === 0;
    if (view.orphans.length > 0) {
      orphansBox.append(h("div", { class: "notice block__note block__note--warning" },
        h("p", { class: "notice__title", text: t("publication.orphans", { count: view.orphans.length }) }),
        h("p", { text: t("publication.orphans.help") }),
        h("ul", {}, view.orphans.map((orphan) => {
          const link = safeLink(orphan.link);
          return h("li", { class: "publication__orphan" },
            h("span", { text: `${orphan.blockId} · ${languageName(orphan.language)} · ${t("publication.article", { id: orphan.postId })} ` }),
            link ? h("a", { class: "link", href: link, target: "_blank", rel: "noopener noreferrer", text: t("publication.view") }) : null,
            // Ce lien-là, par sa propre clé : son ancien identifiant de bloc peut désigner aujourd'hui un autre bloc.
            h("button", { type: "button", class: "btn btn--small", text: t("publication.forget"), dataset: { key: `orphan-${orphan.id}` },
              onclick: () => forget(orphan.id, orphan.language, `${orphan.blockId} · ${t("publication.article", { id: orphan.postId })}`) }));
        }))));
    }
    if (focused) root.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  function renderRow(block) {
    const title = titleOf(block);
    const review = reviewView(block);
    const job = block.job?.state === "pending" || block.job?.state === "running" ? block.job : null;
    return h("tr", { class: "jobs__row" },
      h("th", { scope: "row", class: "jobs__page" },
        h("span", { class: "publication__block", text: title, dir: "auto" }),
        job ? badge("accent", t(`publication.job.${job.state}`)) : null,
        block.job?.state === "error" ? h("span", { class: "publication__reason", text: `${t("publication.job.error")} ${block.job.error?.message ?? ""}` }) : null),
      h("td", {}, badge(review.badge, t(`publication.review.${review.state}`, { count: review.pages })),
        // Pages restant à relire : chacune ouvre sa relecture.
        block.unreviewed.length > 0 ? h("span", { class: "publication__pages" }, block.unreviewed.slice(0, 3).map((page, index) => [index > 0 ? ", " : null,
          h("a", { class: "link", href: `#/travaux/${page.jobId}`, text: page.name, dir: "auto", dataset: { key: `review-${block.id}-${page.jobId}` } })]),
        block.unreviewed.length > 3 ? ` +${block.unreviewed.length - 3}` : null) : null),
      view.languages.map((language) => {
        const cell = block.languages[language];
        const shown = cellView(cell);
        const first = shown.reasons[0];
        return h("td", { class: "publication__cell" }, h("button", {
          type: "button", class: "publication__open", dataset: { key: `cell-${block.id}-${language}` },
          "aria-label": t("publication.open.label", { block: title, language: languageName(language), state: t(shown.label) }),
          onclick: () => openCell(block.id, language),
        },
        badge(shown.badge, t(shown.label)),
        shown.outdated ? h("span", { class: "publication__reason", text: t("publication.outdated") }) : null,
        shown.lostDate ? h("span", { class: "publication__reason", text: lostDateText(shown.lostDate) }) : null,
        first ? h("span", { class: "publication__reason", text: reasonText(first) }) : null));
      }));
  }

  // --- Actions ---

  async function act(work, done = null) {
    try {
      const result = await work();
      if (destroyed) return null;
      if (done) ctx.toast(typeof done === "function" ? done(result) : done, "success");
      return result ?? true;
    } catch (error) {
      if (!destroyed) ctx.toast(errorMessage(t, error), "error");
      return null;
    } finally {
      if (!destroyed) {
        lastSnapshot = "";
        await load();
      }
    }
  }

  async function refreshRemote() {
    const target = destination();
    if (!target) return;
    refreshButton.disabled = true;
    consents.add(target.id);
    await act(() => api.refreshPublication(documentId, target.id), t("publication.refreshed"));
  }

  /** Remet sur le site la date envoyée aux articles en ligne qui l'ont perdue ; chaque changement est montré avant. */
  async function restoreDates() {
    const target = destination();
    const lost = lostDatesOf(view);
    if (!target || lost.length === 0) return;
    const agreed = await openModal(({ element, id, settle }) => {
      const cancel = h("button", { type: "button", class: "btn", text: t("queue.cancel"), onclick: () => settle(null) });
      append(element, [
        h("h2", { class: "confirm__title", id: `${id}-title`, text: t("publication.dates.confirm", { count: lost.length, destination: target.name }) }),
        h("p", { text: t("publication.dates.confirm.help") }),
        h("div", { class: "group__scroll publication__dates" }, h("ul", {}, lost.map((item) => h("li", { dir: "auto",
          text: `${item.title || t("blocks.untitled")} — ${languageName(item.language)} : ${formatDay(item.site, locale)} → ${formatDay(item.expected, locale)}` })))),
        h("div", { class: "confirm__actions" }, cancel,
          h("button", { type: "button", class: "btn btn--primary", text: t("publication.dates.restore"), dataset: { key: "publication-dates-confirm" }, onclick: () => settle(true) })),
      ]);
      return cancel;
    });
    if (destroyed) return;
    if (!agreed) return root.querySelector('[data-key="publication-dates"]')?.focus();
    consents.add(target.id);
    const button = root.querySelector('[data-key="publication-dates"]');
    if (button) button.disabled = true;
    await act(() => api.restoreDates(documentId, target.id), (result) => [
      t("publication.dates.restored", { count: result.restored }),
      ...skippedByReason(result.skipped).map(([reason, count]) => t(`publication.dates.skipped.${reason}`, { count })),
    ].join(" "));
  }

  /** Oublie un lien, désigné par sa propre clé (jamais par l'identifiant d'un bloc). */
  function forget(recordId, language, name) {
    if (!Number.isInteger(recordId)) return null;
    if (!window.confirm(t("publication.forget.confirm", { block: name, language: languageName(language) }))) return null;
    return act(() => api.forgetPublication(documentId, recordId), t("publication.forgotten"));
  }

  /** Bloc dans une langue, présenté comme sur le site, avec ce qu'on peut en faire. */
  async function openCell(blockId, language) {
    const block = view?.blocks.find((candidate) => candidate.id === blockId);
    const cell = block?.languages[language];
    const target = destination();
    if (!block || !cell) return;
    const shown = cellView(cell);
    const title = titleOf(block);
    const needed = confirmationsFor(block, cell);
    const key = `cell-${blockId}-${language}`;

    const choice = await openModal(({ element, id, settle }) => {
      const preview = h("div", { class: "article__preview", "aria-busy": "true" }, h("p", { class: "field__help", text: t("common.loading") }));
      const close = h("button", { type: "button", class: "btn", text: t("publication.close"), onclick: () => settle(null) });
      const boxes = needed.map((name) => {
        const box = h("input", { type: "checkbox", id: `${id}-${name}`, dataset: { confirm: name }, onchange: () => refresh() });
        const label = name === "createCategories" ? t("publication.confirm.createCategories", { categories: shown.categories.join(", ") })
          : name === "online" ? t(`publication.confirm.online.${shown.online}`) : t(`publication.confirm.${name}`);
        return h("div", { class: "check" }, box, h("label", { for: `${id}-${name}`, text: label }));
      });
      const confirmed = () => Object.fromEntries([...element.querySelectorAll("input[data-confirm]")].filter((box) => box.checked).map((box) => [box.dataset.confirm, true]));
      const publish = shown.canPublish && target?.ready ? h("button", {
        // Hors brouillon, le bouton dit ce qu'il fait : remplacer un contenu en ligne, programmé, privé ou en attente.
        type: "button", class: "btn btn--primary", text: shown.online ? t(`publication.replace.${shown.online}`, { destination: target.name })
          : sendLabel(t(shown.article && !shown.article.provisional ? "publication.update" : "publication.publish")),
        dataset: { key: "article-publish" },
        onclick: () => settle({ action: "publish", confirm: confirmed() }),
      }) : null;
      function refresh() {
        if (publish) publish.disabled = needed.some((name) => !confirmed()[name]);
      }
      refresh();

      const actions = [];
      let lockedNote = null;
      // Traduire ou refaire la traduction : une transformation du bloc, lancée ici comme dans l'onglet des blocs.
      const transforms = cell.transforms ?? [];
      if (shown.translate !== null) {
        for (const transformId of transforms) {
          const declared = (blocksView?.transforms ?? []).find((transform) => transform.id === transformId);
          const where = targetView(blocksView, transformId, providerConsents);
          const name = labelOf(declared ?? { id: transformId }, locale);
          // Le consentement se donne dans le bandeau de l'onglet, une fois : sans lui, le bouton ne transmet rien.
          actions.push(h("button", {
            type: "button", class: "btn", dataset: { key: `article-translate-${transformId}` }, disabled: !where.known || where.needsConsent,
            text: t(shown.translate === "run" ? "publication.translate" : "publication.retranslate"),
            "aria-label": `${t(shown.translate === "run" ? "publication.translate" : "publication.retranslate")} — ${name}`,
            title: where.needsConsent ? t("blocks.transmit.locked") : !where.known ? t("blocks.target.none") : null,
            onclick: () => settle({ action: "translate", transformId }),
          }));
          if (where.needsConsent) lockedNote = h("p", { class: "block__hint", text: t("blocks.transmit.locked") });
        }
      }
      if (block.job?.state === "pending" || block.job?.state === "running") {
        actions.push(h("button", { type: "button", class: "btn", text: t("publication.cancel"), onclick: () => settle({ action: "cancel" }) }));
      }
      const link = safeLink(shown.article?.link);
      if (link) actions.push(h("a", { class: "btn", href: link, target: "_blank", rel: "noopener noreferrer", text: t("publication.view") }));
      if (shown.article) actions.push(h("button", { type: "button", class: "btn btn--quiet", text: t("publication.forget"), onclick: () => settle({ action: "forget" }) }));

      // Article équivalent trouvé sur le site : le rattacher, plutôt que d'en créer un second.
      const candidates = shown.candidates.length === 0 ? null : h("div", { class: "notice notice--info article__candidates" },
        h("p", { class: "notice__title", text: t("publication.candidates", { count: shown.candidates.length }) }),
        h("ul", {}, shown.candidates.map((candidate) => {
          const address = safeLink(candidate.link);
          return h("li", { class: "publication__orphan" },
            h("span", { dir: "auto", text: `${candidate.title} · ${statusName(candidate.status)} ` }),
            address ? h("a", { class: "link", href: address, target: "_blank", rel: "noopener noreferrer", text: t("publication.view") }) : null,
            h("button", { type: "button", class: "btn btn--small", text: t("publication.attach"), dataset: { key: `attach-${candidate.postId}` },
              onclick: () => settle({ action: "attach", postId: candidate.postId }) }));
        })));

      const facts = shown.article ? [
        t("publication.article", { id: shown.article.postId }),
        shown.article.status ? statusName(shown.article.status) : null,
        shown.article.sentAt ? t("publication.sentAt", { date: formatDateTime(shown.article.sentAt, locale) }) : null,
        shown.article.attached ? t("publication.fact.attached") : null,
        shown.article.linked === false ? t("publication.fact.unlinked") : null,
      ].filter(Boolean).join(" · ") : "";

      append(element, [
        h("h2", { class: "confirm__title", id: `${id}-title`, dir: "auto", text: t("publication.dialog.title", { block: title, language: languageName(language) }) }),
        h("div", { class: "article__state" }, badge(shown.badge, t(shown.label)), shown.outdated ? h("span", { class: "publication__reason", text: t("publication.outdated") }) : null,
          shown.lostDate ? h("span", { class: "publication__reason", text: lostDateText(shown.lostDate) }) : null),
        facts ? h("p", { class: "block__facts", text: facts, dir: "auto" }) : null,
        shown.reasons.length > 0 ? h("ul", { class: "notice block__reasons" }, shown.reasons.map((reason) => h("li", { text: reasonText(reason) }))) : null,
        candidates, preview,
        boxes.length > 0 ? h("div", { class: "confirm__reviews" }, h("p", { class: "notice notice--warning", text: t("publication.confirm.intro") }), boxes) : null,
        target && publish ? (shown.online
          ? h("p", { class: "notice notice--warning", dataset: { key: "article-online" }, text: t(`publication.target.${shown.online}`, { destination: target.name }) })
          : h("p", { class: "block__target block__target--remote", text: t("publication.target", { destination: target.name }) })) : null,
        lockedNote,
        h("div", { class: "confirm__actions" }, close, actions, publish)]);

      // Aperçu : titre, texte commun, séparateur, intertitre, texte de la langue — en texte seul.
      // Sans titre possible, l'article ne peut pas être rendu : inutile de le demander, les raisons sont déjà dites.
      const article = typeof cell.title === "string" ? api.publicationPreview(documentId, blockId, language) : Promise.reject({ code: "not_ready" });
      article.then((article) => {
        append(clear(preview), [
          h("h3", { class: "article__title", dir: "auto", text: article.title }),
          article.parts.map((part) => (part.type === "separator" ? h("hr", { class: "article__rule" })
            : part.type === "heading" ? h("h4", { class: "article__heading", dir: "auto", text: part.text })
              : part.type === "line" ? h("p", { class: `article__text article__line${part.align === "right" ? " article__line--right" : ""}`, dir: "auto", text: part.text })
              // Profil en Markdown : le texte est montré mis en forme, comme le site le rendra.
              : article.markup === "markdown" ? markdownView(part.paragraphs.join("\n"), { class: "article__text" })
                : part.paragraphs.map((paragraph) => h("p", { class: "article__text", dir: "auto", text: paragraph })))),
        ]);
      }).catch((error) => {
        clear(preview).append(h("p", { class: "field__help", text: error?.code === "not_ready" ? t("publication.preview.none") : errorMessage(t, error) }));
      }).finally(() => preview.removeAttribute("aria-busy"));
      return close;
    });

    if (destroyed) return;
    const back = () => root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
    if (!choice) return back();
    if (choice.action === "publish" && target) {
      consents.add(target.id);
      await act(() => api.publishBlock(documentId, blockId, { destinationId: target.id, languages: [language], confirm: choice.confirm }), t("publication.queued", { count: 1 }));
    } else if (choice.action === "attach" && target) {
      consents.add(target.id);
      await act(() => api.attachArticle(documentId, blockId, language, { destinationId: target.id, postId: choice.postId }), t("publication.attached"));
    } else if (choice.action === "translate") {
      await act(() => api.startTransform(documentId, blockId, choice.transformId));
    } else if (choice.action === "cancel") await act(() => api.cancelPublish(documentId, blockId));
    else if (choice.action === "forget") await forget(shown.article?.id, language, title);
    back();
  }

  /** « Publier en brouillon tous les blocs prêts » : ce qui partira, ce qui est bloqué, les confirmations à cocher. */
  async function publishAll() {
    const target = destination();
    if (!view || !target) return;
    const confirm = await openModal(({ element, id, settle }) => {
      const lists = h("div", { class: "article__lists" });
      const cancel = h("button", { type: "button", class: "btn", text: t("delete.cancel"), onclick: () => settle(null) });
      const send = h("button", { type: "button", class: "btn btn--primary", dataset: { key: "publication-all-confirm" }, onclick: () => settle(confirmed()) });
      const base = batchPlan(view, {});
      const boxes = ["uncertain", "unreviewed", "online"].filter((name) => base.confirmations[name] > 0).map((name) => {
        const box = h("input", { type: "checkbox", id: `${id}-${name}`, dataset: { confirm: name }, onchange: () => refresh() });
        return h("div", { class: "check" }, box, h("label", { for: `${id}-${name}`, text: t(`publication.all.confirm.${name}`, { count: base.confirmations[name] }) }));
      });
      const confirmed = () => Object.fromEntries([...element.querySelectorAll("input[data-confirm]")].filter((box) => box.checked).map((box) => [box.dataset.confirm, true]));
      const listOf = (items, line) => h("ul", { class: "confirm__names" }, items.slice(0, MAX_LISTED).map((item) => h("li", { dir: "auto", text: line(item) })),
        items.length > MAX_LISTED ? h("li", { class: "confirm__rest", text: t("delete.names.more", { count: items.length - MAX_LISTED }) }) : null);
      function refresh() {
        const plan = batchPlan(view, confirmed());
        append(clear(lists), [
          h("h3", { class: "block__heading", text: t("publication.all.ready", { count: plan.ready.length }) }),
          plan.ready.length > 0 ? listOf(plan.ready, (item) => `${item.title || t("blocks.untitled")} — ${item.languages.map(languageName).join(", ")}`) : h("p", { class: "field__help", text: t("publication.all.none") }),
          plan.blocked.length > 0 ? [
            h("h3", { class: "block__heading", text: t("publication.all.blocked", { count: plan.blocked.length }) }),
            listOf(plan.blocked, (item) => `${item.title || t("blocks.untitled")} — ${item.reasons.map(reasonText).join(" ; ")}`),
          ] : null,
          plan.upToDate.length > 0 ? h("p", { class: "field__help", text: t("publication.all.upToDate", { count: plan.upToDate.length }) }) : null,
        ]);
        send.disabled = plan.ready.length === 0;
        // Des articles en ligne partent avec le lot : le bouton ne parle plus de brouillon.
        send.textContent = confirmed().online ? t("publication.all.send.online", { count: plan.ready.length, destination: target.name })
          : consents.has(target.id) ? t("publication.all.send", { count: plan.ready.length }) : t("publication.send.to", { destination: target.name });
      }
      refresh();
      append(element, [
        h("h2", { class: "confirm__title", id: `${id}-title`, text: t("publication.all") }),
        h("p", { class: "confirm__text", text: t(base.online.length > 0 ? "publication.all.intro.online" : "publication.all.intro", { destination: target.name }) }),
        lists,
        // Articles qui ne sont plus des brouillons : nommés un à un ; ils ne partent qu'avec la case cochée.
        base.online.length > 0 ? h("div", { class: "notice notice--warning", dataset: { key: "publication-all-online" } },
          h("p", { class: "notice__title", text: t("publication.all.online", { count: base.online.length }) }),
          listOf(base.online, (item) => `${item.title || t("blocks.untitled")} — ${languageName(item.language)} (${statusName(item.status)})`)) : null,
        boxes.length > 0 ? h("div", { class: "confirm__reviews" }, boxes) : null,
        h("div", { class: "confirm__actions" }, cancel, send)]);
      return cancel;
    });
    if (destroyed) return;
    if (confirm) {
      consents.add(target.id);
      await act(() => api.publishDocument(documentId, { destinationId: target.id, confirm }), (result) => t("publication.queued", { count: result.queued?.length ?? 0 }));
    }
    publishAllButton.focus();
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
