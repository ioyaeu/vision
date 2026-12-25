// Doublure du sélecteur : la cible est celle qu'on lui applique, sinon `picked.value`.
export const picked = { value: { provider: "ollama" }, remote: null };
export function createModelPicker() {
  return {
    element: document.createElement("div"), ready: Promise.resolve(),
    value: () => picked.value, remoteProvider: () => picked.remote,
    applyTarget(target) { picked.value = target; }, state: () => picked.value, restoreState(value) { picked.value = value; }, setDisabled() {}, destroy() {},
  };
}
