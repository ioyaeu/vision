// Écran « Glossaire » d'un profil : logique sans document (adresse, recherche, gestes, formulaire).

/** Adresse de l'écran du glossaire d'un profil. */
export function glossaryHash(profileId) {
  return `#/reglages/glossaire/${encodeURIComponent(String(profileId))}`;
}

/** Profils dont une transformation au moins emploie le glossaire : les seuls pour qui il sert. */
export function glossaryProfiles(profiles) {
  return (profiles ?? []).filter((profile) => (profile.transforms ?? []).some((transform) => transform.glossary === true && typeof transform.language === "string"));
}

const fold = (text) => String(text ?? "").normalize("NFC").toLowerCase();

/** Entrées dont le terme, une variante, un équivalent ou la note contient la recherche, casse ignorée. */
export function filterEntries(entries, query) {
  const wanted = fold(query).trim();
  if (wanted === "") return [...entries];
  return entries.filter((entry) =>
    [entry.source, ...(entry.variants ?? []), ...Object.values(entry.targets ?? {}), entry.note].some((text) => fold(text).includes(wanted)));
}

/**
 * Gestes offerts sur une entrée : la modifier, la désactiver ou la réactiver ; si une valeur locale la
 * remplace, revenir à la valeur du profil ; si elle n'existe qu'ici, la supprimer.
 */
export function rowActions(row) {
  const actions = ["edit", row.origin === "disabled" ? "enable" : "disable"];
  if (row.overridden) actions.push(row.profile ? "revert" : "delete");
  return actions;
}

/**
 * Entrée déjà là qui porte une graphie de celle que l'on s'apprête à enregistrer, casse ignorée : son terme
 * (même désactivée) ou, tant qu'elle est active, l'une de ses variantes. `edited` : terme de l'entrée que
 * l'on modifie (null : entrée nouvelle), qui ne se heurte pas à elle-même. Rend le champ fautif (« source »
 * ou « variants »), la graphie saisie et l'entrée existante ; null sans doublon. Le service refuse de même.
 */
export function duplicateOf(entries, entry, edited) {
  const key = (text) => fold(text).trim();
  const others = (Array.isArray(entries) ? entries : []).filter((row) => edited === null || edited === undefined || key(row.source) !== key(edited));
  const owner = (term) => others.find((row) => key(row.source) === key(term) || (row.origin !== "disabled" && (row.variants ?? []).some((variant) => key(variant) === key(term))));
  for (const [field, terms] of [["source", [entry.source]], ["variants", entry.variants ?? []]]) {
    for (const term of terms) {
      const row = owner(term);
      if (row) return { field, term, row };
    }
  }
  return null;
}

/** Valeurs du formulaire pour une entrée (null : entrée nouvelle) ; une variante par ligne, un champ par langue. */
export function formFromEntry(entry, languages) {
  return {
    source: entry?.source ?? "",
    variants: (entry?.variants ?? []).join("\n"),
    targets: Object.fromEntries(languages.map((language) => [language, entry?.targets?.[language] ?? ""])),
    note: entry?.note ?? "",
  };
}

/** Entrée à envoyer : lignes vides retirées ; une cible vide n'est pas envoyée (pas d'équivalent fixé). */
export function entryFromForm(form) {
  const variants = String(form.variants ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const note = String(form.note ?? "").trim();
  return {
    source: String(form.source ?? "").trim(),
    ...(variants.length > 0 && { variants }),
    targets: Object.fromEntries(Object.entries(form.targets ?? {}).map(([language, text]) => [language, String(text ?? "").trim()]).filter(([, text]) => text !== "")),
    ...(note !== "" && { note }),
  };
}

/**
 * Refus du service rangés par champ du formulaire : « source », « variants » (la variante fautive est
 * citée), « targets/<langue> », « note » ; ce qui ne désigne aucun champ va sous « form ».
 */
export function issuesByField(details, variants) {
  const lines = {};
  for (const issue of Array.isArray(details) ? details : []) {
    if (typeof issue?.field !== "string" || typeof issue.message !== "string") continue;
    const variant = /^variants\/(\d+)$/.exec(issue.field);
    const field = variant || issue.field === "variants" ? "variants" : ["source", "note"].includes(issue.field) || /^targets\/./.test(issue.field) ? issue.field : "form";
    const named = variant && variants[Number(variant[1])] !== undefined ? `« ${variants[Number(variant[1])]} » : ${issue.message}` : issue.message;
    (lines[field] ??= []).push(named);
  }
  return Object.fromEntries(Object.entries(lines).map(([field, messages]) => [field, messages.join("\n")]));
}
