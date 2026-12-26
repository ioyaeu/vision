## Why

Le glossaire d'un profil impose des équivalents aux traductions, mais il ne se lit et ne se modifie que dans un fichier du dépôt : l'utilisateur doit dicter chaque terme à un développeur. Deux difficultés reviennent : les graphies flottantes d'un fonds obligent à dupliquer des lignes, et un terme « saute » en silence quand aucune graphie connue ne correspond.

## What Changes

- Glossaire effectif d'un profil = son fichier (livré avec le dépôt, jamais écrit par le service) + un glossaire local tenu par l'utilisateur dans sa base. Une entrée locale de même terme remplace celle du fichier, ou la désactive ; les autres s'ajoutent. Toute lecture du glossaire (choix des termes, empreinte de péremption, termes montrés) passe par ce glossaire effectif, en un seul point.
- Variantes : une entrée porte plusieurs graphies du terme source ; elle est reconnue par l'une d'elles, et la ligne jointe à la consigne cite la graphie rencontrée.
- Écran « Glossaire » par profil : tableau, recherche, ajout, modification, désactivation, suppression, retour à la valeur du profil, refus précis par champ.
- Conséquence dite avant d'enregistrer : nombre de traductions à jour qui deviendront périmées ; rien n'est relancé automatiquement.
- Essai de reconnaissance d'une phrase, calculé par le service sans modèle.
- Export du glossaire effectif au format du fichier du profil.
- Le glossaire de `prikaz` fusionne ses doublons de graphie en variantes, sans changer un équivalent.

Hors périmètre : écrire dans le fichier du profil depuis le service ; importer un fichier ; historique des modifications ; glossaire propre à un utilisateur (les comptes n'existent pas encore : le glossaire local est celui de l'installation) ; relance automatique des traductions périmées ; changement de la règle de reconnaissance des formes fléchies.

## Capabilities

### New Capabilities

- `glossary-editor` : glossaire effectif, variantes, écran et routes pour le tenir.

### Modified Capabilities

Aucune : les traductions lisent le glossaire effectif au lieu du seul fichier du profil, mais la règle d'empreinte et les exigences de `document-assembly` sont inchangées.

## Impact

`src/profiles/glossary.ts` (variantes, fusion, essai), `src/store/glossary.ts` (nouveau), `src/store/store.ts` (version 13 du schéma, point de lecture unique, conséquence), `src/api/server.ts` (routes), `web/` (écran, liens, catalogues), `profiles/prikaz/glossary.json`. Aucune traduction gardée ne périme du seul fait de la migration ni de la fusion des doublons.
