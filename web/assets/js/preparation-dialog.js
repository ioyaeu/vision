// Boîte modale de préparation d'une page avant l'envoi : la page en grand, tournée et recadrée.
// <dialog> ouvert par showModal() : le reste de la page est inerte, le focus reste dans la boîte,
// Échap la ferme et le focus revient sur la vignette d'où l'on vient.
import { h } from "./dom.js";
import { isFull } from "./lib/crop.js";
import { createPreparationTool } from "./preparation-tool.js";

let serial = 0;

/**
 * `pages()` rend les pages du dossier ({ name, file, rotation, crop }) ; `canEdit(page)` dit si la page
 * peut encore être préparée ; `detect(page, rotation)` propose un cadre. `onChange(page)` est appelé quand
 * la préparation d'une page change, `onApply(kind, page)` (« crop » ou « rotation ») pour l'étendre à
 * toutes les pages : il rend le nombre de pages touchées.
 */
export function createPreparationDialog({ t, locale, pages, canEdit, detect, onChange, onApply }) {
  const id = `prep-${++serial}`;
  let index = -1;
  let url = null;
  let tool = null;
  let opener = null;

  const title = h("h2", { class: "prep__title", id: `${id}-title`, dir: "auto" });
  const position = h("p", { class: "prep__position" });
  const closeButton = h("button", { type: "button", class: "btn btn--icon btn--quiet", "aria-label": t("prepare.close"), title: t("prepare.close"), onclick: () => close() },
    h("span", { "aria-hidden": "true", text: "\u2715" }));
  const body = h("div", { class: "prep__body" });
  const feedback = h("p", { class: "prep__feedback", role: "status", "aria-live": "polite" });
  const previous = h("button", { type: "button", class: "btn", text: t("prepare.previous"), onclick: () => show(index - 1) });
  const next = h("button", { type: "button", class: "btn", text: t("prepare.next"), onclick: () => show(index + 1) });
  const applyCrop = h("button", { type: "button", class: "btn", text: t("prepare.applyCrop"), onclick: () => apply("crop") });
  const applyRotation = h("button", { type: "button", class: "btn", text: t("prepare.applyRotation"), onclick: () => apply("rotation") });
  const done = h("button", { type: "button", class: "btn btn--primary", text: t("prepare.done"), onclick: () => close() });
  const help = h("p", { class: "field__help prep__help", id: `${id}-help`, text: t("prepare.help") });

  const element = h("dialog", { class: "prep", "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-help` },
    h("header", { class: "prep__head" }, h("div", { class: "prep__heading" }, title, position), closeButton),
    body, help,
    h("footer", { class: "prep__foot" },
      h("div", { class: "prep__pager" }, previous, next),
      h("div", { class: "prep__apply" }, applyCrop, applyRotation),
      feedback, done));

  const current = () => pages()[index] ?? null;

  function release() {
    if (url) URL.revokeObjectURL(url);
    url = null;
  }

  function refresh() {
    const page = current();
    const list = pages();
    if (!page) return;
    const editable = canEdit(page);
    previous.disabled = index <= 0;
    next.disabled = index >= list.length - 1;
    // Sans cadre, « appliquer ce cadre » rendrait toutes les pages entières : c'est le rôle de « Réinitialiser » page par page.
    applyCrop.disabled = !editable || isFull(page.crop) || list.length < 2;
    applyRotation.disabled = !editable || list.length < 2;
    tool?.setReadOnly(!editable);
  }

  function show(target) {
    const list = pages();
    if (target < 0 || target >= list.length) return;
    index = target;
    const page = list[index];
    release();
    url = URL.createObjectURL(page.file);
    title.textContent = page.name;
    position.textContent = t("prepare.position", { page: index + 1, total: list.length });
    feedback.textContent = "";
    const preparation = { rotation: page.rotation, crop: page.crop };
    const alt = t("viewer.alt", { page: page.name });
    if (tool) tool.setSource(url, { alt, preparation });
    else {
      tool = createPreparationTool({
        t, locale, src: url, alt, preparation, fit: "contain",
        detect: (rotation) => detect(current(), rotation),
        onChange: (value) => {
          const edited = current();
          if (!edited) return;
          edited.rotation = value.rotation;
          edited.crop = value.crop;
          feedback.textContent = "";
          refresh();
          onChange(edited);
        },
      });
      body.append(tool.element);
    }
    refresh();
  }

  function apply(kind) {
    const page = current();
    if (!page) return;
    const count = onApply(kind, page);
    feedback.textContent = t(kind === "crop" ? "prepare.applied.crop" : "prepare.applied.rotation", { count });
  }

  function close() {
    if (element.open) element.close();
  }

  element.addEventListener("close", () => {
    release();
    index = -1;
    // Retour sur la vignette d'où l'on vient, si elle existe encore.
    if (opener?.isConnected) opener.focus();
    opener = null;
  });
  // Le focus reste dans la boîte : après le dernier élément, Tabulation revient au premier (et inversement),
  // sans passer par les commandes du navigateur.
  const focusable = () => [...element.querySelectorAll('button, [tabindex="0"]')]
    .filter((item) => !item.disabled && item.getClientRects().length > 0);
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey) return;
    const items = focusable();
    if (items.length === 0) return;
    const first = items[0], last = items.at(-1);
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !element.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !element.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  });
  // Page précédente et suivante au clavier, sans quitter la boîte.
  element.addEventListener("keydown", (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key !== "PageUp" && event.key !== "PageDown") return;
    event.preventDefault();
    show(index + (event.key === "PageUp" ? -1 : 1));
  });
  // Un clic sur le fond assombri ferme la boîte, comme Échap ; un geste commencé dans la boîte et
  // relâché dehors (un cadre que l'on tire) ne la ferme pas.
  let pressedOutside = false;
  element.addEventListener("pointerdown", (event) => {
    pressedOutside = event.target === element;
  });
  element.addEventListener("click", (event) => {
    if (event.target === element && pressedOutside) close();
    pressedOutside = false;
  });

  return {
    element,
    get isOpen() {
      return element.open;
    },
    /** `from` : l'élément qui reprendra le focus à la fermeture. */
    open(target, from = null) {
      opener = from;
      if (!element.open) element.showModal();
      show(target);
      tool?.focus();
    },
    close,
    /** À appeler quand la liste des pages ou leur état a changé pendant que la boîte est ouverte. */
    refresh,
    destroy() {
      close();
      release();
      tool?.destroy();
      element.remove();
    },
  };
}
