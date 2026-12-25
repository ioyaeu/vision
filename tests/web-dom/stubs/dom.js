export const h = (tag, props = {}, ...children) => ({
  tag, props, children, disabled: false, textContent: "", attrs: {}, classList: { add() {} },
  setAttribute(n, v) { this.attrs[n] = v; }, removeAttribute(n) { delete this.attrs[n]; },
});
