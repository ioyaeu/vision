// Relance d'une page, d'une sélection ou d'un document avec une autre cible : boîte modale qui contient le
// sélecteur commun (montage, fournisseur, mode, modèles). Les essais précédents sont gardés.
import { h } from "./dom.js";
import { dismissOnBackdrop, trapFocus } from "./modal.js";
import { createModelPicker } from "./model-picker.js";

let serial = 0;

/**
 * `target` : cible à proposer d'abord (celle de l'essai retenu) ; `names` : ce qui sera relancé.
 * Rend les champs à envoyer ({ provider, model?, reader?, withImage? }), ou null si la boîte est fermée
 * autrement que par « Relancer ».
 */
export function openRerunDialog(ctx, { title, intro, names = [], target = null }) {
  const { t } = ctx;
  const id = `rerun-${++serial}`;
  let settle = () => {};
  let ready = false;

  const cancel = h("button", { type: "button", class: "btn", text: t("rerun.cancel"), onclick: () => settle(null) });
  const confirm = h("button", {
    type: "button", class: "btn btn--primary", text: t("rerun.confirm"), disabled: true,
    onclick: () => {
      const value = ready ? picker.value() : null;
      if (value) settle(value);
    },
  });
  const failure = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  const picker = createModelPicker(ctx, {
    idPrefix: id,
    onChange: () => {
      confirm.disabled = !ready || picker.value() === null;
    },
  });
  const shown = names.slice(0, 5);
  const element = h("dialog", { class: "confirm rerun", "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-text` },
    h("h2", { class: "confirm__title", id: `${id}-title`, text: title }),
    names.length > 0 ? h("ul", { class: "confirm__names" }, shown.map((name) => h("li", { text: name, dir: "auto" })),
      names.length > shown.length ? h("li", { class: "confirm__rest", text: t("delete.names.more", { count: names.length - shown.length }) }) : null) : null,
    h("div", { class: "confirm__text", id: `${id}-text` }, h("p", { text: intro }), h("p", { text: t("rerun.keeps") })),
    failure, picker.element,
    h("div", { class: "confirm__actions" }, cancel, confirm));
  trapFocus(element);
  dismissOnBackdrop(element, () => settle(null));

  picker.ready.then(() => {
    // Sans avertissement : c'est l'état de départ. La bascule vers un fournisseur distant, ensuite, avertit.
    if (target) picker.applyTarget(target);
    ready = true;
    confirm.disabled = picker.value() === null;
  }).catch(() => {
    failure.textContent = t("rerun.unavailable");
    failure.hidden = false;
  });

  return new Promise((resolve) => {
    let settled = false;
    const onHash = () => settle(null);
    settle = (value) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("hashchange", onHash);
      picker.destroy();
      if (element.open) element.close();
      element.remove();
      resolve(value);
    };
    element.addEventListener("cancel", (event) => {
      event.preventDefault();
      settle(null);
    });
    element.addEventListener("close", () => settle(null));
    // Le lien « gérer les montages » du sélecteur change d'écran : la boîte se ferme.
    window.addEventListener("hashchange", onHash);
    document.body.append(element);
    element.showModal();
    cancel.focus();
  });
}
