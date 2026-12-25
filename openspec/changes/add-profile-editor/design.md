## Context

Un profil est un dossier `profiles/<id>/` (schéma, consigne, réglages) lu au démarrage. Chaque extraction enregistre l'identifiant et la version du profil.

## Goals / Non-Goals

Goals : modifier un schéma sans redémarrer ni toucher au dépôt ; savoir toujours avec quel schéma et quelle consigne une extraction a été faite.
Non-Goals : un éditeur de JSON Schema complet.

## Decisions

### D1. Profils en base, versions immuables
Un profil enregistré est une suite de versions numérotées ; modifier crée la suivante. Une extraction pointe une version précise, schéma et consignes compris. Les profils du dépôt sont lus comme aujourd'hui, en lecture seule ; « dupliquer » en fait un profil modifiable.
Alternative écartée : écrire des fichiers dans le dépôt, impossible dans un conteneur et sans historique.

### D2. Éditeur de champs, pas de JSON
Une liste de champs : nom, libellé, type (texte, date, choix fermé, texte long), facultatif, aide. Le schéma JSON en est produit. Une vue « schéma » en lecture seule, et un import de schéma JSON pour les cas avancés, refusé s'il sort du sous-ensemble géré.
Alternative écartée : un éditeur de JSON brut, source d'erreurs.

### D6. Règles de mesure propres au profil
Certaines règles de saisie ne se lisent pas sur l'image. Exemple du profil OFPRA : on ne ressaisit pas ce qui est déjà indexé, donc un champ laissé vide par le relecteur n'est pas une erreur du modèle qui l'a lu. Chaque champ d'un profil peut donc porter « ne pas compter comme ajouté quand la relecture est vide », ou être exclu des mesures. Rien de cela n'est écrit dans le code : un autre profil a ses propres règles.
Un champ peut aussi être « demandé mais non transmis » : le modèle le remplit, l'interface le montre à part, la destination ne le reçoit pas. Raison, constatée à l'usage avec OFPRA : un modèle qui voit une date veut l'écrire ; si aucun champ ne l'accueille, elle finit dans les commentaires. Mieux vaut lui donner sa place, puis décider de s'en servir ou non. C'est ce que fait déjà l'extension Chrome pour la date du document.
Alternatives écartées : coder ces exceptions dans l'évaluation, qui deviendrait propre à OFPRA ; retirer le champ de la consigne, qui déplace l'information au mauvais endroit.

### D3. Consignes par modèle
Une consigne par défaut, et des variantes associées à un modèle ou à un motif de nom (`qwen3-vl:*`). La plus précise l'emporte. En double passe, la consigne de lecture et celle d'interprétation sont distinctes. L'écran montre la consigne effective pour un modèle donné.

### D4. Archivage
Un profil archivé n'est plus proposé à la soumission ; ses travaux et relectures restent consultables. Rien n'est supprimé.

### D5. Essai avant enregistrement
Depuis l'éditeur, lancer une page d'essai avec le brouillon et voir le résultat, sans créer de version.

## Risks / Trade-offs

- [Versions nombreuses] → seules la dernière et celles qui ont des extractions sont listées par défaut.
- [Un changement de schéma rend les mesures incomparables] → l'évaluation indique toujours la version mesurée.
