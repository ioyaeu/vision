# Tasks

## 1. Socle

- [ ] 1.1 Créer `package.json` (Node ≥ 25, `type: module`, scripts `test` et `start`), `tsconfig.json`, arborescence `src/`, `profiles/`, `tests/` ; vérifier que `npm test` s'exécute avec zéro test
- [ ] 1.2 Ajouter Ajv un fichier `LICENSE` (MIT) et un `README.md` minimal (lancer, tester, où vont les données, objectif et itérations) ; vérifier `npm install` et que `data/` et `.env` sont ignorés par git

## 2. Profils

- [ ] 2.1 Écrire les tests de chargement : profil valide listé, schéma invalide refusé avec le nom du profil ; les voir échouer
- [ ] 2.2 Implémenter le chargeur de profils et la validation Ajv ; `npm test` passe
- [ ] 2.3 Écrire le profil `ofpra-person` (schéma à 16 champs, listes fermées, consigne reprise de l'extension avec variables de contexte) et ses tests (valeur hors liste refusée, vide normalisé en `null`) ; `npm test` passe

## 3. Fournisseurs

- [ ] 3.1 Écrire les tests du contrat avec un faux serveur HTTP local : réponse conforme, non conforme, délai dépassé, serveur injoignable, modèle absent, clé manquante sans appel réseau ; les voir échouer
- [ ] 3.2 Implémenter le contrat commun et le fournisseur Ollama (flux, `num_ctx` et plafonds repris de l'extension, détection de boucle) ; `npm test` passe
- [ ] 3.3 Porter Gemini, OpenAI et Mistral avec nouvelle tentative sur surcharge ; tests sur faux serveur ; `npm test` passe
- [ ] 3.4 Tester qu'aucune clé n'apparaît dans les erreurs et les journaux ; `npm test` passe

## 4. File d'attente et enregistrements

- [ ] 4.1 Écrire les tests de la base : création des tables, soumission d'un lot, image dédoublonnée par empreinte, auteur enregistré, tout l'état sous `VISION_DATA` ; les voir échouer
- [ ] 4.2 Implémenter le module de base (`node:sqlite`) et le stockage des images ; `npm test` passe
- [ ] 4.3 Écrire les tests du cycle de vie : ordre de traitement, reprise après arrêt simulé, annulation, relance, contexte de la page précédente ; les voir échouer
- [ ] 4.4 Implémenter le traitement de la file ; `npm test` passe
- [ ] 4.5 Tester puis implémenter les relectures : proposition immuable, relecture invalide refusée, différence consultable ; `npm test` passe

## 5. API locale et ligne de commande

- [ ] 5.1 Écrire les tests HTTP : opérations nominales, identifiant inconnu, origine refusée, client sans origine accepté, démarrage refusé hors boucle locale, image trop grosse refusée sans écriture ; les voir échouer
- [ ] 5.2 Implémenter le serveur sur 127.0.0.1 ; `npm test` passe
- [ ] 5.3 Implémenter les commandes `serve`, `submit <dossier> --profile`, `status` ; test de soumission d'un dossier d'images fictives ; documenter dans le README

## 6. Évaluation

- [ ] 6.1 Écrire les tests sur un JSONL fictif : ligne illisible comptée, même graine même échantillon, pages liées gardées ensemble, écart de forme, rapport sans valeurs ; les voir échouer
- [ ] 6.2 Implémenter la commande `eval <fichier.jsonl> --provider --model --sample --seed` ; `npm test` passe

## 7. Vérification d'ensemble

- [ ] 7.1 Lancer `npm test` en entier et `openspec validate add-extraction-core --strict` ; consigner les résultats
- [ ] 7.2 Essai réel sur ce poste : `eval` sur 5 pages d'un JSONL relu avec un modèle Ollama installé ; consigner durée par page et taux d'accord, sans valeurs
