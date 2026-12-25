// Cadre de recadrage posé sur une image : huit poignées, déplacement à la souris et au clavier.
// L'élément rendu doit recouvrir exactement l'image tournée (voir viewer.js) : le cadre s'y place en
// pourcentages, et un mouvement du pointeur se mesure en fractions de ce rectangle.
import { h } from "./dom.js";
import { FULL, HANDLES, clampBox, isFull, moveBox, nudgeBox, resizeBox } from "./lib/crop.js";

/** Pas d'une flèche du clavier, en fraction de l'image ; avec Maj, dix fois plus. */
const STEP = 0.005;
const BIG_STEP = 0.05;

/**
 * `onChange(box, { final })` : appelé à chaque mouvement ; `final` est vrai quand le geste est terminé
 * (bouton relâché, touche du clavier).
 */
export function createCropOverlay({ t, onChange }) {
  let box = { ...FULL };
  let enabled = true;
  /** Geste en cours : pointeur, cible (« move » ou une poignée), position et cadre de départ. */
  let drag = null;

  // Deux éléments de même géométrie : l'ombre, rognée aux bords de l'image, et le cadre avec ses
  // poignées, qui peuvent dépasser du bord.
  const shade = h("div", { class: "crop__shade-box" });
  const handles = HANDLES.map((name) => h("button", {
    type: "button", class: `crop__handle crop__handle--${name}`, "aria-label": t(`crop.handle.${name}`), dataset: { handle: name },
  }));
  const frame = h("div", { class: "crop__box", tabindex: "0", role: "group", "aria-label": t("crop.box"), "aria-roledescription": t("crop.role") }, handles);
  const element = h("div", { class: "crop" }, h("div", { class: "crop__shade", "aria-hidden": "true" }, shade), frame);

  function render() {
    for (const target of [shade, frame]) {
      target.style.left = `${box.x * 100}%`;
      target.style.top = `${box.y * 100}%`;
      target.style.width = `${box.width * 100}%`;
      target.style.height = `${box.height * 100}%`;
    }
    // Image entière : le cadre laisse passer le pointeur (déplacement de l'image), les poignées restent actives.
    element.classList.toggle("is-full", isFull(box));
    element.hidden = !enabled;
    for (const control of handles) control.disabled = !enabled;
  }

  function change(next, final) {
    box = next;
    render();
    onChange?.({ ...box }, { final });
  }

  const targetOf = (event) => event.target instanceof HTMLElement && event.target.dataset.handle ? event.target.dataset.handle : "move";

  frame.addEventListener("pointerdown", (event) => {
    if (!enabled || (event.pointerType === "mouse" && event.button !== 0)) return;
    // Le geste est pour le cadre : la visionneuse ne déplace pas l'image.
    event.stopPropagation();
    event.preventDefault();
    const area = element.getBoundingClientRect();
    if (area.width === 0 || area.height === 0) return;
    drag = { id: event.pointerId, target: targetOf(event), x: event.clientX, y: event.clientY, start: { ...box }, area, moved: false };
    frame.setPointerCapture(event.pointerId);
    frame.classList.add("is-dragging");
    (event.target instanceof HTMLElement && event.target.dataset.handle ? event.target : frame).focus({ preventScroll: true });
  });
  frame.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    event.stopPropagation();
    const dx = (event.clientX - drag.x) / drag.area.width;
    const dy = (event.clientY - drag.y) / drag.area.height;
    drag.moved = true;
    change(drag.target === "move" ? moveBox(drag.start, dx, dy) : resizeBox(drag.start, drag.target, dx, dy), false);
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    event.stopPropagation();
    const { moved } = drag;
    drag = null;
    frame.classList.remove("is-dragging");
    if (moved) change(box, true);
  };
  frame.addEventListener("pointerup", release);
  frame.addEventListener("pointercancel", release);

  frame.addEventListener("keydown", (event) => {
    if (!enabled || event.altKey || event.metaKey || event.ctrlKey) return;
    const next = nudgeBox(box, targetOf(event), event.key, event.shiftKey ? BIG_STEP : STEP);
    if (!next) return;
    // Les flèches sont pour le cadre ou sa poignée, pas pour déplacer l'image.
    event.preventDefault();
    event.stopPropagation();
    change(next, true);
  });

  render();

  return {
    element,
    get box() {
      return { ...box };
    },
    /** Cadre imposé par l'appelant (page ouverte, détection, réinitialisation) : onChange n'est pas appelé. */
    setBox(next) {
      box = clampBox(next ?? FULL);
      render();
    },
    setEnabled(value) {
      enabled = value;
      render();
    },
    focus: () => frame.focus({ preventScroll: true }),
  };
}
