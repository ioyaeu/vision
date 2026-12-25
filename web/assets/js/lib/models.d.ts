export interface Passes { reader: string; interpreter: string; withImage: boolean }
export interface ModelLike { id: string; local: boolean; vision: boolean; thinking?: boolean; sizeBytes?: number; family?: string }
export interface ProviderLike { id: string; local: boolean; defaultModel: string; default?: boolean; doublePassOf?: string }
export interface ProviderChoice {
  id: string; local: boolean; defaultModel: string; default: boolean;
  doublePass: { id: string; defaultModel: string } | null;
}
export interface Target { provider: string; model?: string; reader?: string; withImage?: boolean }
export interface Selection {
  provider: string; mode: "direct" | "double";
  model?: string; reader?: string; interpreter?: string; withImage?: boolean;
}
export interface KeyLike { source: "env" | "stored" | null; lastFour?: string; updatedAt?: string; unreadable?: boolean; envAlso?: boolean }
export function splitModel(model: string | undefined | null): Passes | null;
export function joinModel(passes: Passes): string;
export function providerChoices(providers: readonly ProviderLike[]): ProviderChoice[];
export function pickModel(
  models: readonly ModelLike[] | null | undefined, wanted: string | undefined | null, options?: { vision?: boolean; avoid?: string | readonly string[] },
): { id: string; substituted: boolean; missing?: string };
export function interpreterChoices(interpreters: readonly ModelLike[] | null | undefined, withImage: boolean): ModelLike[];
export function toTarget(selection: Selection, providers: readonly ProviderLike[]): Target;
export function toSelection(target: Target, providers: readonly ProviderLike[]): Required<Selection> | null;
export function crossesToRemote(wasLocal: boolean | null, isLocal: boolean): boolean;
export function medianFor(medians: Record<string, number> | null | undefined, id: string): number | null;
export function keyState(key: KeyLike | null | undefined): "none" | "env" | "stored" | "unreadable";
export function keyVariable(providerId: string): string;
export function remoteProviderOf(target: { provider?: string; [key: string]: unknown } | null | undefined, providers: readonly { id: string; local?: boolean }[]): string | null;
export function commonTarget<T extends { provider: string; model?: string; reader?: string; withImage?: boolean }>(targets: readonly (T | null)[]): T | null;
export function needsConsent(remoteProvider: string | null | undefined, consents: ReadonlySet<string>): boolean;
