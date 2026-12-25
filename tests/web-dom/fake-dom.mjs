// Faux document, juste assez pour monter un écran de l'interface dans un essai : éléments, écouteurs,
// attributs. Ce fichier ne contient aucun test.
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export class Node {}
export class El extends Node {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.listeners = {};
    this.attrs = {};
    this.dataset = {};
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.textContent = "";
    this.className = "";
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  append(...items) {
    for (const item of items) {
      item.parent = this;
      this.children.push(item);
    }
  }
  before(...items) { this.parent?.children.splice(this.parent.children.indexOf(this), 0, ...items); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = null; }
  replaceChildren(...items) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...items);
  }
  setAttribute(name, value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(name, listener) { (this.listeners[name] ??= []).push(listener); }
  removeEventListener() {}
  fire(name, event = {}) {
    for (const listener of this.listeners[name] ?? []) listener({ currentTarget: this, target: this, preventDefault() {}, ...event });
  }
  *walk() {
    yield this;
    for (const child of this.children) if (child instanceof El) yield* child.walk();
  }
  find(predicate) {
    for (const element of this.walk()) if (predicate(element)) return element;
    return null;
  }
  /** Texte de l'élément et de ses descendants visibles. */
  get text() {
    if (this.hidden) return "";
    return this.textContent + this.children.map((child) => child.text ?? "").join("");
  }
  /** Vrai si l'élément et tous ses ancêtres sont affichés. */
  get shown() {
    for (let element = this; element; element = element.parent) if (element.hidden) return false;
    return true;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(node) { return [...this.walk()].includes(node); }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
}

/** Installe le faux document ; rend ses écouteurs (clavier, visibilité) et les minuteries en attente. */
export function install() {
  const listeners = {};
  const timers = [];
  const realTimeout = globalThis.setTimeout;
  globalThis.Node = Node;
  globalThis.HTMLElement = El;
  globalThis.CSS = { escape: (text) => text };
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
  const body = new El("body");
  globalThis.document = {
    createElement: (tag) => new El(tag),
    createTextNode: (text) => Object.assign(new El("#text"), { textContent: text }),
    activeElement: null, visibilityState: "visible", baseURI: "http://127.0.0.1:1/", body, title: "",
    addEventListener: (name, listener) => { listeners[name] = listener; },
    removeEventListener() {},
  };
  globalThis.window = { confirm: () => true, addEventListener() {}, removeEventListener() {} };
  return {
    listeners, timers, body,
    /** Les minuteries de l'écran sont retenues : l'essai les déclenche lui-même. */
    holdTimers() {
      globalThis.setTimeout = (run, ms) => { timers.push({ run, ms }); return timers.length; };
      globalThis.clearTimeout = () => {};
    },
    tick: (ms = 5) => new Promise((resolve) => realTimeout(resolve, ms)),
  };
}

/** Remplace, pour le module `parent`, les imports listés par les doublures du dossier stubs/. */
export function stub(parent, specifiers) {
  const stubs = pathToFileURL(fileURLToPath(new URL("./stubs/", import.meta.url))).href;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifiers.includes(specifier) && context.parentURL?.endsWith(parent)) {
        return { url: stubs + specifier.replace(/^(\.\.?\/)+/, ""), shortCircuit: true, format: "module" };
      }
      return next(specifier, context);
    },
  });
}

/** Traducteur d'essai : la clé, suivie de ses paramètres. */
export const t = Object.assign((key, params) => (params ? `${key} ${JSON.stringify(params)}` : key), { has: () => false, locale: "fr" });
