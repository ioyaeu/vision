// Gabarit de publication : validation à la lecture du profil et rendu d'un bloc en article.
// Module pur : ni base, ni réseau, ni champ propre à un profil. Le corps est du HTML élémentaire
// (paragraphes, ligne horizontale, intertitre, partie repliée, et ce que rend le sous-ensemble Markdown
// d'un profil qui le déclare : voir markdown.ts) ; tout texte venu d'un document ou d'un modèle est
// échappé, crochets compris : un code entre crochets laissé tel quel serait exécuté par le site. Une
// adresse web y perd son « :// » lisible par le site, qui embarquerait sinon le contenu d'une adresse
// seule dans son paragraphe.
import { createHash } from "node:crypto";
import { isObject } from "../shared/guards.ts";
import type { AssemblyRules, BlockTransform, ProfileTransform, PublishCategory, PublishLanguage, PublishPart, PublishTemplate } from "../types.ts";

import { escapeText, paragraphsOf } from "./escape.ts";
import { markdownBlocks } from "./markdown.ts";

export { escapeText, paragraphsOf } from "./escape.ts";

/** « JJ/MM/AAAA » → date ISO à midi, sans fuseau (heure du site) ; null si la date manque ou ne se lit pas ainsi. */
export function parseBlockDate(value: string | null | undefined): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((value ?? "").trim());
  if (!match) return null;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  // Un jour qui n'existe pas (31 février) glisserait au mois suivant : il est refusé.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${match[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T12:00:00`;
}

// Un numéro : des chiffres, puis au plus un court suffixe (« 7а », « 12-bis », « 3/2 », ou un chiffre en
// exposant qui distingue deux textes du même numéro : « 186¹ »), précédés ou non d'une marque (« № », « n° », « No. », « # »).
const NUMBER_MARK = String.raw`(?:№|n[°ºo]\.?|#)`;
const NUMBER_BODY = String.raw`\d+(?:\s?[-/]?\s?[\p{L}\d\u00B9\u00B2\u00B3\u2070\u2074-\u2079]{1,3})?`;
const NUMBER = new RegExp(String.raw`^\s*${NUMBER_MARK}?\s*(${NUMBER_BODY})\s*\.?\s*$`, "iu");

/**
 * Numéro que porte le champ d'un bloc, sans sa marque et tel qu'il est écrit, suffixe compris (« № 7а » →
 * « 7а », distinct de « 7 ») ; null si le champ est vide ou n'a pas la forme d'un numéro : un texte libre
 * (« О 2-мъ слетѣ ») n'est jamais réduit à ses premiers chiffres.
 */
export function numberOf(value: string | null | undefined): string | null {
  const match = NUMBER.exec((value ?? "").normalize("NFC"));
  return match ? match[1]!.replace(/\s+/g, "") : null;
}

const numberKey = (number: string): string => number.replace(/\s+/g, "").toLowerCase();
/** Deux numéros désignent-ils le même ordre ? Casse et espaces ignorés, suffixe compris. */
export const sameNumber = (a: string, b: string): boolean => numberKey(a) === numberKey(b);

// --- Validation du gabarit, à la lecture du profil ---

const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
const FIELD_PLACEHOLDER = /^([A-Za-z_][A-Za-z0-9_]*)(?:\|([a-z]+))?$/;
// « transform:fr » : le texte d'une transformation ; « transform:fr.title » : l'une de ses sorties nommées.
const TRANSFORM_REFERENCE = String.raw`([a-z0-9][a-z0-9-]{0,63})(?:\.([a-z][a-z0-9_]{0,31}))?`;
const TRANSFORM_PLACEHOLDER = new RegExp(`^transform:(${TRANSFORM_REFERENCE})$`);
const REFERENCE = new RegExp(`^${TRANSFORM_REFERENCE}$`);

/** Transformation et sortie que désigne une référence du gabarit (« fr », « fr.title ») ; null si elle n'en a pas la forme. */
export function parseReference(reference: string): { id: string; output?: string } | null {
  const match = REFERENCE.exec(reference);
  return match ? { id: match[1]!, ...(match[2] !== undefined && { output: match[2] }) } : null;
}

/** Parties d'un corps, celles d'une partie repliée comprises, dans l'ordre. */
const flatParts = (body: PublishPart[]): PublishPart[] => body.flatMap((part) => (part.type === "details" ? [part, ...flatParts(part.body)] : [part]));

/** Références aux transformations d'une langue du gabarit : ses textes traduits et celles que citent ses titres et intertitres. */
export function transformReferences(declared: PublishLanguage): string[] {
  const cited = (templates: string[]) => templates.flatMap((text) => [...text.matchAll(PLACEHOLDER)].flatMap(([, inside]) => TRANSFORM_PLACEHOLDER.exec(inside!)?.[1] ?? []));
  return [...new Set([
    ...flatParts(declared.body).flatMap((part) => (part.type === "text" && "transform" in part ? [part.transform]
      : (part.type === "heading" || part.type === "line") && "templates" in part ? cited(part.templates) : [])),
    ...cited(declared.title),
  ])];
}
const MAX_TEMPLATE = 200;
/** Longueur d'un titre ou d'un intertitre, au-delà de laquelle l'article n'est pas rendu (une transformation peut rendre n'importe quoi). */
export const MAX_TITLE = 300;

export interface PublishContext {
  assembly: AssemblyRules | undefined;
  transforms: Pick<ProfileTransform, "id" | "source" | "outputs">[];
}

type Declared = PublishContext["transforms"];
/** Erreur d'une référence à une transformation ; null : elle désigne bien un texte que le profil produit. */
function referenceError(reference: unknown, transforms: Declared): string | null {
  const parsed = typeof reference === "string" ? parseReference(reference) : null;
  const transform = parsed && transforms.find((candidate) => candidate.id === parsed.id);
  if (!parsed || !transform) return `transformation inconnue « ${String(parsed?.id ?? reference)} »`;
  if (transform.outputs === undefined) return parsed.output === undefined ? null : `« ${parsed.id} » ne déclare pas de sorties nommées (« ${parsed.id}.${parsed.output} »)`;
  if (parsed.output === undefined) return `« ${parsed.id} » a plusieurs sorties : il faut nommer une sortie (${Object.keys(transform.outputs).map((name) => `« ${parsed.id}.${name} »`).join(", ")})`;
  return Object.hasOwn(transform.outputs, parsed.output) ? null : `sortie inconnue « ${parsed.output} » de la transformation « ${parsed.id} »`;
}

/** Champs gardés avec un bloc : ses champs clés et ses champs supplémentaires. */
export const blockFields = (rules: AssemblyRules): string[] => [...rules.keyFields, ...(rules.extraKeyFields ?? [])];

function templateErrors(templates: unknown, where: string, fields: string[], transforms: Declared): string[] {
  if (!Array.isArray(templates) || templates.length === 0) return [`${where} : une liste d'au moins un modèle est attendue`];
  return templates.flatMap((template, index) => {
    if (typeof template !== "string" || template.trim() === "" || template.length > MAX_TEMPLATE) return [`${where}/${index} : un texte non vide de ${MAX_TEMPLATE} caractères au plus est attendu`];
    const errors: string[] = [];
    for (const [, inside] of template.matchAll(PLACEHOLDER)) {
      const transform = TRANSFORM_PLACEHOLDER.exec(inside!);
      const field = FIELD_PLACEHOLDER.exec(inside!);
      if (transform) {
        const problem = referenceError(transform[1], transforms);
        if (problem) errors.push(`${where}/${index} : ${problem}`);
      } else if (!field) errors.push(`${where}/${index} : « {${inside}} » n'est ni un champ ni une transformation`);
      else if (!fields.includes(field[1]!)) errors.push(`${where}/${index} : « ${field[1]} » n'est pas un champ gardé avec le bloc (keyFields, extraKeyFields)`);
      else if (field[2] !== undefined && field[2] !== "number") errors.push(`${where}/${index} : filtre inconnu « ${field[2]} » (seul « number » existe : le numéro sans sa marque)`);
    }
    if (template.replace(PLACEHOLDER, "").includes("{") || template.replace(PLACEHOLDER, "").includes("}")) errors.push(`${where}/${index} : accolade non fermée`);
    return errors;
  });
}

function partErrors(part: unknown, where: string, rules: AssemblyRules, fields: string[], transforms: Declared, nested = false): string[] {
  if (!isObject(part)) return [`${where} : un objet est attendu`];
  const keys = Object.keys(part).filter((key) => key !== "type").sort().join(",");
  if (part.type === "separator") return keys === "" ? [] : [`${where} : un séparateur ne porte aucun autre champ`];
  if (part.type === "text") {
    const texts = [rules.textField, ...(rules.extraTextFields ?? [])];
    if (keys === "field") return typeof part.field === "string" && texts.includes(part.field) ? [] : [`${where} : « ${String(part.field)} » n'est pas un texte du bloc (textField, extraTextFields)`];
    if (keys === "transform") {
      const problem = referenceError(part.transform, transforms);
      return problem ? [`${where} : ${problem}`] : [];
    }
    return [`${where} : un texte nomme « field » ou « transform », l'un ou l'autre`];
  }
  if (part.type === "heading") {
    if (keys === "sameAsTitle") return part.sameAsTitle === true ? [] : [`${where} : « sameAsTitle » vaut true`];
    if (keys === "templates") return templateErrors(part.templates, `${where}/templates`, fields, transforms);
    if (keys === "optional,templates") {
      return part.optional === true ? templateErrors(part.templates, `${where}/templates`, fields, transforms) : [`${where} : « optional » vaut true ou n'est pas déclaré`];
    }
    return [`${where} : un intertitre porte « templates » (et, au besoin, « optional ») ou « sameAsTitle », l'un ou l'autre`];
  }
  if (part.type === "line") {
    if (keys !== "templates" && keys !== "align,templates") return [`${where} : une ligne porte « templates » et, au besoin, « align », rien d'autre`];
    if (part.align !== undefined && part.align !== "right") return [`${where} : « align » vaut « right » ou n'est pas déclaré`];
    return templateErrors(part.templates, `${where}/templates`, fields, transforms);
  }
  if (part.type === "details") {
    if (nested) return [`${where} : pas de repli dans un repli`];
    const summary = part.summary;
    if (keys !== "body,summary" || typeof summary !== "string" || summary.trim() === "" || summary.length > MAX_TEMPLATE || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(summary)) {
      return [`${where} : une partie repliée porte un résumé (« summary » : une ligne de ${MAX_TEMPLATE} caractères au plus) et un corps (« body »), rien d'autre`];
    }
    if (!Array.isArray(part.body) || !part.body.some((inner) => isObject(inner) && inner.type === "text")) return [`${where}/body : au moins un texte est attendu`];
    return part.body.flatMap((inner, index) => partErrors(inner, `${where}/body/${index}`, rules, fields, transforms, true));
  }
  return [`${where} : type inconnu (attendu : text, separator, heading, line, details)`];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG = 200;

function categoryErrors(categories: unknown, where: string): string[] {
  if (!Array.isArray(categories)) return [`${where} : une liste est attendue`];
  const names: string[] = [];
  return categories.flatMap((category, index) => {
    const valid = (value: unknown) => typeof value === "string" && value.trim() !== "" && value.length <= MAX_TEMPLATE && !/\p{Cc}/u.test(value);
    if (!isObject(category) || !valid(category.name) || Object.keys(category).some((key) => !["name", "parent", "slug"].includes(key))) {
      return [`${where}/${index} : une rubrique porte un nom (« name ») et, au besoin, celui de sa rubrique mère (« parent ») et son identifiant dans les adresses (« slug »)`];
    }
    if (category.slug !== undefined && !(typeof category.slug === "string" && category.slug.length <= MAX_SLUG && SLUG.test(category.slug))) {
      return [`${where}/${index}/slug : lettres latines minuscules, chiffres et tirets attendus (« ordres-du-jour »)`];
    }
    const errors = category.parent !== undefined && !names.includes(category.parent as string)
      ? [`${where}/${index} : la rubrique mère « ${String(category.parent)} » doit être nommée avant elle dans la liste`] : [];
    names.push(category.name as string);
    return errors;
  });
}

/** Erreurs d'un gabarit de publication, chemin en tête ; liste vide : le gabarit est valide. */
export function publishErrors(publish: unknown, { assembly, transforms }: PublishContext): string[] {
  const where = "/publish";
  if (!isObject(publish)) return [`${where} : un objet est attendu`];
  if (!assembly) return [`${where} : un gabarit publie des blocs et demande « assembly »`];
  const unknown = Object.keys(publish).find((key) => !["source", "dateField", "numberField", "languages"].includes(key));
  if (unknown !== undefined) return [`${where} : champ inconnu « ${unknown} »`];
  const fields = blockFields(assembly);
  const errors: string[] = [];
  if (!isObject(publish.languages) || Object.keys(publish.languages).length === 0) return [`${where}/languages : au moins une langue est attendue`];
  const languages = Object.keys(publish.languages);
  const badLanguage = languages.find((language) => !LANGUAGE.test(language));
  if (badLanguage !== undefined) errors.push(`${where}/languages : « ${badLanguage} » n'est pas un code de langue (« ru », « fr », « en »)`);
  if (typeof publish.source !== "string" || !languages.includes(publish.source)) errors.push(`${where}/source : la langue source doit être l'une des langues du gabarit`);
  if (typeof publish.dateField !== "string" || !fields.includes(publish.dateField)) errors.push(`${where}/dateField : le champ de date doit être gardé avec le bloc (keyFields, extraKeyFields)`);
  if (publish.numberField !== undefined && (typeof publish.numberField !== "string" || !fields.includes(publish.numberField))) errors.push(`${where}/numberField : le champ du numéro doit être gardé avec le bloc (keyFields, extraKeyFields)`);
  for (const [language, declared] of Object.entries(publish.languages)) {
    const at = `${where}/languages/${language}`;
    if (!isObject(declared) || Object.keys(declared).some((key) => !["title", "body", "categories"].includes(key))) {
      errors.push(`${at} : « title », « body » et « categories » sont attendus, rien d'autre`);
      continue;
    }
    errors.push(...templateErrors(declared.title, `${at}/title`, fields, transforms));
    if (!Array.isArray(declared.body) || !declared.body.some((part) => isObject(part) && part.type === "text")) errors.push(`${at}/body : au moins un texte est attendu`);
    else errors.push(...declared.body.flatMap((part, index) => partErrors(part, `${at}/body/${index}`, assembly, fields, transforms)));
    errors.push(...categoryErrors(declared.categories, `${at}/categories`));
  }
  return errors;
}

// --- Titre d'un article déjà sur le site ---

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const titleForms = new WeakMap<PublishTemplate, RegExp[]>();

/**
 * Formes d'un titre d'ordre, tirées des modèles du gabarit dont le seul champ est le numéro (« Приказъ
 * {number}. », « Приказ {number} », « Prikaz n° {number|number} »…) : le texte du modèle, le numéro à sa
 * place, espaces et point final indifférents.
 */
function formsOf(template: PublishTemplate): RegExp[] {
  const known = titleForms.get(template);
  if (known) return known;
  const field = template.numberField;
  const models = field === undefined ? [] : Object.values(template.languages).flatMap((language) =>
    [...language.title, ...flatParts(language.body).flatMap((part) => (part.type === "heading" && "templates" in part ? part.templates : []))]);
  const forms = [...new Set(models)].flatMap((model) => {
    const placeholders = [...model.matchAll(PLACEHOLDER)];
    if (placeholders.length !== 1 || FIELD_PLACEHOLDER.exec(placeholders[0]![1]!)?.[1] !== field) return [];
    const literal = (text: string) => text.normalize("NFC").trim().split(/\s+/).filter(Boolean).map(escapeRegExp).join(String.raw`\s*`);
    const before = literal(model.slice(0, placeholders[0]!.index));
    const after = literal(model.slice(placeholders[0]!.index + placeholders[0]![0].length).replace(/\.\s*$/, ""));
    return [new RegExp(String.raw`^\s*${before}\s*${NUMBER_MARK}?\s*(${NUMBER_BODY})\s*${after}\s*\.?\s*$`, "iu")];
  });
  titleForms.set(template, forms);
  return forms;
}

/**
 * Numéro d'un titre relevé sur le site, s'il a la FORME d'un titre d'ordre du gabarit ; null sinon : un
 * chiffre dans un titre libre, ou un numéro noyé dans une phrase, ne rapproche rien. Rendu sans casse ni
 * espace, pour être comparé (voir sameNumber).
 */
export function orderTitleNumber(template: PublishTemplate, title: string): string | null {
  const text = title.normalize("NFC");
  for (const form of formsOf(template)) {
    const match = form.exec(text);
    if (match) return numberKey(match[1]!);
  }
  return null;
}

// --- Rendu ---

/** Ce que le rendu lit d'un bloc assemblé. */
export interface ArticleSource {
  key: Record<string, string | null>;
  text: string;
  extraTexts?: Record<string, { text: string; complete: boolean; missing?: unknown[] }>;
  transforms: BlockTransform[];
}

export type RenderBlockerCode =
  | "unknown_language" | "missing_text" | "incomplete_text"
  | "translation_absent" | "translation_pending" | "translation_error" | "translation_stale"
  | "no_title" | "no_heading" | "title_too_long" | "no_date" | "bad_date";
/** Ce qui empêche de rendre l'article d'une langue ; `detail` : champ, transformation ou langue en cause. */
export interface RenderBlocker { code: RenderBlockerCode; detail: string }

/** Parties de l'article telles qu'un écran peut les montrer, en texte seul. */
export type ArticlePart =
  | { type: "text"; paragraphs: string[] } | { type: "separator" } | { type: "heading"; text: string }
  | { type: "line"; text: string; align?: "right" };

/**
 * Classe d'un paragraphe aligné à droite : celle que l'éditeur du site pose lui-même, et que son thème
 * sait donc rendre. Une classe fixe écrite ici, jamais un attribut de style ni une valeur venue d'un texte.
 */
const ALIGN_RIGHT_CLASS = "has-text-align-right";

export interface Article {
  /** Titre en texte seul (affichage) et tel qu'il est envoyé (échappé). */
  title: string;
  titleHtml: string;
  html: string;
  /** Date de publication, ISO sans fuseau, à midi. */
  date: string;
  categories: PublishCategory[];
  parts: ArticlePart[];
  /** Empreinte de ce qui est envoyé : titre, contenu, date et rubriques. */
  sha256: string;
}

export type RenderResult = { ok: true; article: Article } | { ok: false; blockers: RenderBlocker[] };

type Resolved = { text: string } | { blocker: RenderBlocker } | null;

/** Un titre tient sur une ligne : sauts de ligne, séparateurs et caractères de contrôle deviennent une espace. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

/**
 * Texte d'une transformation (« fr ») ou de l'une de ses sorties (« fr.title »), s'il est à jour ; sinon ce
 * qui manque. `detail` nomme la transformation : c'est elle qu'on lance, quelle que soit la sortie.
 */
function transformText(source: ArticleSource, reference: string): { text: string } | { blocker: RenderBlocker } | { empty: true } {
  const { id, output } = parseReference(reference) ?? { id: reference };
  const transform = source.transforms.find((candidate) => candidate.id === id);
  const state = transform?.state ?? "absent";
  if (state === "pending" || state === "running") return { blocker: { code: "translation_pending", detail: id } };
  if (state === "error") return { blocker: { code: "translation_error", detail: id } };
  if (state === "stale" || transform?.result?.stale) return { blocker: { code: "translation_stale", detail: id } };
  const result = state === "done" ? transform?.result : undefined;
  const text = (output === undefined ? result?.text : result?.outputs?.[output])?.trim() ?? "";
  // Traduction à jour qui n'a pas cette sortie : elle n'était pas demandée, sa source est vide (pas de titre propre).
  if (text === "" && result && output !== undefined) return { empty: true };
  return text === "" ? { blocker: { code: "translation_absent", detail: id } } : { text };
}

/**
 * Premier modèle dont tous les champs ont une valeur. Un modèle dont seul manque le résultat d'une
 * transformation est celui qui s'applique : c'est elle qui est signalée. null : aucun modèle ne convient.
 */
function resolveTemplates(templates: string[], source: ArticleSource, chosen?: { model: string }): Resolved {
  for (const template of templates) {
    let missing = false;
    let blocker: RenderBlocker | undefined;
    const text = template.replace(PLACEHOLDER, (_whole, inside: string) => {
      const transform = TRANSFORM_PLACEHOLDER.exec(inside);
      if (transform) {
        const found = transformText(source, transform[1]!);
        if ("empty" in found) {
          missing = true;
          return "";
        }
        if ("blocker" in found) {
          blocker ??= found.blocker;
          return "";
        }
        return oneLine(found.text);
      }
      const [, field, filter] = FIELD_PLACEHOLDER.exec(inside) ?? [];
      const raw = oneLine(field === undefined ? "" : source.key[field] ?? "");
      // « number » : le numéro sans sa marque, tel qu'il est écrit ; un champ qui n'a pas la forme d'un numéro ne donne rien.
      const value = filter === "number" ? numberOf(raw) ?? "" : raw;
      if (value === "") missing = true;
      return value;
    });
    if (missing) continue;
    if (chosen) chosen.model = template;
    if (blocker) return { blocker };
    if (oneLine(text) !== "") return { text: oneLine(text) };
  }
  return null;
}

/**
 * Titre qu'aurait l'article d'un bloc dans une langue, et d'où il vient : « composed » (composé des champs
 * du bloc, son numéro) ou « translated » (il cite une transformation). `text` absent : la traduction dont
 * il dépend n'est pas à jour (`pending` : ce qui manque). null : aucun modèle de titre ne s'applique.
 */
export function titleOf(template: PublishTemplate, language: string, source: ArticleSource): { origin: "composed" | "translated"; text?: string; pending?: RenderBlockerCode } | null {
  const declared = Object.hasOwn(template.languages, language) ? template.languages[language] : undefined;
  if (!declared) return null;
  const chosen = { model: "" };
  const found = resolveTemplates(declared.title, source, chosen);
  if (found === null) return null;
  const origin = [...chosen.model.matchAll(PLACEHOLDER)].some(([, inside]) => TRANSFORM_PLACEHOLDER.test(inside!)) ? "translated" : "composed";
  return "blocker" in found ? { origin, pending: found.blocker.code } : { origin, text: found.text };
}

function partText(part: Extract<PublishPart, { type: "text" }>, rules: AssemblyRules, source: ArticleSource): { text: string } | { blocker: RenderBlocker } {
  if ("transform" in part) {
    const found = transformText(source, part.transform);
    return "empty" in found ? { blocker: { code: "missing_text", detail: part.transform } } : found;
  }
  if (part.field === rules.textField) return source.text.trim() === "" ? { blocker: { code: "missing_text", detail: part.field } } : { text: source.text };
  const extra = source.extraTexts?.[part.field];
  if (!extra || extra.text.trim() === "") return { blocker: { code: "missing_text", detail: part.field } };
  // Une partie du bloc n'a pas ce texte (page lue avant qu'il existe) : un article troué ne part pas.
  if (!extra.complete) return { blocker: { code: "incomplete_text", detail: part.field } };
  return { text: extra.text };
}

/** Article d'un bloc dans une langue du gabarit, ou tout ce qui empêche de le rendre. Rien n'est inventé. */
export function renderArticle(template: PublishTemplate, rules: AssemblyRules, language: string, source: ArticleSource): RenderResult {
  const declared: PublishLanguage | undefined = Object.hasOwn(template.languages, language) ? template.languages[language] : undefined;
  if (!declared) return { ok: false, blockers: [{ code: "unknown_language", detail: language }] };
  const blockers: RenderBlocker[] = [];
  const tooLong = (found: Resolved): boolean => found !== null && "text" in found && found.text.length > MAX_TITLE;
  const title = resolveTemplates(declared.title, source);
  if (title === null) blockers.push({ code: "no_title", detail: language });
  else if ("blocker" in title) blockers.push(title.blocker);
  else if (tooLong(title)) blockers.push({ code: "title_too_long", detail: language });

  const parts: ArticlePart[] = [];
  const html: string[] = [];
  const renderParts = (body: PublishPart[], folded = false): void => {
    // Texte de l'intertitre qui précède immédiatement : un intertitre facultatif ne le répète pas.
    let previousHeading: string | null = null;
    for (const part of body) {
      const lastHeading: string | null = previousHeading;
      previousHeading = null;
      if (part.type === "separator") {
        parts.push({ type: "separator" });
        html.push("<hr />");
      } else if (part.type === "details") {
        // Balises écrites ici, sans attribut ; le résumé est un texte fixe du profil, échappé comme tout texte.
        // Aperçu en texte seul : la partie repliée est montrée à plat, sous son résumé.
        parts.push({ type: "separator" }, { type: "heading", text: part.summary });
        html.push("<details>", `<summary>${escapeText(oneLine(part.summary))}</summary>`);
        renderParts(part.body, true);
        html.push("</details>");
      } else if (part.type === "line") {
        // Une signature : omise quand rien ne la remplit, attendue quand sa traduction manque. Jamais du Markdown.
        const line = resolveTemplates(part.templates, source);
        if (line === null) continue;
        if ("blocker" in line) blockers.push(line.blocker);
        else if (tooLong(line)) blockers.push({ code: "title_too_long", detail: language });
        else {
          parts.push({ type: "line", text: line.text, ...(part.align && { align: part.align }) });
          html.push(`<p${part.align === "right" ? ` class="${ALIGN_RIGHT_CLASS}"` : ""}>${escapeText(line.text)}</p>`);
        }
      } else if (part.type === "heading") {
        const heading = "sameAsTitle" in part ? title : resolveTemplates(part.templates, source);
        const optional = "optional" in part && part.optional === true;
        // Intertitre identique au titre : ce qui manque au titre est déjà signalé.
        if (heading === null) {
          // Dans une partie repliée, un intertitre qu'aucun modèle ne peut remplir est omis : le texte suit le résumé.
          if (!("sameAsTitle" in part) && !folded && !optional) blockers.push({ code: "no_heading", detail: language });
        } else if (optional && "text" in heading && (heading.text === lastHeading || (!folded && title !== null && "text" in title && heading.text === title.text))) {
          // Facultatif : ce que le titre de l'article ou l'intertitre d'avant dit déjà n'est pas répété.
          previousHeading = lastHeading;
        } else if ("blocker" in heading) {
          if (!("sameAsTitle" in part)) blockers.push(heading.blocker);
        } else if (tooLong(heading) && !optional) {
          // La limite est celle d'un titre d'article : un intertitre facultatif (le titre propre d'un ordre) n'en est pas un.
          blockers.push({ code: "title_too_long", detail: language });
        } else {
          parts.push({ type: "heading", text: heading.text });
          html.push(`<h2>${escapeText(heading.text)}</h2>`);
          previousHeading = heading.text;
        }
      } else {
        const found = partText(part, rules, source);
        if ("blocker" in found) blockers.push(found.blocker);
        else {
          const paragraphs = paragraphsOf(found.text);
          parts.push({ type: "text", paragraphs });
          // Balisage déclaré par le profil : le convertisseur échappe tout le texte et pose seul ses balises.
          html.push(...(rules.markup === "markdown" ? markdownBlocks(found.text) : paragraphs.map((paragraph) => `<p>${escapeText(paragraph)}</p>`)));
        }
      }
    }
  };
  renderParts(declared.body);

  const raw = source.key[template.dateField] ?? null;
  const date = parseBlockDate(raw);
  if (date === null) blockers.push({ code: raw === null || raw.trim() === "" ? "no_date" : "bad_date", detail: template.dateField });

  const unique = blockers.filter((blocker, index) => blockers.findIndex((other) => other.code === blocker.code && other.detail === blocker.detail) === index);
  if (unique.length > 0 || title === null || "blocker" in title || date === null) return { ok: false, blockers: unique };
  const content = html.join("\n");
  const titleHtml = escapeText(title.text);
  // Le slug désigne la même rubrique : le déclarer ne fait pas passer les articles envoyés pour modifiés.
  const named = declared.categories.map(({ slug: _slug, ...category }) => category);
  const sha256 = createHash("sha256").update(JSON.stringify([titleHtml, content, date, named])).digest("hex");
  return { ok: true, article: { title: title.text, titleHtml, html: content, date, categories: declared.categories, parts, sha256 } };
}
