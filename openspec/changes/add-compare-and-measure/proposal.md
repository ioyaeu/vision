## Why

Comparer des modèles et des consignes s'est fait à la main, par des scripts jetables. Les relectures restent dans la base, et les pages déjà relues avec l'extension ne servent pas. Il faut pouvoir relancer, comparer, mesurer, importer et exporter depuis l'interface.

## What Changes

- Relancer une page avec un autre montage ou une autre consigne, et comparer les résultats côte à côte.
- Lancer une évaluation depuis l'interface et lire l'accord par champ.
- Importer des pages déjà relues (JSONL de l'extension) comme documents relus.
- Exporter les relectures en JSONL (format de l'extension) et en CSV.
- Signaler dans le formulaire les champs souvent ajoutés ou corrigés.
- Sauvegarder et restaurer le dossier de données.

Hors périmètre : envoi vers OFPRA, WordPress ou Geneanet (connecteurs, itérations suivantes) ; entraînement de modèles.

## Capabilities

### New Capabilities

- `comparison` : essais multiples sur une page et comparaison.
- `data-exchange` : import, export, sauvegarde.

### Modified Capabilities

- `extraction-evaluation` : évaluation lancée et lue depuis l'interface.

## Impact

`src/store/` (plusieurs extractions par page), `src/eval/`, `src/api/`, `web/`. La règle « une extraction par travail » devient « une extraction retenue par page, parmi plusieurs essais ».
