// Types de la bascule « Aperçu / Modifier », pour les tests.
export type ToggleMode = "preview" | "edit";
export type ToggleEvent = "preview" | "edit" | "error" | "value";
export interface ToggleTransition { mode: ToggleMode; changed: boolean; focusEditor: boolean; refreshPreview: boolean }
export const PREVIEW: "preview";
export const EDIT: "edit";
export function toggleView(mode: ToggleMode): { previewShown: boolean; editorShown: boolean; pressed: { preview: boolean; edit: boolean } };
export function transition(mode: ToggleMode, event: ToggleEvent): ToggleTransition;
export function createToggles(): { get(key: string): ToggleMode; apply(key: string, event: ToggleEvent): ToggleTransition };
