// Bandeau commun aux onglets d'un document : où partent les textes à traduire (fournisseur et modèle, dits
// une fois) et, pour un fournisseur distant, le consentement à la transmission, demandé une fois par écran
// et par fournisseur. Tant qu'il manque, aucun bouton de traduction ne transmet rien.
import { h } from "./dom.js";
import { consentNeeds } from "./lib/blocks.js";

/** `onAllow(provider)` : appelé quand l'utilisateur autorise la transmission. Rend null s'il n'y a rien à dire. */
export function transmitBanner(t, view, consents, onAllow) {
  const { targets, pending } = consentNeeds(view, consents);
  if (targets.length === 0) return null;
  return h("div", { class: "transmit", dataset: { key: "transmit" } }, targets.map((target) => {
    const model = target.models.join(", ");
    if (!pending.includes(target.provider)) {
      return h("p", { class: `block__target${target.remote ? " block__target--remote" : ""}`, dir: "auto",
        text: t(target.remote ? "blocks.transmit.allowed" : "blocks.transmit.local", { provider: target.provider, model }) });
    }
    return h("div", { class: "notice notice--warning transmit__ask", role: "status" },
      h("p", { dir: "auto", text: t("blocks.transmit.ask", { provider: target.provider, model }) }),
      h("div", { class: "notice__actions" }, h("button", {
        type: "button", class: "btn btn--primary", text: t("blocks.transmit.allow", { provider: target.provider }),
        dataset: { key: `allow-${target.provider}` }, onclick: () => onAllow(target.provider),
      })));
  }));
}
