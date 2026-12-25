# Vérification

## Contrôles du 25/12/2026 (Mac Intel, Node 25)

- `npm test` : 268 tests, 268 réussis (après corrections de revue).
- `npm run typecheck` : aucune erreur.
- `openspec validate add-extraction-core --strict` : valide.
- Fournisseurs distants (Gemini, OpenAI, Mistral) : vérifiés sur faux serveur uniquement, aucun appel réel.

## Essai réel avec Ollama

`qwen3-vl:4b-instruct`, 5 pages d'un JSONL relu (graine 1), sur processeur seul. D'autres travaux tournaient sur le poste : les durées sont indicatives.

| Page | Durée | Réponse |
| --- | --- | --- |
| 1 | 2 min 58 | conforme au schéma |
| 2 | 3 min 18 | conforme au schéma |
| 3 | 6 min 09 | conforme au schéma |
| 4 | 5 min 53 | conforme au schéma |
| 5 | 4 min 18 | conforme au schéma |

Moyenne 4 min 31, médiane 4 min 18.

Personnes : 5 dans la référence, 6 proposées, 3 appariées, 2 manquantes, 3 en trop. L'essai utilise l'appariement strict, antérieur à la tolérance d'une lettre.

Taux d'accord sur les 3 personnes appariées :

| Champ | Accord |
| --- | --- |
| nom, nom de jeune fille, date de naissance, sexe | 3 sur 3 |
| nom du partenaire, date du document, profession, producteur | 2 sur 3 |
| lieu de naissance, nationalité, situation familiale, père, mère, adresse | 1 sur 3 |
| langue, commentaires | 0 sur 3 |

Trois personnes ne suffisent pas pour juger le modèle : ces chiffres montrent que la chaîne de mesure fonctionne.

## Essai du serveur

`serve` lancé sur le poste, une fiche fictive soumise par `POST /documents` avec `qwen3-vl:4b-instruct` : travail terminé en 129 s, une tentative, aucune erreur. Les champs écrits sur la fiche sont lus correctement. Le modèle a ajouté une situation familiale « célibataire » que la fiche ne mentionne pas, alors que la consigne demande `null` dans ce cas.
