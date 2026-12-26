// Bascule « Aperçu / Modifier » d'un champ de texte en Markdown, sur l'écran de relecture : logique d'état
// seule, sans affichage. La valeur du champ reste celle de la zone de saisie dans les deux états ; la
// bascule ne fait que choisir ce qui est montré.

export const PREVIEW = "preview";
export const EDIT = "edit";

/** Ce que montre un état : l'aperçu ou la saisie, et lequel des deux boutons est enfoncé. */
export function toggleView(mode) {
  const editing = mode === EDIT;
  return { previewShown: !editing, editorShown: editing, pressed: { preview: !editing, edit: editing } };
}

/**
 * État suivant et ce qu'il demande à l'affichage. Événements : « edit » et « preview » (les deux boutons),
 * « error » (une erreur de validation sur le champ : la saisie doit être visible, le focus est placé par
 * l'écran sur le premier champ en erreur), « value » (la valeur a été réécrite par programme : rétablie).
 * `focusEditor` : donner le focus à la zone de saisie ; `refreshPreview` : reconstruire l'aperçu à partir
 * de la valeur COURANTE de la saisie, enregistrée ou non.
 */
export function transition(mode, event) {
  const current = mode === EDIT ? EDIT : PREVIEW;
  const next = event === "edit" || event === "error" ? EDIT : event === "preview" ? PREVIEW : current;
  return {
    mode: next,
    changed: next !== current,
    focusEditor: event === "edit",
    refreshPreview: next === PREVIEW && (event === "preview" || event === "value"),
  };
}

/** États des champs d'un écran, par clé de champ : l'aperçu tant que rien n'est choisi ; rien n'est mémorisé ailleurs. */
export function createToggles() {
  const modes = new Map();
  return {
    get: (key) => modes.get(key) ?? PREVIEW,
    apply(key, event) {
      const result = transition(modes.get(key) ?? PREVIEW, event);
      modes.set(key, result.mode);
      return result;
    },
  };
}
