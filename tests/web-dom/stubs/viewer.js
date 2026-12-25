export const created = [];
export function createViewer(options) {
  let rotation = options.rotation ?? 0;
  const viewer = {
    element: { classList: { add() {} } }, stage: { before() {} }, extras: { buttons: [], append(...b) { this.buttons.push(...b); } },
    rotatable: true, setRotatable(v) { this.rotatable = v; }, setRotation(v) { rotation = v; }, setSource() {}, focus() {}, destroy() {},
    click(delta) { if (!this.rotatable) return false; rotation = (rotation + delta + 360) % 360; options.onRotate(rotation, delta); return true; },
  };
  created.push(viewer);
  return viewer;
}
