## 1. Tests

- [x] 1.1 Écrire les tests en échec du fournisseur `ollama-ocr` (appels, `+image`, refus, erreurs, délai)
- [x] 1.2 Écrire les tests en échec de l'adresse Ollama transmise à tout fournisseur local (file, évaluation)

## 2. Implémentation

- [x] 2.1 Partager les fonctions du fournisseur Ollama et ajouter `ollama-ocr` ; `npm test` et `npm run typecheck` passent
- [x] 2.2 Documenter le fournisseur dans le README

## 3. Vérification

- [x] 3.1 Essai réel par le service sur une page relue avec `qwen3-vl:4b-instruct+bonsai-2:9b` ; consigner durée et accord par champ, sans valeurs

## 4. Lecteur Apple Vision

- [x] 4.1 Écrire les tests en échec avec un faux programme de lecture, puis le lecteur ; `npm test` passe
- [x] 4.2 Écrire le programme Swift et la commande de compilation ; vérifier sur des images de synthèse dans les langues visées
- [x] 4.3 Mesurer la lecture sur des pages relues et la double passe complète, sans valeurs
