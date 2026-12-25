// Outil de préparation d'une page, commun à la soumission et à la relecture : visionneuse, quarts de
// tour, cadre ajustable, détection proposée, réinitialisation. L'image montrée est toujours l'originale,
// avec le cadre par-dessus ; un aperçu de l'image envoyée au modèle peut la remplacer un moment.
import { h } from "./dom.js";
import { createCropOverlay } from "./crop-overlay.js";
import { FULL, clampBox, isFull, keptShare, normalizeRotation, toPixels, toPreparation, turnBox } from "./lib/crop.js";
import { formatPercent } from "./lib/format.js";
import { errorMessage } from "./lib/messages.js";
import { createViewer } from "./viewer.js";

/**
 * `detect(rotation)` rend `{ box, confidence }` ou `{ box: null }` (voir POST /images/detect).
 * `onChange(preparation, { final })` : `final` est faux pendant qu'un cadre est tiré à la souris.
 */
export function createPreparationTool({ t, locale, src, alt, preparation, fit = "contain", collapsible = false, detect, onChange }) {
  let rotation = normalizeRotation(preparation?.rotation ?? 0);
  let natural = null; // dimensions de l'image d'origine, connues une fois chargée
  let preview = false;
  let readOnly = false;
  let original = src;
  let serial = 0;
  let detecting = 0; // numéro de la détection en cours (0 : aucune) : une réponse tardive est ignorée
  let message = "";

  const overlay = createCropOverlay({
    t,
    onChange: (_box, { final }) => {
      message = "";
      describe();
      notify(final);
    },
  });
  overlay.setBox(preparation?.crop ?? FULL);

  const viewer = createViewer({
    src, alt, t, rotation, fit, collapsible, overlay: overlay.element,
    onRotate: (next, delta) => {
      // Le cadre suit l'image : il entoure la même zone après le quart de tour.
      overlay.setBox(turnBox(overlay.box, delta));
      rotation = next;
      // Une détection en cours portait sur l'ancienne orientation : sa réponse sera ignorée.
      detecting = 0;
      message = "";
      describe();
      notify(true);
    },
    onLoad: (size) => {
      if (!preview) natural = size;
      describe();
    },
  });

  const detectButton = h("button", { type: "button", class: "btn btn--small", text: t("crop.detect"), hidden: !detect, onclick: () => runDetection() });
  const resetButton = h("button", { type: "button", class: "btn btn--small", text: t("crop.reset"), onclick: () => {
    set({ rotation: 0, crop: null });
    message = t("crop.reset.done");
    describe();
    notify(true);
    viewer.focus();
  } });
  viewer.extras.append(detectButton, resetButton);

  // État du cadre, dit aussi aux lecteurs d'écran ; inséré entre la barre et l'image.
  const status = h("p", { class: "viewer__status", role: "status", "aria-live": "polite" });
  const notice = h("div", { class: "viewer__notice" });
  viewer.stage.before(notice, status);

  const value = () => toPreparation(rotation, overlay.box);
  const notify = (final) => onChange?.(value(), { final });

  function describe() {
    const box = overlay.box;
    const parts = [];
    if (preview) parts.push(t("crop.status.preview"));
    else if (isFull(box)) parts.push(t("crop.status.full"));
    else {
      parts.push(t("crop.status.kept", { share: formatPercent(keptShare(box), locale) }));
      if (natural) {
        const pixels = toPixels(box, natural.width, natural.height, rotation);
        parts.push(t("crop.status.size", { width: pixels.width, height: pixels.height }));
      }
    }
    if (!preview && rotation !== 0) parts.push(t("crop.status.rotation", { degrees: rotation }));
    if (message) parts.push(message);
    status.textContent = parts.join(" · ");
    const locked = preview || readOnly;
    overlay.setEnabled(!locked);
    viewer.setRotatable(!locked);
    detectButton.disabled = locked;
    // Pendant la recherche, le bouton garde le focus : il est seulement signalé occupé.
    if (detecting !== 0) detectButton.setAttribute("aria-disabled", "true");
    else detectButton.removeAttribute("aria-disabled");
    resetButton.disabled = locked || (rotation === 0 && isFull(box));
  }

  async function runDetection() {
    if (!detect || detecting !== 0) return;
    const mine = (detecting = ++serial);
    message = t("crop.detect.running");
    describe();
    let outcome;
    try {
      const found = await detect(rotation);
      if (detecting !== mine) return;
      if (found?.box) {
        overlay.setBox(clampBox(found.box));
        outcome = t("crop.detect.found", { confidence: formatPercent(found.confidence ?? 0, locale) });
      } else {
        outcome = t("crop.detect.none");
      }
    } catch (error) {
      if (detecting !== mine) return;
      outcome = t("crop.detect.failed", { reason: errorMessage(t, error) });
    }
    detecting = 0;
    message = outcome;
    describe();
    notify(true);
  }

  /** Remplace rotation et cadre sans prévenir l'appelant. */
  function set(next) {
    detecting = 0;
    rotation = normalizeRotation(next?.rotation ?? 0);
    overlay.setBox(next?.crop ?? FULL);
    if (!preview) viewer.setRotation(rotation);
  }

  const element = viewer.element;
  element.classList.add("viewer--crop");
  describe();

  return {
    element,
    viewer,
    /** Emplacement d'un bandeau au-dessus de l'image. */
    notice,
    value,
    set(next) {
      set(next);
      message = "";
      describe();
    },
    /** Autre page dans le même outil. */
    setSource(source, { alt: text, preparation: next } = {}) {
      original = source;
      preview = false;
      natural = null;
      detecting = 0;
      message = "";
      rotation = normalizeRotation(next?.rotation ?? 0);
      overlay.setBox(next?.crop ?? FULL);
      viewer.setSource(source, { alt: text, rotation });
      describe();
    },
    /** Aperçu de l'image envoyée au modèle (adresse donnée), ou retour à l'originale et à son cadre (`null`). */
    setPreview(source) {
      preview = source !== null;
      viewer.setSource(preview ? source : original, { rotation: preview ? 0 : rotation });
      describe();
    },
    setReadOnly(value) {
      readOnly = value;
      describe();
    },
    focus: () => viewer.focus(),
    destroy: () => viewer.destroy(),
  };
}
