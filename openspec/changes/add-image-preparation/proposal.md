## Why

Les numérisations arrivent parfois couchées et avec de larges marges ou le fond du scanner. Chaque pixel inutile coûte du temps de lecture au modèle, surtout sur processeur, et une page mal orientée se relit mal.

## What Changes

- Rotation d'une page mémorisée, appliquée à l'affichage et à l'envoi au modèle.
- Détection des bords de la page et proposition de recadrage, modifiable à la main.
- Recadrage et rotation appliqués avant la lecture ; l'image d'origine est toujours conservée.
- Réglage par profil de la taille maximale envoyée au modèle.

Hors périmètre : redressement de perspective, amélioration du contraste (le filtre essayé n'apportait rien), découpe d'une double page en deux, PDF.

## Capabilities

### New Capabilities

- `image-preparation` : orientation, recadrage et taille des images avant lecture.

## Impact

Première dépendance de traitement d'image côté serveur (`sharp`). `src/store/` (préparation enregistrée par page), `src/providers/` (image préparée), `web/` (outil de recadrage). Le noyau envoyait jusqu'ici les images telles quelles.
