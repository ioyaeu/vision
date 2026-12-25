## Why

Choisir un modèle demande aujourd'hui de connaître son nom exact, et les clés d'API ne se règlent que par l'environnement. L'extension Chrome fait mieux : listes de modèles, test de connexion, double passe. L'interface doit reprendre ce fonctionnement et l'améliorer.

## What Changes

- Listes déroulantes des modèles réellement disponibles par fournisseur, avec un bouton pour les rafraîchir.
- Test de connexion par fournisseur.
- Clés d'API saisies dans l'interface et enregistrées chiffrées dans la base. **BREAKING** pour la règle « les clés ne viennent que de l'environnement » : l'environnement reste accepté et prime.
- Simple ou double passe au choix, avec deux listes (lecteur, interprète) et l'option « avec l'image ». Le nom `lecteur+interprète` reste accepté.
- Montages enregistrés : un nom pour une combinaison fournisseur, modèles et options, sélectionnable à la volée.

Hors périmètre : les comptes ; le choix d'un second serveur Ollama pour l'interprète ; le réglage du raisonnement (`think`).

## Capabilities

### New Capabilities

- `provider-settings` : modèles disponibles, connexions, clés et montages.

### Modified Capabilities

- `extraction-providers` : origine des clés.

## Impact

`src/providers/` (liste des modèles et test par fournisseur), `src/store/` (table des clés chiffrées et des montages), `src/api/`, `web/`. Nouvelle variable `VISION_SECRET_KEY`.
