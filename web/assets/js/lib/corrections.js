// Correction manuelle d'un résultat de transformation (une traduction) sur l'écran des blocs : champs à
// saisir et brouillons non enregistrés. Logique seule, sans affichage ni réseau.
import { sourceText } from "./blocks.js";

/**
 * Champs du mode édition : une entrée par sortie que le bloc demande aujourd'hui, dans l'ordre déclaré
 * (une sortie dont la source est vide n'est pas demandée : pas de titre à corriger sans titre propre).
 * `value` : ce que porte le résultat affiché, vide pour une sortie qu'il n'a pas. `main` : la sortie qui
 * transforme le texte assemblé ; `line` : sortie tirée d'un champ du bloc (titre, signature), sur une ligne.
 * Sans sorties nommées : un seul champ, « text ». Aucun champ sans résultat.
 */
export function correctionFields(block, declared, result) {
  if (!result || typeof result !== "object") return [];
  const outputs = declared?.outputs && typeof declared.outputs === "object" ? Object.entries(declared.outputs) : null;
  const sourceOf = (output) => (typeof output?.source === "string" ? output.source : null);
  const main = outputs ? (outputs.find(([, output]) => sourceOf(output) === null) ?? outputs[0])?.[0] : "text";
  const wanted = outputs
    ? outputs.map(([name, output]) => ({ name, source: sourceText(block, sourceOf(output) === null ? {} : { source: sourceOf(output) }), line: name !== main && sourceOf(output) !== null }))
    : [{ name: "text", source: sourceText(block, declared), line: false }];
  return wanted.filter(({ source }) => source.trim() !== "").map(({ name, line }) => {
    const kept = result.outputs?.[name];
    return { name, value: typeof kept === "string" ? kept : name === main && !result.outputs && typeof result.text === "string" ? result.text : "", line, main: name === main };
  });
}

/** Résultat tel que le montrerait l'aperçu avec les valeurs saisies : le texte principal et, s'il en porte, ses sorties. */
export function draftResult(fields, values, result) {
  const main = fields.find((field) => field.main)?.name;
  const text = main === undefined ? "" : values[main] ?? "";
  return result?.outputs || fields.length > 1 ? { ...result, text, outputs: Object.fromEntries(fields.map((field) => [field.name, values[field.name] ?? ""])) } : { ...result, text };
}

/**
 * Saisies non enregistrées, par carte. Un brouillon s'ouvre sur les valeurs du résultat affiché et les
 * suit tant que rien n'y a été saisi ; dès qu'une valeur diffère, il est gardé tel quel — bascule,
 * rafraîchissement de l'écran ou nouveau résultat n'y changent rien — jusqu'à l'enregistrement ou l'abandon.
 */
export function createDrafts() {
  const drafts = new Map();
  const dirty = (key) => {
    const draft = drafts.get(key);
    return Boolean(draft) && Object.keys(draft.values).some((name) => draft.values[name] !== draft.base[name]);
  };
  return {
    /** Valeurs à montrer dans les champs ; un champ apparu depuis l'ouverture s'ajoute sans toucher à la saisie. */
    open(key, fields) {
      const fresh = Object.fromEntries(fields.map((field) => [field.name, field.value]));
      const draft = drafts.get(key);
      if (!draft || !dirty(key)) drafts.set(key, { base: fresh, values: { ...fresh } });
      else {
        draft.base = Object.fromEntries(fields.map((field) => [field.name, Object.hasOwn(draft.base, field.name) ? draft.base[field.name] : field.value]));
        draft.values = Object.fromEntries(fields.map((field) => [field.name, Object.hasOwn(draft.values, field.name) ? draft.values[field.name] : field.value]));
      }
      return { ...drafts.get(key).values };
    },
    values: (key) => ({ ...(drafts.get(key)?.values ?? {}) }),
    set(key, name, value) {
      const draft = drafts.get(key);
      if (draft) draft.values[name] = value;
    },
    dirty,
    anyDirty: () => [...drafts.keys()].some(dirty),
    /** Cartes qui portent une saisie non enregistrée. */
    dirtyKeys: () => [...drafts.keys()].filter(dirty),
    discard: (key) => void drafts.delete(key),
    /**
     * Oublie les brouillons des cartes qui n'existent plus (bloc disparu, résultat effacé) : ils ne retiendraient
     * l'écran pour rien. Rend les cartes dont une saisie non enregistrée est ainsi abandonnée, pour le dire.
     */
    prune(isLive) {
      const lost = [];
      for (const key of [...drafts.keys()]) {
        if (isLive(key)) continue;
        if (dirty(key)) lost.push(key);
        drafts.delete(key);
      }
      return lost;
    },
  };
}
