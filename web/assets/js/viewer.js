// Visionneuse de page : ajustement, zoom (molette, pincement, clavier), déplacement, quarts de tour.
// La rotation de départ est donnée par l'appelant, qui est prévenu de chaque quart de tour (onRotate) :
// c'est lui qui la mémorise. Un calque (le cadre de recadrage) peut être posé sur l'image : il occupe
// exactement le rectangle de l'image tournée et suit zoom et déplacement.
import { h } from "./dom.js";
import { normalizeRotation, turnedSize } from "./lib/crop.js";

const MIN_SCALE = 0.05;
const MAX_SCALE = 12;
const STEP = 1.25;
/** Part du volet occupée par une image ajustée en entier : une marge reste pour saisir les poignées du bord. */
const CONTAIN = 0.94;

/**
 * `fit` : « width » ajuste à la largeur, haut de page en haut (relecture) ; « contain » montre l'image
 * entière (recadrage). `overlay` : élément posé sur l'image. `collapsible: false` retire le bouton qui
 * masque l'image sur petit écran.
 */
export function createViewer({ src, alt, t, rotation: initialRotation = 0, fit: fitMode = "width", overlay = null, collapsible = true, onRotate, onLoad }) {
  let scale = 1;
  let x = 0;
  let y = 0;
  let rotation = normalizeRotation(initialRotation);
  let fitted = true;
  let ready = false;
  const pointers = new Map();
  let pinch = null;
  let gestureScale = 1;

  const image = h("img", { class: "viewer__image", alt, draggable: "false", decoding: "async" });
  // La feuille a la taille de l'image tournée à l'écran : le calque s'y place en pourcentages.
  const sheet = h("div", { class: "viewer__sheet" }, image, overlay);
  const failure = h("p", { class: "viewer__message", hidden: true, text: t("viewer.error") });
  const stage = h("div", { class: "viewer__stage", tabindex: "0", role: "group", "aria-label": t("viewer.stage") }, sheet, failure);
  const readout = h("span", { class: "viewer__zoom", "aria-hidden": "true" });

  const button = (label, glyph, action, extra = "") =>
    h("button", { type: "button", class: `btn btn--icon ${extra}`, "aria-label": label, title: label, onclick: action },
      h("span", { "aria-hidden": "true", text: glyph }));

  const collapse = h("button", {
    type: "button", class: "btn btn--quiet viewer__collapse", "aria-expanded": "true", text: t("viewer.hide"), hidden: !collapsible,
    onclick: () => {
      const collapsed = element.classList.toggle("is-collapsed");
      collapse.setAttribute("aria-expanded", String(!collapsed));
      collapse.textContent = t(collapsed ? "viewer.show" : "viewer.hide");
      if (!collapsed && fitted) fit();
    },
  });

  const rotateLeft = button(t("viewer.rotateLeft"), "\u21BA", () => rotate(-90));
  const rotateRight = button(t("viewer.rotateRight"), "\u21BB", () => rotate(90));
  const extras = h("div", { class: "viewer__extras" });
  const toolbar = h("div", { class: "viewer__toolbar", role: "toolbar", "aria-label": t("viewer.toolbar") },
    button(t("viewer.zoomOut"), "\u2212", () => zoomBy(1 / STEP)),
    readout,
    button(t("viewer.zoomIn"), "+", () => zoomBy(STEP)),
    h("button", { type: "button", class: "btn btn--quiet", text: t("viewer.fit"), onclick: () => fit() }),
    rotateLeft, rotateRight, extras, collapse);

  const element = h("section", { class: "viewer", "aria-label": t("viewer.label") }, toolbar, stage);

  const size = () => turnedSize(image.naturalWidth, image.naturalHeight, rotation);

  function apply() {
    const { width, height } = size();
    sheet.style.width = `${width * scale}px`;
    sheet.style.height = `${height * scale}px`;
    sheet.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
    image.style.width = `${image.naturalWidth * scale}px`;
    image.style.height = `${image.naturalHeight * scale}px`;
    image.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`;
    readout.textContent = ready ? `${Math.round(scale * 100)} %` : "";
  }

  /** Ajuste l'image au volet : à sa largeur, haut de page en haut, ou tout entière. */
  function fit() {
    if (!ready || stage.clientWidth === 0) return;
    const { width, height } = size();
    if (fitMode === "contain") {
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(stage.clientWidth / width, stage.clientHeight / height) * CONTAIN));
      x = 0;
      y = 0;
    } else {
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, stage.clientWidth / width));
      x = 0;
      y = Math.max(0, (height * scale - stage.clientHeight) / 2);
    }
    fitted = true;
    apply();
  }

  /** Zoom autour d'un point donné par rapport au centre du volet. */
  function zoomAt(factor, cx = 0, cy = 0) {
    if (!ready) return;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
    const ratio = next / scale;
    x = cx - (cx - x) * ratio;
    y = cy - (cy - y) * ratio;
    scale = next;
    fitted = false;
    apply();
  }

  function zoomBy(factor) {
    zoomAt(factor, 0, 0);
  }

  function rotate(delta) {
    rotation = normalizeRotation(rotation + delta);
    fit();
    onRotate?.(rotation, delta);
  }

  function pan(dx, dy) {
    x += dx;
    y += dy;
    fitted = false;
    apply();
  }

  const fromCenter = (event) => {
    const box = stage.getBoundingClientRect();
    return [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
  };

  image.addEventListener("load", () => {
    ready = true;
    sheet.hidden = false;
    fit();
    onLoad?.({ width: image.naturalWidth, height: image.naturalHeight });
  });
  image.addEventListener("error", () => {
    // Sans adresse (image retirée), il n'y a rien à signaler.
    if (!image.hasAttribute("src")) return;
    sheet.hidden = true;
    failure.hidden = false;
  });

  function load(source) {
    ready = false;
    sheet.hidden = true;
    failure.hidden = true;
    fitted = true;
    apply();
    image.src = source;
  }
  load(src);

  stage.addEventListener("wheel", (event) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : 1;
    const speed = event.ctrlKey ? 0.01 : 0.0015;
    zoomAt(Math.exp(-event.deltaY * unit * speed), ...fromCenter(event));
  }, { passive: false });

  stage.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    stage.classList.add("is-dragging");
    pinch = null;
  });
  stage.addEventListener("pointermove", (event) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.size === 1) {
      pan(event.clientX - previous[0], event.clientY - previous[1]);
      return;
    }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch && distance > 0) {
        const box = stage.getBoundingClientRect();
        zoomAt(distance / pinch, (a[0] + b[0]) / 2 - box.left - box.width / 2, (a[1] + b[1]) / 2 - box.top - box.height / 2);
      }
      pinch = distance;
    }
  });
  const release = (event) => {
    pointers.delete(event.pointerId);
    pinch = null;
    if (pointers.size === 0) stage.classList.remove("is-dragging");
  };
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);

  // Pincement au pavé tactile dans Safari, qui n'envoie pas de molette avec Ctrl.
  stage.addEventListener("gesturestart", (event) => {
    event.preventDefault();
    gestureScale = 1;
  });
  stage.addEventListener("gesturechange", (event) => {
    event.preventDefault();
    zoomAt(event.scale / gestureScale, ...fromCenter(event));
    gestureScale = event.scale;
  });

  stage.addEventListener("keydown", (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const moves = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (moves[event.key]) {
      event.preventDefault();
      pan(...moves[event.key]);
    } else if (event.key === "0") {
      event.preventDefault();
      fit();
    }
  });

  const observer = new ResizeObserver(() => {
    if (fitted) fit();
  });
  observer.observe(stage);

  return {
    element,
    stage,
    /** Emplacement de commandes supplémentaires dans la barre, après les quarts de tour. */
    extras,
    zoomIn: () => zoomBy(STEP),
    zoomOut: () => zoomBy(1 / STEP),
    get rotation() {
      return rotation;
    },
    /** Rotation imposée par l'appelant (page rouverte, réinitialisation) : onRotate n'est pas appelé. */
    setRotation(value) {
      rotation = normalizeRotation(value);
      fit();
    },
    /** Autre image dans la même visionneuse, ajustée de nouveau. */
    setSource(source, { alt: text, rotation: turn = 0 } = {}) {
      if (text !== undefined) image.alt = text;
      rotation = normalizeRotation(turn);
      load(source);
    },
    /** Les quarts de tour ne valent que pour l'image d'origine : ils se désactivent sur un aperçu. */
    setRotatable(value) {
      rotateLeft.disabled = rotateRight.disabled = !value;
    },
    focus: () => stage.focus(),
    destroy() {
      observer.disconnect();
      image.removeAttribute("src");
    },
  };
}
