# Proposal

## Why

L'extraction de données structurées depuis des images de documents fonctionne aujourd'hui dans l'extension Chrome `ofpra_auto_index_remote`, mais elle y est liée à un seul schéma (la fiche OFPRA), à un seul site et aux limites d'un navigateur (requête coupée à 5 minutes, stockage plafonné, aucune reprise). Les projets Swift produisent du texte brut sans schéma de sortie. Il faut un noyau indépendant qui prend une image et un schéma, et rend un JSON validé, pour servir plusieurs destinations : OFPRA, articles historiques vers WordPress, relevés généalogiques.

## What Changes

- Nouveau service local `vision` (Node/TypeScript) lancé en ligne de commande.
- Notion de **profil** : un schéma JSON, une consigne et des réglages, déclarés une seule fois dans un fichier.
- **Fournisseurs** interchangeables, locaux et distants : Ollama (par défaut), Gemini, OpenAI, Mistral. Le code est repris de l'extension, qui n'est pas modifiée.
- **File d'attente persistante** : les pages sont traitées en arrière-plan, sans limite de 5 minutes, avec reprise après arrêt.
- **Enregistrements** : pour chaque page, la proposition du modèle et la version relue sont conservées séparément, avec leur provenance.
- **API HTTP locale** pour les futurs connecteurs (extension, interface de relecture).
- **Évaluation** : mesure champ par champ d'un fournisseur contre un jeu de pages relues au format JSONL de l'extension.
- Premier profil livré : `ofpra-person` (16 champs).

## Objectif visé et itérations

L'objectif du projet est un **site privé auto-hébergé** (NAS, Docker), accessible à distance, avec comptes et interface de relecture. Ce changement en est la première itération : le noyau, utilisable seul sur un poste.

1. `add-extraction-core` (ce changement) : noyau, API locale, évaluation.
2. Authentification et interface web de relecture, image Docker pour un NAS, derrière son proxy HTTPS.
3. Profil et connecteur WordPress (les images de `data/prikaz` serviront de matière).
4. Branchement de l'extension Chrome, positions Apple Vision, Geneanet.

Le noyau est conçu pour ne pas gêner l'itération 2 (voir `design.md`, D9).

Hors périmètre de ce changement :

- authentification, comptes et interface web de relecture ;
- image Docker et accès distant ;
- profil et connecteur WordPress (les images de `data/prikaz` serviront de matière) ;
- branchement de l'extension Chrome sur le service ;
- position des mots par Apple Vision ;
- Geneanet ;
- entraînement de modèles.

## Capabilities

### New Capabilities

- `extraction-profiles`: déclaration, chargement et validation des profils (schéma de sortie, consigne, réglages).
- `extraction-providers`: contrat commun des fournisseurs de modèles, sortie conforme au schéma du profil, gestion des erreurs et des secrets.
- `extraction-jobs`: file d'attente persistante, cycle de vie d'un travail, conservation de la proposition et de la version relue.
- `local-api`: API HTTP locale pour soumettre des pages, suivre les travaux et enregistrer une relecture.
- `extraction-evaluation`: comparaison d'un fournisseur à un jeu de référence relu, avec un rapport par champ.

### Modified Capabilities

Aucune : le dépôt est neuf.

## Impact

- Nouveau dépôt `vision`. Les données locales vont dans `data/`, jamais versionné (documents d'archives et données personnelles).
- Dépendances : Node 25 (TypeScript natif, `node:sqlite`, `node:test`), Ajv pour la validation de schéma. Ollama pour le fournisseur par défaut.
- Aucun changement dans `chrome_ofpra` ni dans `xCode`.
- Licence MIT.
- Clés API lues dans l'environnement uniquement.
