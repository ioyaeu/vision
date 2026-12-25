## Why

Le service ne se pilote aujourd'hui que par la ligne de commande et l'API. Relire une extraction demande de comparer l'image et seize champs : il faut un écran fait pour cela. C'est la moitié de l'itération 2 (interface de relecture), sans laquelle l'objectif de site privé n'est pas atteignable.

## What Changes

- Une interface web servie par le service lui-même, en français et en anglais, en thèmes clair et sombre.
- Trois écrans : la file des travaux, la relecture d'une page (image à côté des champs), la soumission d'un document.
- Le formulaire de relecture est construit à partir du schéma du profil : aucun champ n'est écrit en dur.
- Soumission d'un dossier de nombreuses images, envoyé par lots et traité au fur et à mesure.
- Identité des documents : une page déjà traitée est reconnue à la soumission et à la réouverture.
- Avancement réel de la file : travail en cours, durée écoulée, pause et reprise ; recherche.
- L'API sert l'image d'une page, accepte l'ajout de pages à un document et les requêtes venant de sa propre origine.

Hors périmètre : les comptes et l'écran de connexion (changement suivant, avec l'ouverture au réseau), l'image Docker, les listes de modèles, les clés et la double passe en deux listes (`add-provider-settings`), l'éditeur de profils (`add-profile-editor`), la comparaison et les mesures (`add-compare-and-measure`), la rotation mémorisée et le recadrage (`add-image-preparation`), les PDF en entrée (itération suivante), les positions du texte sur l'image, une version pour téléphone de l'écran de relecture.

## Capabilities

### New Capabilities

- `review-ui` : interface web de suivi, de relecture et de soumission.

### Modified Capabilities

- `local-api` : fichiers de l'interface, image d'une page, origine propre acceptée, en-têtes de sécurité.

## Impact

Nouveau dossier `web/` (HTML, CSS, modules JavaScript, sans dépendance ni compilation). `src/api/server.ts` : fichiers statiques, route d'image, origine propre. Aucune dépendance ajoutée. Tant que les comptes n'existent pas, l'interface reste limitée à la boucle locale, comme l'API.
