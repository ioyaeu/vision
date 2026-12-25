export function createCropOverlay() {
  let box = { x: 0, y: 0, width: 1, height: 1 };
  return { element: {}, get box() { return box; }, setBox(b) { box = { ...b }; }, setEnabled() {} };
}
