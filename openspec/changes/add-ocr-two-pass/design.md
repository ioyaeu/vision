## Context

Mesures de l'extension (hors de ce dépôt) : la double passe est rapide et fidèle sur le tapuscrit ; sur le manuscrit, un interprète ne rattrape pas une mauvaise lecture. Le contrat `Provider` porte un seul nom de modèle.

## Goals / Non-Goals

Goals : utiliser la double passe par le service, la ligne de commande et l'évaluation, et pouvoir la comparer à la vision directe.
Non-Goals : une interface de choix des modèles.

## Decisions

### D1. Un fournisseur à part
`ollama-ocr` réutilise les appels et les garde-fous du fournisseur Ollama.
Alternative écartée : une option du fournisseur `ollama`, qui mêlerait deux chemins dans le même code et les mêmes mesures.

### D2. Le couple tient dans le nom du modèle
`lecteur+interprète[+image]` : `+` ne figure dans aucun nom de modèle Ollama. La file, l'API, la ligne de commande, l'évaluation et la base fonctionnent sans changement, et le nom enregistré dit exactement ce qui a tourné.
Alternative écartée : un champ `ocrModel` partout (contrat, API, options, migration de la base). À reprendre si une interface doit proposer deux listes.

### D3. La transcription voyage avec la réponse brute
La réponse brute est un JSON `{ "transcription", "answer" }`, conservé aussi en cas d'erreur.
Alternative écartée : une colonne dédiée, qui demanderait une migration.

### D4. Vérifier les deux modèles avant de lire
Refus des modèles cloud et contrôle `/api/show` pour les deux avant tout envoi. La vision n'est exigée de l'interprète qu'avec `+image`.

### D5. Un seul délai
Le délai du travail couvre les deux passes.

### D6. Un seul serveur Ollama, modèles gardés en mémoire
Ollama tient plusieurs modèles chargés, chacun dans son propre processus. Chaque appel de la double passe demande `keep_alive` de 30 minutes, contre 5 par défaut.
Alternative écartée : deux serveurs Ollama sur deux ports. Ils ne partagent pas la comptabilité de la mémoire, et les passes étant successives, ils n'iraient pas plus vite.

### D7. Apple Vision en lecteur facultatif
`apple-vision+interprète` fait lire la page par un petit programme Swift (image sur l'entrée standard, texte en sortie), compilé par `npm run build:apple-vision`. Il n'existe que sur macOS : ailleurs, le travail échoue avec un message explicite, et rien d'autre n'en dépend. La conception du noyau (D9) reste tenue pour un hébergement sur NAS. Langues demandées : français, russe, allemand, italien, anglais.
Alternatives écartées : une bibliothèque Python autour de Vision, qui ajouterait un environnement entier ; en faire un fournisseur à part, alors que seul le lecteur change.

## Risks / Trade-offs
- [Apple Vision ne prend pas en charge le serbe : essai sur image de synthèse, lettres propres au cyrillique serbe fausses, `đ` lu `d`] → prendre un modèle lecteur pour ces documents.

- [Le détecteur de boucles peut arrêter la transcription d'un formulaire aux longs pointillés] → le travail passe en erreur avec la transcription partielle ; à ajuster si cela se produit sur de vraies pages.
- [Deux modèles en mémoire, ou un rechargement à chaque passe] → coût mesuré à l'essai.
- [L'interprète peut inventer à partir d'une transcription fausse] → la transcription est conservée pour la relecture.
