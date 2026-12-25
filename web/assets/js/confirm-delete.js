// Confirmation d'une suppression définitive. <dialog> ouvert par showModal() : le reste de la page est
// inerte, le focus reste dans la boîte, Échap annule. Le bouton par défaut est « Annuler » ; supprimer
// demande un geste sur le bouton rouge et, s'il y a des relectures, une case à cocher de plus.
import { h } from "./dom.js";
import { canConfirm } from "./lib/deletion.js";

const MAX_NAMES = 5;
const COUNT_KEYS = ["documents", "pages", "extractions", "reviews"];
let serial = 0;

/**
 * `kind` : « documents », « page » ou « attempt » (un essai) ; `names` : ce qui est visé, pour le relire
 * avant de confirmer ; `counts` : `{ documents, pages, extractions, reviews }`, annoncés tels quels
 * (`keys` : ceux à annoncer, tous par défaut).
 * Rend `{ confirmed, deleteReviews }` ; fermer la boîte de n'importe quelle autre façon annule.
 */
export function confirmDeletion({ t, kind, names, counts, keys = COUNT_KEYS }) {
  const id = `confirm-delete-${++serial}`;
  const hasReviews = counts.reviews > 0;
  let settle = () => {};
  /** Ferme la boîte et rend la réponse, une seule fois, quel que soit le chemin (bouton, Échap, fond). */
  const finish = (confirmed) => settle(confirmed);

  const title = h("h2", { class: "confirm__title", id: `${id}-title`,
    text: kind === "page" ? t("delete.title.page") : kind === "attempt" ? t("delete.title.attempt") : t("delete.title.documents", { count: counts.documents }) });
  const shown = names.slice(0, MAX_NAMES);
  const targets = h("ul", { class: "confirm__names" }, shown.map((name) => h("li", { text: name, dir: "auto" })),
    names.length > shown.length ? h("li", { class: "confirm__rest", text: t("delete.names.more", { count: names.length - shown.length }) }) : null);
  const summary = h("ul", { class: "confirm__counts" },
    keys.map((key) =>
      h("li", { text: t(`delete.count.${key}`, { count: counts[key] }), dataset: { count: key } })));
  const description = h("div", { id: `${id}-text`, class: "confirm__text" },
    h("p", { text: t("delete.intro") }), summary);

  const cancel = h("button", { type: "button", class: "btn", autofocus: true, text: t("delete.cancel"), onclick: () => finish(false) });
  const remove = h("button", {
    type: "button", class: "btn btn--destructive", text: t("delete.confirm"), disabled: !canConfirm(counts, false),
    onclick: () => {
      if (canConfirm(counts, acknowledge?.checked === true)) finish(true);
    },
  });
  // Le travail de relecture ne part pas par inadvertance : il faut le dire en cochant.
  const acknowledge = hasReviews ? h("input", {
    type: "checkbox", id: `${id}-reviews`,
    onchange: () => {
      remove.disabled = !canConfirm(counts, acknowledge.checked);
    },
  }) : null;
  const reviews = hasReviews ? h("div", { class: "confirm__reviews" },
    h("p", { class: "notice notice--error", text: t("delete.reviews.warning", { count: counts.reviews }) }),
    h("div", { class: "check" }, acknowledge, h("label", { for: `${id}-reviews`, text: t("delete.reviews.confirm", { count: counts.reviews }) }))) : null;

  const element = h("dialog", { class: "confirm", "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-text` },
    title, names.length > 0 ? targets : null, description, reviews,
    h("div", { class: "confirm__actions" }, cancel, remove));

  // Le focus reste dans la boîte : après le dernier élément, Tabulation revient au premier (et inversement).
  const focusable = () => [...element.querySelectorAll("button, input")].filter((item) => !item.disabled);
  element.addEventListener("keydown", (event) => {
    // Entrée dans un champ (la case à cocher) ne déclenche jamais rien.
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey) return;
    const items = focusable();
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
  // Un clic sur le fond assombri annule, comme Échap.
  let pressedOutside = false;
  element.addEventListener("pointerdown", (event) => {
    pressedOutside = event.target === element;
  });
  element.addEventListener("click", (event) => {
    if (event.target === element && pressedOutside) finish(false);
    pressedOutside = false;
  });

  return new Promise((resolve) => {
    let settled = false;
    settle = (confirmed) => {
      if (settled) return;
      settled = true;
      if (element.open) element.close();
      element.remove();
      resolve({ confirmed, deleteReviews: confirmed && hasReviews });
    };
    // Échap : annulation, sans attendre l'événement « close » (retardé dans un onglet en arrière-plan).
    element.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    });
    element.addEventListener("close", () => finish(false));
    document.body.append(element);
    element.showModal();
    cancel.focus();
  });
}
