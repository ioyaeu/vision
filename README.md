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
- `serve` écrit une ligne au début et une à la fin de chaque travail (numéro, fournisseur,
  modèle, durée ou code d'erreur), sans nom de page ni donnée.
- Une base créée par une version précédente est mise à niveau à l'ouverture.

## Interface web

`npm start` sert aussi l'interface de relecture à la racine : ouvrir `http://127.0.0.1:8377/`.
Ses fichiers sont dans `web/` (HTML, CSS et modules JavaScript, sans compilation) ; seuls
`web/index.html` et le contenu de `web/assets/` (css, js, json, svg, png, woff2) sont servis,
avec une politique de sécurité de contenu qui interdit scripts et styles en ligne et toute
ressource externe.

Trois écrans : la file des travaux (`#/travaux`), la soumission d'un dossier (`#/soumettre`) et
les réglages (`#/reglages`).

### Réglages

L'écran des réglages montre une carte par fournisseur :

- l'état de sa clé d'API (absente, de l'environnement, enregistrée avec ses quatre derniers
  caractères), un champ pour l'enregistrer et un bouton pour la supprimer ;
- « Tester la connexion », qui n'envoie aucune image et dit ce qui échoue (injoignable, clé
  refusée, quota) ;
- « Rafraîchir les modèles », qui relit les modèles réellement disponibles (Ollama : ceux
  installés et exécutés sur le serveur, les modèles relayés vers un service distant sont écartés).

Une clé enregistrée est chiffrée (AES-256-GCM) avant d'être écrite dans la base ; l'API ne la
rend jamais. La clé de chiffrement vient de `VISION_SECRET_KEY` ; à défaut elle est créée dans
`secret.key`, dans le dossier de données, lisible du seul propriétaire. Une clé définie dans
l'environnement (`GEMINI_API_KEY`…) prime sur la clé enregistrée. Si la clé de chiffrement est
perdue ou changée, les clés enregistrées sont signalées illisibles et sont à ressaisir.
Avec `secret.key` dans le même dossier que la base, le chiffrement protège une copie de la base
seule (sauvegarde, export), pas un accès complet au dossier : sur un serveur, donner
`VISION_SECRET_KEY` comme secret du conteneur.

Les montages nomment une combinaison de fournisseur, de modèles et d'options. À la soumission,
on choisit un montage ou, en détail, un fournisseur, puis « lecture directe » ou « double
passe » (lecteur, interprète, et l'option de transmettre aussi l'image à l'interprète). Chaque
modèle indique s'il est local ou distant, sa taille et la durée médiane mesurée sur ce poste.
Si le modèle par défaut n'est pas disponible, le premier modèle de vision de la liste est
proposé et l'écran le dit. Si la liste est indisponible, le nom du modèle se saisit librement.

À la soumission, chaque vignette porte une case à cocher : seules les pages cochées sont
envoyées (tout sélectionner, tout désélectionner, inverser, plage par Maj+clic). Les pages
déjà traitées, reconnues par l'empreinte de leur image, sont encadrées, décochées par défaut,
et renvoient vers leur travail.

## API

`http://127.0.0.1:8377`, en JSON sauf l'interface et les images.

| Méthode et chemin | Effet |
| --- | --- |
| `GET /`, `GET /assets/...` | interface web |
| `GET /profiles` | profils (identifiant, version, réglages, schéma, libellés des champs par langue) |
| `GET /providers` | fournisseurs ; `doublePassOf` nomme le fournisseur dont celui-ci est la double passe |
| `GET /providers/:id/models[?refresh=1]` | modèles disponibles, gardés en mémoire : `{"models": [...], "fetchedAt": ...}` ; pour `ollama-ocr` : `{"readers": [...], "interpreters": [...], "fetchedAt": ...}` |
| `GET /settings/providers` | par fournisseur : `id`, `local`, `defaultModel` et `key` (`source` : `"env"`, `"stored"` ou `null` ; `lastFour`, `updatedAt` ; `unreadable` si la clé enregistrée ne se déchiffre plus) |
| `PUT /settings/providers/:id/key` | enregistre la clé chiffrée : `{"key": "..."}` ; depuis le poste seulement |
| `DELETE /settings/providers/:id/key` | supprime la clé enregistrée ; depuis le poste seulement |
| `POST /settings/providers/:id/test` | test de connexion sans image : `{"ok": true}` ou `{"ok": false, "code": "unreachable"\|"auth"\|"quota"\|"provider", "message": ...}` |
| `GET /presets`, `POST /presets` | montages : `{"name", "provider", "model"?, "reader"?, "withImage"?}` ; nom unique, 100 caractères au plus |
| `PUT /presets/:id`, `DELETE /presets/:id` | modifie (ou renomme) et supprime un montage |
| `POST /documents` | soumet un document ; `name` et `reference` facultatifs |
| `GET /documents[?q=&limit=&offset=]` | documents, le plus récent d'abord : avancement, pages relues ; `total` avant pagination |
| `POST /documents/:id/pages` | ajoute des pages à la suite : `{"pages": [...]}` ; une image déjà dans le document rend son travail existant |
| `POST /pages/lookup` | `{"sha256": [...]}` (1000 au plus) : pages déjà connues par l'empreinte de leur image, sans donnée extraite |
| `GET /jobs` | résumé des travaux et `total` ; filtres `state`, `reviewed=true\|false`, `document=<id>`, `q=<texte>` ; `limit` (1 à 1000) et `offset` facultatifs |
| `GET /jobs/:id` | état, avancement, extraction, relectures, différence |
| `GET /jobs/:id/extraction` | proposition du modèle |
| `GET /jobs/:id/image` | image de la page, octets d'origine |
| `GET /jobs/:id/next?reviewed=false` | `{"id": ...}` : travail terminé non relu suivant (suite du document, puis le plus ancien ailleurs) ou `null` |
| `POST /jobs/:id/reviews` | enregistre une relecture : `{"data": ...}` |
| `POST /jobs/:id/cancel` | annule un travail en attente ou en cours |
| `POST /jobs/:id/retry` | relance un travail en erreur ou annulé |
| `GET /queue` | état de la file : pause, travail en cours, travaux restants, durée médiane par modèle |
| `POST /queue/pause`, `POST /queue/resume` | suspend ou reprend le traitement ; le travail en cours se termine, la pause survit au redémarrage |

`q` cherche dans le nom du document, sa référence et le nom de la page (pour `/documents` :
nom et référence), sans tenir compte de la casse. Le résumé d'un travail porte son profil, le
modèle demandé et le modèle utilisé, la durée de l'extraction, le nombre de relectures, le nom
et la référence de son document ; il ne contient aucune donnée extraite ou relue.

Soumission :

```json
{
  "profile": "ofpra-person",
  "provider": "ollama",
  "model": "nom-du-modele",
  "pages": [{ "name": "page1.png", "data": "<image en base64>", "sourceUrl": "https://..." }]
}
```

`provider`, `model`, `sourceUrl`, `name` et `reference` (200 caractères au plus) sont facultatifs.
Sans `name`, le document porte le nom de sa première page ; `submit` lui donne celui du dossier.
Un nom ne doit pas contenir de caractère de contrôle. Une requête entière est limitée à quatre
fois la taille maximale d'une image ; pour un gros dossier, utiliser `submit` ou envoyer les
pages par lots avec `POST /documents/:id/pages`.

Double passe : avec `"provider": "ollama-ocr"`, `reader` nomme le lecteur, `model` l'interprète,
et `"withImage": true` transmet aussi l'image à l'interprète. Le nom composé
`lecteur+interprète[+image]` dans `model` reste accepté ; c'est sous cette forme qu'un travail
est enregistré. En réponse, un travail en double passe garde `model` (nom composé) et porte en
plus `reader`, `interpreter` et `withImage`.

Une clé d'API n'est jamais rendue, ni écrite dans un journal, ni reprise dans une erreur. Une
liste de modèles indisponible répond `502` avec un code stable : `provider_unreachable`,
`provider_auth`, `provider_missing_key`, `provider_quota` ou `provider_error`.

Les erreurs ont la forme `{"error": {"code": "...", "message": "...", "details": ...}}`.

## Accès

Il n'y a pas encore d'authentification. En conséquence :

- le service n'écoute que sur la boucle locale et refuse de démarrer sur une autre adresse ;
- une requête portant un en-tête `Origin` est refusée, sauf si c'est l'origine du service
  lui-même (l'interface web) ou une origine listée dans `VISION_ORIGINS` (les outils en ligne
  de commande, qui n'en envoient pas, sont acceptés) ;
- une requête dont l'en-tête `Host` n'est pas local est refusée (protection contre le DNS rebinding) ;
- l'enregistrement et la suppression d'une clé d'API ne sont acceptés que d'un client de la
  boucle locale (réponse `403 local_only` sinon), règle qui restera quand l'écoute s'ouvrira.

Tout programme lancé sur le poste peut appeler l'API.

## Configuration

Variables d'environnement, ou fichier `.env` à la racine (modèle : `.env.example`).

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `VISION_DATA` | `data/` du dépôt | dossier de tout l'état |
| `VISION_PORT` | `8377` | port de l'API |
| `VISION_HOST` | `127.0.0.1` | adresse d'écoute (boucle locale seulement) |
| `VISION_ORIGINS` | aucune | autres origines navigateur autorisées, séparées par des virgules |
| `VISION_MAX_IMAGE_BYTES` | `31457280` (30 Mo) | taille maximale d'une image |
| `VISION_APPLE_OCR` | `tools/bin/apple-vision-ocr` | programme de lecture à la place d'Apple Vision |
| `OLLAMA_URL` | `http://localhost:11434` | serveur Ollama |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY` | | clés des fournisseurs distants ; elles priment sur celles enregistrées dans les réglages |
| `VISION_SECRET_KEY` | fichier `secret.key` du dossier de données | clé de chiffrement des clés d'API enregistrées : 32 octets en base64 ou en hexadécimal (`openssl rand -base64 32`) ; une valeur invalide empêche de démarrer |

## Où vont les données

Tout est sous `VISION_DATA` (`data/` par défaut). S'il n'existe pas, le dossier est créé lisible
du seul propriétaire (mode 700) ; les droits d'un dossier existant ne sont pas modifiés.

- `vision.sqlite` : documents, travaux, propositions des modèles, relectures, montages et clés d'API chiffrées ;
- `secret.key` : clé de chiffrement des clés d'API, créée au premier démarrage si `VISION_SECRET_KEY` n'est pas définie (mode 600) ;
- `store/` : copies des images, nommées par leur empreinte ;
- `serve.lock` : verrou du service en cours.

Git ignore `data/` et les fichiers `*.jsonl`. Un autre dossier de données placé dans le dépôt
ne serait pas ignoré.

Les documents contiennent des données personnelles. Avec Ollama sur ce poste, rien ne sort
de la machine : les modèles « cloud » d'Ollama sont refusés. Avec un fournisseur distant
(Gemini, OpenAI, Mistral), **l'image et la consigne
lui sont envoyées**. Avec `OLLAMA_URL` vers une autre machine, elles y sont envoyées.

Les clés d'API viennent de l'environnement ou, à défaut, des réglages, où elles sont chiffrées
dans la base : elles ne sont ni en clair sur le disque, ni dans les journaux, ni dans les réponses.

## Profils

Un profil est un dossier `profiles/<id>/` : `schema.json` (JSON Schema), `prompt.md`
(consigne) et `profile.json` (version, réglages). Un fichier facultatif `labels.json` donne les
libellés des champs par langue : `{"fr": {"<champ>": {"label": "...", "help": "..."}}, "en": {...}}`.
En ajouter un ne demande aucun code.
Un schéma invalide empêche le démarrage.

## Tester

```sh
npm test
npm run typecheck
```

Les tests n'utilisent que des données fictives et de faux serveurs locaux.

## Licence

MIT.
