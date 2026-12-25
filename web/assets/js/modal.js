// Comportement commun d'une boîte modale <dialog> ouverte par showModal() : le focus reste dans la boîte,
// un clic sur le fond assombri l'annule.
const FOCUSABLE = "button, input, select, textarea, a[href]";

/** Éléments de la boîte qui peuvent recevoir le focus : ni désactivés, ni masqués. */
function focusable(element) {
  return [...element.querySelectorAll(FOCUSABLE)].filter((item) => !item.disabled && item.getClientRects().length > 0);
}

/** Après le dernier élément, Tabulation revient au premier (et inversement). */
export function trapFocus(element) {
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey) return;
    const items = focusable(element);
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
}

/** Un clic commencé et fini sur le fond annule, comme Échap. */
export function dismissOnBackdrop(element, cancel) {
  let pressedOutside = false;
  element.addEventListener("pointerdown", (event) => {
    pressedOutside = event.target === element;
  });
  element.addEventListener("click", (event) => {
    if (event.target === element && pressedOutside) cancel();
    pressedOutside = false;
  });
}
