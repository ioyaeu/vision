## Why

Les ordres lus, relus et assemblés restent dans l'application. Leur destination est un site WordPress multisite en trois langues, où ils sont aujourd'hui saisis à la main : texte en orthographe ancienne, puis version moderne. Il faut publier depuis l'application, sans doublon, dans les trois langues reliées entre elles.

## What Changes

- Une notion de destination : un site WordPress, avec son adresse, un compte dédié et un mot de passe d'application gardé dans le coffre chiffré.
- Un gabarit de publication déclaré par le profil : titre, corps, date, rubriques, par langue.
- Pour `prikaz` : orthographe ancienne en haut ; en dessous le russe moderne (site russe), la traduction française (site français) ou anglaise (site anglais).
- Traductions française et anglaise produites sur l'ordre assemblé, par transformation de bloc.
- Publication en brouillon, mise à jour sans doublon, liaison des trois versions par Multisite Language Switcher.
- Reconnaissance des articles déjà en ligne avant toute création.

Hors périmètre : la publication directe sans brouillon, les images et leurs légendes, les autres thèmes ou modules de langues, la suppression d'articles sur le site, les connecteurs OFPRA et Geneanet.

## Capabilities

### New Capabilities

- `publishing` : destinations, gabarits de publication, suivi des articles publiés.

### Modified Capabilities

- `document-assembly` : champ de titre en orthographe ancienne ; transformations de traduction, glossaire du profil ; transformation retirée sans colonne (ces scénarios sont portés par la spec de `add-document-assembly`, pas encore archivée).

## Impact

`src/publishing/` (nouveau), `src/api/`, `src/store/` (destinations, articles publiés), `src/secrets/` (jeton), `web/` (réglages, écran des blocs), `profiles/prikaz/`. Appels sortants vers le site de destination seulement.
