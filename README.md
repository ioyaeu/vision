# vision

Service local qui extrait des données structurées d'images de documents. Un **profil**
(schéma JSON, consigne, réglages) décrit ce qu'il faut lire ; un **fournisseur**
(Ollama par défaut, Gemini, OpenAI ou Mistral) lit l'image ; le résultat est validé,
conservé, puis relu.

## Objectif et itérations

L'objectif est un **site privé auto-hébergé** (NAS, Docker), accessible à distance, avec
comptes et interface de relecture. Le noyau actuel s'utilise seul sur un poste.

1. **Noyau, API locale, évaluation** (itération en cours).
2. Interface web (relecture, fournisseurs et clés, éditeur de profils, comparaison et mesures), puis authentification et image Docker pour NAS derrière son proxy HTTPS.
3. Profil et connecteur WordPress.
4. Branchement de l'extension Chrome, positions Apple Vision, Geneanet, PDF en entrée.

Le détail est dans `openspec/changes/add-extraction-core/`.

## Installer

Node 25 ou plus, aucune compilation.

```sh
npm install
```

Pour le fournisseur par défaut, [Ollama](https://ollama.com) doit tourner (ici ou sur une
autre machine, voir `OLLAMA_URL`) avec un modèle de vision installé. Sans `--model`, c'est
`qwen3-vl:8b-instruct` qui est utilisé :

```sh
ollama pull qwen3-vl:8b-instruct
```

### Double passe

Le fournisseur `ollama-ocr` fait transcrire la page par un premier modèle, puis fait ranger la
transcription dans le schéma par un second. Le modèle demandé nomme le couple :

```sh
npm run vision -- submit <dossier> --profile ofpra-person \
  --provider ollama-ocr --model qwen3-vl:4b-instruct+bonsai-2:9b
```

C'est aussi le couple par défaut. Avec le suffixe `+image`, le second modèle reçoit la page en
plus de la transcription. La transcription est conservée dans la réponse brute de l'extraction.
Les deux modèles restent en mémoire 30 minutes après le dernier appel.

Sur macOS, la lecture peut aussi être faite par le framework Vision d'Apple, sans modèle Ollama :

```sh
npm run build:apple-vision          # une fois ; demande Xcode ou ses outils en ligne de commande
npm run vision -- submit <dossier> --profile ofpra-person \
  --provider ollama-ocr --model apple-vision+bonsai-2:9b
```

Il lit le français, le russe, l'allemand et l'italien. Il ne prend pas en charge le serbe : les
lettres propres au cyrillique serbe sont fausses et `đ` est lu `d`.

Les durées et la justesse mesurées par modèle sont dans [docs/mesures-modeles.md](docs/mesures-modeles.md).

## Lancer

```sh
npm start                                    # API locale et traitement de la file
npm run vision -- submit <dossier> --profile ofpra-person [--provider gemini] [--model <nom>]
npm run vision -- status                     # état de la file
npm run vision -- eval <fichier.jsonl> --provider ollama --model <nom> --sample 20 --seed 1
```

Avec `npm run`, les chemins relatifs partent de la racine du dépôt ; `node src/cli.ts`
les prend depuis le dossier courant.

- `eval` rend un rapport fait de comptes, de taux et de durées, sans valeur extraite. Les taux
  par champ portent sur les personnes appariées ; celles des pages en échec sont comptées dans
  `persons.notEvaluated`. Les durées moyenne, médiane, minimale et maximale portent sur les
  pages réussies. `--out` écrit le rapport dans un fichier ; `--timeout` fixe le délai par page.
- `submit` met en file les images PNG, JPEG et WebP du dossier (reconnues par leur contenu),
  une page par image, dans l'ordre des noms (`page2` avant `page10`). Les sous-dossiers et les
  fichiers cachés sont ignorés. Une image trop grosse annule toute la soumission.
- `submit` et `status` écrivent et lisent directement la base : ils marchent que le service
  tourne ou non. Seul `serve` traite la file.
- Un seul `serve` par dossier de données : un second refuse de démarrer.
- Après un arrêt, le travail qui était en cours repasse en attente au redémarrage.

## API

`http://127.0.0.1:8377`, JSON uniquement.

| Méthode et chemin | Effet |
| --- | --- |
| `GET /profiles` | profils (identifiant, version, réglages, schéma) |
| `GET /providers` | fournisseurs |
| `POST /documents` | soumet un document |
| `GET /jobs[?state=pending\|running\|done\|error\|cancelled]` | résumé des travaux ; `limit` (1 à 1000) et `offset` facultatifs |
| `GET /jobs/:id` | état, avancement, extraction, relectures, différence |
| `GET /jobs/:id/extraction` | proposition du modèle |
| `POST /jobs/:id/reviews` | enregistre une relecture : `{"data": ...}` |
| `POST /jobs/:id/cancel` | annule un travail en attente ou en cours |
| `POST /jobs/:id/retry` | relance un travail en erreur ou annulé |

Soumission :

```json
{
  "profile": "ofpra-person",
  "provider": "ollama",
  "model": "nom-du-modele",
  "pages": [{ "name": "page1.png", "data": "<image en base64>", "sourceUrl": "https://..." }]
}
```

`provider`, `model` et `sourceUrl` sont facultatifs. Un nom de page ne doit pas contenir de
caractère de contrôle. Une requête entière est limitée à quatre
fois la taille maximale d'une image ; pour un gros dossier, utiliser `submit`.

Les erreurs ont la forme `{"error": {"code": "...", "message": "...", "details": ...}}`.

## Accès

Il n'y a pas encore d'authentification. En conséquence :

- le service n'écoute que sur la boucle locale et refuse de démarrer sur une autre adresse ;
- une requête portant un en-tête `Origin` absent de `VISION_ORIGINS` est refusée (les outils
  en ligne de commande, qui n'en envoient pas, sont acceptés) ;
- une requête dont l'en-tête `Host` n'est pas local est refusée (protection contre le DNS rebinding).

Tout programme lancé sur le poste peut appeler l'API.

## Configuration

Variables d'environnement, ou fichier `.env` à la racine (modèle : `.env.example`).

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `VISION_DATA` | `data/` du dépôt | dossier de tout l'état |
| `VISION_PORT` | `8377` | port de l'API |
| `VISION_HOST` | `127.0.0.1` | adresse d'écoute (boucle locale seulement) |
| `VISION_ORIGINS` | aucune | origines navigateur autorisées, séparées par des virgules |
| `VISION_MAX_IMAGE_BYTES` | `31457280` (30 Mo) | taille maximale d'une image |
| `VISION_APPLE_OCR` | `tools/bin/apple-vision-ocr` | programme de lecture à la place d'Apple Vision |
| `OLLAMA_URL` | `http://localhost:11434` | serveur Ollama |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY` | | clés des fournisseurs distants |

## Où vont les données

Tout est sous `VISION_DATA` (`data/` par défaut). S'il n'existe pas, le dossier est créé lisible
du seul propriétaire (mode 700) ; les droits d'un dossier existant ne sont pas modifiés.

- `vision.sqlite` : documents, travaux, propositions des modèles et relectures ;
- `store/` : copies des images, nommées par leur empreinte ;
- `serve.lock` : verrou du service en cours.

Git ignore `data/` et les fichiers `*.jsonl`. Un autre dossier de données placé dans le dépôt
ne serait pas ignoré.

Les documents contiennent des données personnelles. Avec Ollama sur ce poste, rien ne sort
de la machine : les modèles « cloud » d'Ollama sont refusés. Avec un fournisseur distant
(Gemini, OpenAI, Mistral), **l'image et la consigne
lui sont envoyées**. Avec `OLLAMA_URL` vers une autre machine, elles y sont envoyées.

Les clés d'API ne viennent que de l'environnement : elles ne sont ni en base, ni dans les
journaux, ni dans les réponses.

## Profils

Un profil est un dossier `profiles/<id>/` : `schema.json` (JSON Schema), `prompt.md`
(consigne) et `profile.json` (version, réglages). En ajouter un ne demande aucun code.
Un schéma invalide empêche le démarrage.

## Tester

```sh
npm test
npm run typecheck
```

Les tests n'utilisent que des données fictives et de faux serveurs locaux.

## Licence

MIT.
