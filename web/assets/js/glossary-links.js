// Réglages : un lien par profil vers son glossaire. Seuls les profils dont une transformation emploie
// le glossaire sont listés ; sans un tel profil, la section reste absente.
import { clear, h } from "./dom.js";
import { glossaryHash, glossaryProfiles } from "./lib/glossary.js";

export function createGlossaryLinks(ctx) {
  const { t } = ctx;
  let destroyed = false;
  const list = h("ul", { class: "glossary__profiles" });
  const element = h("section", { class: "prefs__section", "aria-labelledby": "prefs-glossaries-title", hidden: true },
    h("h2", { id: "prefs-glossaries-title", class: "prefs__heading", text: t("settings.glossaries") }),
    h("p", { class: "prefs__intro", text: t("settings.glossaries.intro") }), list);
  return {
    element,
    async load() {
      let profiles = [];
      try {
        profiles = glossaryProfiles(await ctx.profiles());
      } catch {
        // Sans la liste des profils, la section reste absente : l'écran des réglages dit déjà la panne.
      }
      if (destroyed) return;
      clear(list).append(...profiles.map((profile) => h("li", {}, h("a", { class: "btn", href: glossaryHash(profile.id), dir: "auto", text: profile.id }))));
      element.hidden = profiles.length === 0;
    },
    destroy() {
      destroyed = true;
    },
  };
}
