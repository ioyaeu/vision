// Relance d'une page, d'une sélection ou d'un document avec une autre cible : boîte modale qui contient le
// sélecteur commun (montage, fournisseur, mode, modèles). Les essais précédents sont gardés.
import { h } from "./dom.js";
import { needsConsent } from "./lib/models.js";
import { dismissOnBackdrop, trapFocus } from "./modal.js";
import { createModelPicker } from "./model-picker.js";

let serial = 0;

/**
 * `target` : cible à proposer d'abord (celle de l'essai retenu, ou la cible commune d'une sélection) ;
 * `mixed` : les éléments n'ont pas tous la même cible, la boîte demande de choisir au lieu d'en présumer
 * une ; `names` : ce qui sera relancé ; `consents` : fournisseurs distants pour lesquels la transmission
 * a déjà été demandée sur l'écran appelant (complété ici).
 * Rend les champs à envoyer ({ provider, model?, reader?, withImage? }), ou null si la boîte est fermée
 * autrement que par son bouton de confirmation.
 */
export function openRerunDialog(ctx, { title, intro, names = [], target = null, mixed = false, consents = new Set() }) {
  const { t } = ctx;
  const id = `rerun-${++serial}`;
  let settle = () => {};
  let ready = false;

  const cancel = h("button", { type: "button", class: "btn", text: t("rerun.cancel"), onclick: () => settle(null) });
  const confirm = h("button", {
    type: "button", class: "btn btn--primary", text: t("rerun.confirm"), disabled: true, dataset: { key: "rerun-confirm" },
    onclick: () => {
      const value = ready && chosen() ? picker.value() : null;
      if (!value) return;
      // Le bouton nommait le fournisseur distant : ce clic est la demande explicite de transmission.
      const remote = picker.remoteProvider();
      if (remote !== null) consents.add(remote);
      settle(value);
    },
  });
  const failure = h("p", { class: "notice notice--error", role: "alert", hidden: true });
  // Cibles mixtes : rien n'est présumé, la cible affichée ne vaut que si l'utilisateur la confirme.
  const mixedBox = h("input", { type: "checkbox", id: `${id}-mixed`, onchange: () => refresh() });
  const mixedNotice = h("div", { class: "notice notice--info rerun__mixed", hidden: !mixed },
    h("p", { text: t("rerun.mixed") }),
    h("div", { class: "check" }, mixedBox, h("label", { for: `${id}-mixed`, text: t("rerun.mixed.confirm") })));
  const chosen = () => !mixed || mixedBox.checked;
  function refresh() {
    confirm.disabled = !ready || !chosen() || picker.value() === null;
    const remote = ready ? picker.remoteProvider() : null;
    confirm.textContent = needsConsent(remote, consents) ? t("rerun.confirm.remote", { provider: remote }) : t("rerun.confirm");
  }
  const picker = createModelPicker(ctx, { idPrefix: id, onChange: () => refresh() });
  const shown = names.slice(0, 5);
  const element = h("dialog", { class: "confirm rerun", "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-text` },
    h("h2", { class: "confirm__title", id: `${id}-title`, text: title }),
    names.length > 0 ? h("ul", { class: "confirm__names" }, shown.map((name) => h("li", { text: name, dir: "auto" })),
      names.length > shown.length ? h("li", { class: "confirm__rest", text: t("delete.names.more", { count: names.length - shown.length }) }) : null) : null,
    h("div", { class: "confirm__text", id: `${id}-text` }, h("p", { text: intro }), h("p", { text: t("rerun.keeps") })),
    failure, mixedNotice, picker.element,
    h("div", { class: "confirm__actions" }, cancel, confirm));
  trapFocus(element);
  dismissOnBackdrop(element, () => settle(null));

  picker.ready.then(() => {
    // La cible proposée devient la cible effective : si elle est distante, le sélecteur l'annonce d'emblée.
    if (target && !mixed) picker.applyTarget(target, { exclusive: true });
    ready = true;
    refresh();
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
