// Construction du document sans jamais interpréter de HTML : tout texte passe par textContent.

const PROPERTIES = new Set(["value", "checked", "disabled", "hidden", "open", "multiple", "required", "readOnly", "selected", "indeterminate", "tabIndex"]);

/**
 * Crée un élément. « class » et « text » sont des raccourcis, « dataset » un objet,
 * « onX » un écouteur ; le reste devient un attribut (ignoré si null, undefined ou false).
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = value;
    else if (key === "dataset") Object.assign(element.dataset, value);
    else if (key === "for") element.htmlFor = value;
    else if (key.startsWith("on") && typeof value === "function") element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (PROPERTIES.has(key)) element[key] = value;
    else if (value === false) continue;
    else element.setAttribute(key, value === true ? "" : String(value));
  }
  append(element, children);
  return element;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function clear(element) {
  element.replaceChildren();
  return element;
}

/** Vrai si la cible d'un événement clavier est un champ de saisie. */
export function isEditable(target) {
  return target instanceof HTMLElement
    && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Pastille d'état : une couleur et toujours un libellé. */
export function badge(kind, label) {
  return h("span", { class: `badge badge--${kind}` }, h("span", { class: "badge__dot", "aria-hidden": "true" }), h("span", { text: label }));
}

/** Corbeille discrète : neutre au repos, couleur destructive au survol et au focus. `label` : texte à côté de l'icône. */
export function trashButton({ title, ariaLabel, label = null, key = null, onclick }) {
  return h("button", {
    type: "button", class: `btn btn--small btn--trash${label ? "" : " btn--icon-only"}`, title, "aria-label": ariaLabel,
    dataset: key ? { key } : undefined, onclick,
  }, h("span", { class: "icon icon--trash", "aria-hidden": "true" }), label ? h("span", { text: label }) : null);
}

/**
 * Relance : deux flèches en cercle, neutre au repos, couleur d'accent au survol et au focus (ce n'est pas
 * une action destructive). Sans `label`, bouton-icône seul : `title` et `ariaLabel` disent alors tout.
 */
export function rerunButton({ title, ariaLabel = null, label = null, key = null, disabled = false, onclick }) {
  return h("button", {
    type: "button", class: `btn btn--small btn--rerun${label ? "" : " btn--icon-only"}`, title, "aria-label": ariaLabel, disabled,
    dataset: key ? { key } : undefined, onclick,
  }, h("span", { class: "icon icon--rerun", "aria-hidden": "true" }), label ? h("span", { text: label }) : null);
}

/** Vrai sur un appareil Apple : les raccourcis s'y disent avec ⌘ plutôt que Ctrl. */
export function isApplePlatform(nav = globalThis.navigator) {
  return /mac|iphone|ipad|ipod/i.test(nav?.userAgentData?.platform ?? nav?.platform ?? "");
}

/** Stockage du navigateur, sans erreur s'il est indisponible. */
export const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Navigation privée ou stockage plein : le choix ne sera pas mémorisé.
    }
  },
};
