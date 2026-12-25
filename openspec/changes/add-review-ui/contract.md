# Contrat entre le service et l'interface (add-review-ui)

Fixé avant l'implémentation pour que le service et l'interface avancent en parallèle. JSON partout sauf mention contraire. Les routes existantes ne changent pas, sauf ajouts indiqués.

## Fichiers de l'interface

- `GET /` → `web/index.html`. `GET /assets/<chemin>` → `web/assets/<chemin>` (css, js, json, svg, png, woff2). Rien d'autre de `web/` n'est servi.
- En-têtes sur ces réponses : `Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`.
- Une requête dont `Origin` égale l'origine du service (schéma, hôte de l'en-tête `Host` accepté, port) est acceptée.

## Travaux

`JobSummary` (dans `GET /jobs` et `GET /jobs/:id`) gagne :
`profileId`, `profileVersion`, `provider`, `model` (demandé, peut manquer), `usedModel` (celui de l'extraction, peut manquer), `durationMs` (de l'extraction, peut manquer), `reviews` (nombre), `documentName`, `documentReference` (peut manquer), `createdAt`.

`GET /jobs` accepte en plus : `reviewed=true|false`, `document=<id>`, `q=<texte>` (cherche dans le nom du document, sa référence et le nom de la page, sans tenir compte de la casse). Réponse : `{ jobs: JobSummary[], total: number }` (`total` avant `limit`/`offset`).

`GET /jobs/:id/image` → octets d'origine, `Content-Type` réel, `Cache-Control: private, max-age=3600`, `X-Content-Type-Options: nosniff`. 404 si le travail n'existe pas.

`GET /jobs/:id/next?reviewed=false` → `{ id: number | null }` : travail terminé non relu suivant, d'abord dans le même document (pages suivantes), puis le plus ancien ailleurs.

## Documents

`POST /documents` accepte en plus `name` (texte, 200 caractères au plus) et `reference` (idem), facultatifs.
`POST /documents/:id/pages` avec `{ pages: [...] }` (même forme) → `201 { jobIds: number[] }`. Une page dont l'empreinte existe déjà dans ce document n'est pas recréée : son travail existant est rendu à sa place. Les pages s'ajoutent à la suite.
`GET /documents?q=&limit=&offset=` → `{ documents: [{ id, name, reference?, profileId, provider, model?, createdAt, progress: { done, total }, reviewed: number }], total }`.
`POST /pages/lookup` avec `{ sha256: string[] }` (1000 au plus, hexadécimal minuscule) → `{ known: [{ sha256, documentId, documentName, jobId, state, reviews, profileId, usedModel?, createdAt }] }`, une entrée par empreinte connue (le travail le plus récent).

## File

`GET /queue` → `{ paused: boolean, current: { jobId, provider, model?, startedAt } | null, pending: number, medianDurationMs: { [modèle utilisé]: number } }`.
`POST /queue/pause`, `POST /queue/resume` → `200` avec le même objet. En pause, le travail en cours se termine, aucun autre ne démarre ; l'état de pause survit à un redémarrage.

Journal du service : une ligne au début et une à la fin de chaque travail (`travail 12 : début, ollama qwen3-vl:4b-instruct` / `travail 12 : terminé en 358 s` ou `en erreur (timeout)`), sans nom de page ni donnée.

## Profils

`GET /profiles` : chaque profil gagne `labels`, lu du fichier facultatif `profiles/<id>/labels.json` : `{ "fr": { "<champ>": { "label": "…", "help": "…" } }, "en": { … } }`. Absent → `{}`.

## Erreurs

Forme inchangée `{ error: { code, message, details } }`. `422 invalid_review` : `details` est la liste des messages de validation (texte), comme aujourd'hui.

## Interface

- `web/index.html`, `web/assets/css/`, `web/assets/js/` (modules ES natifs), `web/assets/locales/{fr,en}.json`.
- Logique sans DOM dans `web/assets/js/lib/*.js`, testée par `tests/web-*.test.ts` avec `node:test`.
- Routes par fragment : `#/travaux`, `#/travaux/<id>`, `#/soumettre`.
