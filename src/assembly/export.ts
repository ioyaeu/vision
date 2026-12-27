// Export des blocs d'un document, en texte et en JSON. Un texte transformé est toujours présenté
// comme une reconstruction, et dit s'il est périmé ou tiré d'un bloc incertain.
import type { DocumentBlock, DocumentBlocks } from "../types.ts";
import type { Uncertainty, UncertaintyReason } from "./index.ts";

const REASONS: Record<UncertaintyReason, string> = {
  missing_page: "page manquante, en erreur ou pas encore lue",
  continuation_after_end: "la page se dit « suite » alors que le texte précédent s'achevait sur une fin nette",
  no_continuation_after_break: "la page ne se dit pas « suite » alors que le texte précédent s'arrêtait au milieu d'une phrase",
  continuation_without_start: "la page se dit « suite » mais aucun texte ne la précède",
  continuation_with_heading: "le segment se dit « suite » et porte pourtant un en-tête",
  continuation_mismatch: "les deux pages se contredisent : l'une dit que le texte continue, l'autre que non",
  unfinished: "le dernier segment dit que le texte continue, et aucune page ne le suit",
  heading_before_end: "un en-tête ouvre le bloc suivant alors que celui-ci n'a ni date, ni lieu, ni signature de fin",
  attached_without_continuation: "un passage sans en-tête a été rattaché à ce bloc sans qu'une suite ait été annoncée : il ne lui appartient peut-être pas",
  title_before_end: "un texte titré ouvre un autre bloc alors que l'ordre qui précède n'a ni date, ni lieu, ni signature de fin : c'est peut-être un intertitre de cet ordre",
  conflicting_key: "deux parties du bloc donnent des valeurs différentes pour un même champ ; la première est gardée",
};
const RULE = "=".repeat(60);

const describe = (uncertainty: Uncertainty) =>
  `${REASONS[uncertainty.reason]} (${uncertainty.previous ? `${uncertainty.previous.name}, puis ${uncertainty.name}` : uncertainty.name})`;
/** Pages du bloc, sans doublon, dans l'ordre. */
const pagesOf = (block: DocumentBlock) =>
  [...new Map(block.parts.map((part) => [part.jobId, { pageIndex: part.pageIndex, name: part.name, jobId: part.jobId }])).values()];
/** `retired` : reprendre aussi les résultats de transformations que le profil ne déclare plus (non, par défaut). */
export interface ExportOptions { retired?: boolean }
/** Transformations qui ont un résultat, à jour ou périmé ; celles d'une ancienne version du profil seulement sur demande. */
const resultsOf = (view: DocumentBlocks, block: DocumentBlock, options: ExportOptions) => block.transforms.flatMap((transform) => {
  const declared = view.transforms.find((candidate) => candidate.id === transform.id);
  return transform.result && declared && (!declared.retired || options.retired) ? [{ declared, result: transform.result }] : [];
});

export function exportText(view: DocumentBlocks, options: ExportOptions = {}): string {
  const uncertain = view.blocks.filter((block) => block.uncertain.length > 0).length;
  const lines = [
    `${view.name} — blocs assemblés`,
    ...(view.reference === undefined ? [] : [`Référence : ${view.reference}`]),
    `Profil : ${view.profileId} · pages lues : ${view.progress.done} sur ${view.progress.total}`,
    `${view.blocks.length} blocs, dont ${uncertain} incertain${uncertain > 1 ? "s" : ""}`,
    "Le texte lu vient des pages (relecture d'abord). Un texte marqué RECONSTRUCTION a été produit par un modèle à partir du texte lu.",
    "",
  ];
  for (const block of view.blocks) {
    lines.push(RULE, `Bloc ${block.id}${block.title === "" ? "" : ` — ${block.title}`}`);
    lines.push(`Pages : ${pagesOf(block).map((page) => page.name).join(", ")}`);
    for (const uncertainty of block.uncertain) lines.push(`INCERTAIN : ${describe(uncertainty)}`);
    lines.push("", "[Texte lu]", block.text, "");
    for (const { field, label } of view.extraTextFields ?? []) {
      const extra = block.extraTexts?.[field];
      if (!extra) continue;
      lines.push(`[${label.fr ?? field} — TEXTE RECONSTRUIT par le modèle à la lecture de la page : ce n'est pas le texte lu, l'image reste la référence]`);
      if (!extra.complete) lines.push(`[INCOMPLET : ce texte manque pour ${extra.missing.map((page) => page.name).join(", ")} ; « […] » marque le trou]`);
      lines.push(extra.text, "");
    }
    for (const { declared, result } of resultsOf(view, block, options)) {
      const origin = [result.provider, result.model, result.createdAt.slice(0, 10)].join(", ");
      lines.push(`[${declared.label.fr} — RECONSTRUCTION par un modèle (${origin}) : ce n'est pas le texte lu, l'image reste la référence]`);
      if (declared.retired) lines.push("[Transformation d'une ancienne version du profil : elle n'est plus déclarée]");
      // Correction manuelle : c'est elle qui suit, à la place de ce que le modèle avait rendu.
      if (result.manual) lines.push(`[Corrigé à la main le ${result.manual.at.slice(0, 10)}]`);
      if (result.stale) lines.push("[PÉRIMÉ : le texte lu a changé depuis cette transformation]");
      if (result.uncertain) lines.push("[Résultat tiré d'un bloc incertain]");
      // Sorties nommées autres que le texte (un titre traduit) : chacune sous son nom, avant le texte.
      for (const [name, value] of Object.entries(result.outputs ?? {})) if (value !== result.text) lines.push(`${name} : ${value}`);
      lines.push(result.text, "");
    }
  }
  return `${lines.join("\n")}\n`;
}

export function exportJson(view: DocumentBlocks, options: ExportOptions = {}): unknown {
  return {
    document: {
      id: view.documentId, name: view.name, ...(view.reference !== undefined && { reference: view.reference }),
      profileId: view.profileId, pages: view.progress,
    },
    blocks: view.blocks.map((block) => ({
      id: block.id, title: block.title, key: block.key,
      uncertain: block.uncertain.map((uncertainty) => ({ ...uncertainty, message: REASONS[uncertainty.reason] })),
      pages: pagesOf(block),
      text: block.text,
      ...(view.extraTextFields && {
        extraTexts: view.extraTextFields.flatMap(({ field, label }) => {
          const extra = block.extraTexts?.[field];
          // Toujours « reconstruit » : un texte supplémentaire n'est jamais le texte lu.
          return extra ? [{ field, label, text: extra.text, reconstructed: true, complete: extra.complete, missingPages: extra.missing }] : [];
        }),
      }),
      transforms: resultsOf(view, block, options).map(({ declared, result }) => ({
        id: declared.id, label: declared.label, text: result.text, ...(result.outputs && { outputs: result.outputs }), ...(declared.retired && { retired: true }),
        // Toujours vrai : un résultat de transformation n'est jamais le texte lu.
        reconstructed: true, stale: result.stale, uncertain: result.uncertain,
        provider: result.provider, model: result.model, createdAt: result.createdAt,
        // Présent : texte et sorties sont une correction saisie à la main, à la place du résultat du modèle.
        ...(result.manual && { manual: result.manual }),
      })),
    })),
  };
}
