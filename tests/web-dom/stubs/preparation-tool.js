export function createPreparationTool() { const el = () => ({ append() {} }); return { element: document.createElement("div"), viewer: { extras: el() }, notice: el(), destroy() {} }; }
