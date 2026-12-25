# Design

## Context

Voir `proposal.md` pour la motivation. Contraintes qui orientent la conception :

- Le poste de développement est un Mac Intel : Ollama y tourne, lentement, et MLX n'y est pas disponible. Un second Mac (Apple Silicon) peut servir de serveur Ollama distant.
- L'extension Chrome contient cinq fournisseurs en JavaScript presque sans dépendance au navigateur, et une documentation de mesures (`docs/ollama-provider.md`) dont les réglages sont à conserver (`num_ctx` fixé, plafond `num_predict`, détection des boucles d'OCR).
- Le schéma OFPRA est aujourd'hui répété dans six fichiers de l'extension.
- 1 114 pages relues existent au format JSONL de l'extension ; elles contiennent des données personnelles.

## Goals / Non-Goals

**Goals:**

- Un schéma déclaré une seule fois sert à la sortie structurée du fournisseur, à la validation et au stockage. La consigne, rédigée à la main, peut rappeler les champs ; le schéma fait foi.
- Un travail long (plusieurs minutes par page) aboutit et survit à un redémarrage.
- Ajouter un profil ne demande aucun code ; ajouter un fournisseur demande un seul module.
- Mesurer un fournisseur sur des pages relues avant de s'y fier.

**Non-Goals:**

- Dans ce changement : interface graphique, authentification, image Docker, connecteurs de sortie. L'authentification et l'interface sont l'itération suivante ; ce design les prépare (D9) sans les réaliser.
- À aucune itération : exposition directe sur Internet sans authentification.

## Decisions

### D1. Node 25 et TypeScript sans étape de compilation

Node exécute le TypeScript directement, fournit `node:sqlite` et `node:test`. Une seule dépendance d'exécution : Ajv.
*Alternatives :* app Swift (réécriture des fournisseurs, formulaires à schéma variable coûteux) ; Python (les fournisseurs existants sont en JavaScript). Python reste possible plus tard pour l'entraînement, hors de ce service.

### D2. Profil = dossier `profiles/<id>/` avec `schema.json`, `prompt.md`, `profile.json`

Le schéma est un JSON Schema (draft 2020-12). La consigne peut référencer des variables (`{{existing}}`, `{{previous}}`) pour reprendre le contexte de page de l'extension. `profile.json` porte la version et les réglages par défaut (fournisseur, modèle, délai). Les images sont envoyées telles quelles : le redimensionnement demanderait une bibliothèque d'images et n'est pas fait à cette itération.
*Alternative :* schéma en TypeScript (Zod) — écarté, car les fournisseurs attendent du JSON Schema et les profils doivent rester éditables sans code.

### D3. Contrat de fournisseur unique

`extract({ image, mime, prompt, schema, model, baseUrl, timeoutMs, maxAttempts, signal, onStatus }) → { data, raw, model, durationMs }`. Chaque fournisseur adapte le schéma à son API (format `format` d'Ollama, `response_format` d'OpenAI, annotations de Mistral). Quel que soit le fournisseur, le noyau normalise les chaînes vides en `null` puis valide la réponse avec Ajv.
Les modules de l'extension sont **copiés** puis adaptés, pas importés : l'extension reste autonome.
Le « thinking » d'Ollama est désactivé. Le schéma est envoyé à Gemini avec un repli sans schéma si l'API le refuse (l'extension avait retiré cette contrainte pour cette raison). Ollama est appelé en flux (`stream: true`) pour ne dépendre d'aucun délai d'inactivité, avec un délai maximal configurable par travail.

Les modèles « cloud » d'Ollama sont refusés : le serveur local les relaie à un service distant, alors que choisir Ollama doit garantir que l'image ne quitte pas les machines de l'utilisateur. Le nom (`-cloud`, `:cloud`) est contrôlé d'abord, puis `/api/show` (`remote_host`, `remote_model`), car un modèle relayé peut être renommé. En cas de doute, l'image n'est pas envoyée. Pour un traitement distant, on choisit explicitement un fournisseur cloud.

### D4. SQLite comme file d'attente et comme mémoire

Tables : `documents` (lot de pages), `pages` (image, empreinte SHA-256, URL d'origine), `jobs` (état, tentatives, erreur), `extractions` (proposition du modèle, immuable), `reviews` (version relue, auteur, date). Un seul processus traite la file, une page à la fois par défaut : les modèles locaux saturent la mémoire en parallèle.
Au démarrage, les travaux restés « en cours » repassent « en attente ».
*Alternative :* Redis/BullMQ — écarté, un service de plus pour un seul poste.

### D5. Les images restent des fichiers

La base garde le chemin et l'empreinte ; les images sont copiées dans `data/store/<empreinte>`. Deux soumissions de la même image partagent le fichier.

### D6. API HTTP sur 127.0.0.1, liste d'origines autorisées

Module `node:http`, JSON uniquement. Écoute sur la boucle locale ; une requête portant un en-tête `Origin` absent de la liste configurée est refusée (même logique qu'`OLLAMA_ORIGINS`, pour l'extension à venir).

### D7. Secrets dans l'environnement

Clés lues dans les variables d'environnement (`GEMINI_API_KEY`, etc.), éventuellement via un fichier `.env` ignoré par git. Jamais en base, jamais dans un journal ni dans un message d'erreur.

### D8. Évaluation hors ligne à partir du JSONL

La commande lit un JSONL de l'extension, tire un échantillon reproductible (graine), groupe les pages qui partagent un nom pour éviter les fuites, soumet les images et compare champ par champ après normalisation (casse, espaces, vide = `null`). Le rapport ne contient que des comptes, pas de valeurs.

### D9. Préparer l'hébergement sur NAS sans le réaliser

Quatre précautions, peu coûteuses maintenant et chères à rattraper :

- **Adresse d'écoute configurable, mais verrouillée** : tant que l'authentification n'existe pas, le service refuse de démarrer sur une adresse autre que la boucle locale. L'itération 2 lèvera ce verrou en même temps qu'elle ajoutera les comptes.
- **Auteur sur chaque écriture** : soumissions et relectures portent un identifiant d'auteur (valeur fixe `local` pour l'instant), pour que les comptes s'ajoutent sans migration des données.
- **Tout l'état sous un seul dossier** (`VISION_DATA`, par défaut `data/`) : base, images, rien ailleurs. Ce sera le volume Docker.
- **Aucune dépendance au poste** dans le noyau : pas d'Apple Vision, pas de chemin macOS. Un NAS n'a en général pas de GPU : les fournisseurs y seront distants (cloud, ou Ollama sur un Mac du réseau), ce que l'adresse configurable d'Ollama permet déjà.

Cible décidée pour l'itération 2 : image Docker sur un NAS, derrière le proxy inverse du NAS qui porte le HTTPS. Le service parle donc HTTP simple dans le conteneur ; l'authentification sera faite par l'application, le proxy ne filtrant pas les accès. Conséquences à traiter dans le design de l'itération 2, pas ici : écoute sur toutes les interfaces du conteneur (levée du verrou ci-dessus), nom public du proxy à faire accepter par le contrôle de l'en-tête `Host` (seuls les noms locaux passent aujourd'hui), confiance limitée aux en-têtes `X-Forwarded-*` du proxy, cookies `Secure`, limitation des tentatives de connexion, image multi-architecture (x86-64 et ARM selon le modèle de NAS).

*Alternative :* faire l'authentification dès maintenant — écarté : sans interface, elle ne protège rien d'utile, et son design (sessions, comptes, proxy HTTPS ou VPN) dépend de l'interface.

## Risks / Trade-offs

- [`node:sqlite` encore jeune] → les requêtes sur la base sont isolées dans `src/store/`, remplaçable par `better-sqlite3` ; le verrou du service (`src/api/lock.ts`) s'appuie aussi sur `node:sqlite` et serait à remplacer avec lui.
- [Divergence avec les fournisseurs de l'extension après copie] → acceptée ; le branchement de l'extension sur le service, prévu ensuite, supprimera le doublon.
- [Modèles locaux lents sur ce poste] → file d'attente, délai configurable, URL Ollama configurable vers une autre machine.
- [Données personnelles dans les jeux de test] → `data/` ignoré, tests sur données fictives, rapports sans valeurs.
- [Sortie structurée mal respectée par certains modèles] → validation systématique ; un échec de validation est un état d'erreur explicite, avec la réponse brute conservée.

## Open Questions

- Hébergement du dépôt git (aucun effet sur le code).
