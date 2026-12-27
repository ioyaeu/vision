// Glossaire local d'un profil : les entrées que l'utilisateur tient dans sa base, par-dessus le fichier
// du profil (profiles/<id>/glossary.json), que le service n'écrit jamais. Toute lecture du glossaire passe
// par `effective` : c'est le seul point où fichier et entrées locales sont fusionnés.
import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_SPELLINGS, TOO_MANY_SPELLINGS, entryIssues, matchGlossary, mergeGlossary, spellingCount, termKey } from "../profiles/glossary.ts";
import { isObject } from "../shared/guards.ts";
import type { GlossaryChange, GlossaryEntry, GlossaryIssue, GlossaryRefusal, GlossaryStore, GlossaryView, LocalGlossaryEntry, Profile } from "../types.ts";

// Version 13 : une ligne par terme et par profil. `entry` (JSON : variantes, cibles, note) remplace l'entrée
// du fichier de même terme ou s'y ajoute ; NULL : l'entrée du fichier est seulement désactivée.
export const GLOSSARY_TABLES = `
CREATE TABLE IF NOT EXISTS glossary_entries (
  id INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL,
  source_key TEXT NOT NULL, -- terme sans casse ni forme Unicode : deux entrées ne se distinguent pas par la casse
  source TEXT NOT NULL,
  entry TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (profile_id, source_key)
);
`;

type Param = string | number | null;
export interface GlossaryContext {
  run(sql: string, ...params: Param[]): unknown;
  all<T>(sql: string, ...params: Param[]): T[];
  transaction<T>(work: () => T): T;
  now(): string;
  profiles: Map<string, Profile>;
}
interface Row { source: string; entry: string | null; disabled: number }

/** Ce qu'une modification donnerait : les entrées locales après elle et le glossaire effectif qui en résulte. */
export type GlossaryPlan = { ok: true; local: LocalGlossaryEntry[]; effective: GlossaryEntry[]; write(): void } | GlossaryRefusal;

export type LocalGlossary = Omit<GlossaryStore, "impact" | "apply"> & {
  /** Vérifie une modification sans l'écrire ; `write` l'écrit. */
  plan(profileId: string, change: GlossaryChange): GlossaryPlan;
};

const invalid = (...issues: GlossaryIssue[]): GlossaryRefusal => ({ ok: false, reason: "invalid", issues });
const MISSING: GlossaryRefusal = { ok: false, reason: "missing" };
const EXISTS: GlossaryIssue = { field: "source", message: "ce terme existe déjà : modifiez l'entrée existante" };

/** Entrée telle qu'elle est gardée : variantes vides et note vide retirées, rien d'autre que les champs prévus. */
function normalized(entry: GlossaryEntry): GlossaryEntry {
  const note = entry.note?.trim();
  return {
    source: entry.source.trim(),
    ...(entry.variants && entry.variants.length > 0 && { variants: entry.variants.map((variant) => variant.trim()) }),
    targets: Object.fromEntries(Object.entries(entry.targets).map(([language, target]) => [language, target.trim()])),
    ...(note !== undefined && note !== "" && { note }),
  };
}

export function createGlossaryStore(ctx: GlossaryContext): LocalGlossary {
  const { run, all, profiles } = ctx;

  /**
   * Entrées locales d'un profil, dans l'ordre de leur création. Chaque ligne repasse la validation du
   * fichier : une valeur qui ne la passerait plus (base modifiée à la main) n'est pas lue, elle ne peut
   * donc pas atteindre une consigne.
   */
  function localEntries(profileId: string): LocalGlossaryEntry[] {
    return all<Row>("SELECT source, entry, disabled FROM glossary_entries WHERE profile_id = ? ORDER BY id", profileId).flatMap((row): LocalGlossaryEntry[] => {
      if (row.entry === null) return row.disabled === 1 ? [{ source: row.source, entry: null, disabled: true }] : [];
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.entry);
      } catch {
        return [];
      }
      if (!isObject(parsed)) return [];
      const entry = { ...parsed, source: row.source };
      return entryIssues(entry).length === 0 ? [{ source: row.source, entry: normalized(entry as GlossaryEntry), disabled: row.disabled === 1 }] : [];
    });
  }
  const merged = (profileId: string, local = localEntries(profileId)) => mergeGlossary(profiles.get(profileId)?.glossary, local);

  /** Langues des transformations qui emploient le glossaire, puis celles que des entrées fixent en plus. */
  function languagesOf(profile: Profile, entries: readonly GlossaryEntry[]): string[] {
    const declared = (profile.transforms ?? []).flatMap((transform) => (transform.glossary === true && transform.language !== undefined ? [transform.language] : []));
    return [...new Set([...declared, ...entries.flatMap((entry) => Object.keys(entry.targets))])];
  }

  function view(profileId: string): GlossaryView | null {
    const profile = profiles.get(profileId);
    if (!profile) return null;
    const { rows, conflicts } = merged(profileId);
    return { profileId, languages: languagesOf(profile, rows), entries: rows, conflicts };
  }

  function plan(profileId: string, change: GlossaryChange): GlossaryPlan {
    const profile = profiles.get(profileId);
    if (!profile) return MISSING;
    const before = localEntries(profileId);
    const inFile = (key: string) => (profile.glossary ?? []).some((entry) => termKey(entry.source) === key);
    const at = (key: string) => before.findIndex((item) => termKey(item.source) === key);
    const after = [...before];
    const writes: (() => void)[] = [];
    const remove = (key: string) => writes.push(() => run("DELETE FROM glossary_entries WHERE profile_id = ? AND source_key = ?", profileId, key));
    const put = (item: LocalGlossaryEntry) => writes.push(() => {
      const { source: _source, ...content } = item.entry ?? { source: item.source };
      run(`INSERT INTO glossary_entries (profile_id, source_key, source, entry, disabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (profile_id, source_key) DO UPDATE SET source = excluded.source, entry = excluded.entry, disabled = excluded.disabled, updated_at = excluded.updated_at`,
      profileId, termKey(item.source), item.source, item.entry === null ? null : JSON.stringify(content), item.disabled ? 1 : 0, ctx.now());
    });
    let changed: string;

    if (change.action === "save") {
      const issues = entryIssues(change.entry);
      if (issues.length > 0) return invalid(...issues);
      const entry = normalized(change.entry);
      const key = changed = termKey(entry.source);
      // Entrées montrées avant la modification, désactivées comprises : ce qu'un terme peut heurter.
      const shown = new Set(merged(profileId, before).rows.map((row) => termKey(row.source)));
      // Sans entrée désignée, c'est un ajout : il ne remplace jamais une entrée qui porte déjà ce terme.
      if (change.replaces === undefined && shown.has(key)) return invalid(EXISTS);
      const replaced = change.replaces === undefined ? key : termKey(change.replaces);
      // L'entrée que l'on dit modifier doit exister ; son nouveau terme ne doit pas être celui d'une autre.
      if (change.replaces !== undefined && !shown.has(replaced)) return MISSING;
      if (replaced !== key && shown.has(key)) return invalid(EXISTS);
      if (replaced !== key) {
        // Renommer n'a de sens que pour une entrée d'ici : celle du fichier resterait à côté de la nouvelle.
        if (at(replaced) === -1 || inFile(replaced)) return invalid({ field: "source", message: "le terme d'une entrée du profil ne se renomme pas : ajoutez la graphie en variante, ou désactivez l'entrée et ajoutez-en une autre" });
        after.splice(at(replaced), 1);
        remove(replaced);
      }
      const index = after.findIndex((item) => termKey(item.source) === key);
      // Une entrée enregistrée est active, sauf demande contraire : elle n'hérite pas d'une ligne de
      // désactivation restée là (terme que le fichier du profil ne porte plus).
      const item = { source: entry.source, entry, disabled: change.disabled === true };
      if (index === -1) after.push(item);
      else after[index] = item;
      put(item);
    } else {
      const key = changed = termKey(change.source);
      const index = at(key);
      if (change.action === "remove") {
        if (index === -1) return MISSING;
        after.splice(index, 1);
        remove(key);
      } else if (change.action === "disable") {
        if (index === -1 && !inFile(key)) return MISSING;
        const item = index === -1 ? { source: change.source.trim(), entry: null, disabled: true } : { ...after[index]!, disabled: true };
        if (index === -1) after.push(item);
        else after[index] = item;
        put(item);
      } else {
        if (index === -1 || !after[index]!.disabled) return MISSING;
        // Seulement désactivée : la ligne n'a plus de raison d'être, l'entrée revient au profil.
        if (after[index]!.entry === null) {
          after.splice(index, 1);
          remove(key);
        } else {
          after[index] = { ...after[index]!, disabled: false };
          put(after[index]!);
        }
      }
    }

    const result = merged(profileId, after);
    if (result.rows.length > MAX_GLOSSARY_ENTRIES) return invalid({ field: "", message: `${MAX_GLOSSARY_ENTRIES} entrées au plus` });
    // Le nombre de graphies est borné (coût de la reconnaissance) ; une modification qui n'en ajoute pas reste permise.
    const spellings = spellingCount(result.rows);
    if (spellings > MAX_GLOSSARY_SPELLINGS && spellings > spellingCount(merged(profileId, before).rows)) return invalid({ field: "", message: TOO_MANY_SPELLINGS });
    // Une graphie n'appartient qu'à une entrée : un heurt que cette modification ferait naître est refusé.
    const known = new Set(merged(profileId, before).conflicts.map((conflict) => JSON.stringify(conflict)));
    const clash = result.conflicts.find((conflict) => !known.has(JSON.stringify(conflict)));
    if (clash) {
      const mine = result.rows.find((row) => termKey(row.source) === changed);
      const variant = (mine?.variants ?? []).findIndex((candidate) => termKey(candidate) === termKey(clash.term));
      const other = termKey(clash.kept) === changed ? clash.dropped : clash.kept;
      return invalid({ field: variant === -1 ? "source" : `variants/${variant}`, message: `« ${clash.term} » est déjà une graphie de l'entrée « ${other} »` });
    }
    return { ok: true, local: after, effective: result.effective, write: () => writes.forEach((write) => write()) };
  }

  return {
    effective: (profileId) => merged(profileId).effective,
    view,
    plan,
    match(profileId, text) {
      if (!profiles.has(profileId)) return null;
      const { rows } = merged(profileId);
      // Une entrée désactivée est montrée, mais ne cache jamais celle que la traduction emploiera à sa place.
      const active = matchGlossary(rows.filter((row) => row.origin !== "disabled"), text);
      return rows.flatMap((row) => (row.origin === "disabled" ? matchGlossary([row], text) : active.filter((match) => match.source === row.source))
        .map((match) => ({ ...match, origin: row.origin, targets: row.targets })));
    },
  };
}
