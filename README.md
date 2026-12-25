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
autre machine, voir `VISION_OLLAMA_URL`) avec un modèle de vision installé. Sans `--model`, c'est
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

#### Lecteur Screen AI (facultatif, macOS)

La lecture peut aussi être faite par la bibliothèque d'OCR « Screen AI » que Chrome télécharge
pour ses propres besoins. macOS seulement pour l'instant ; Linux à venir.

1. Dans Chrome, ouvrir `chrome://components`, chercher « Screen AI » et cliquer sur « Rechercher
   des mises à jour » : s'il n'est pas là, Chrome le récupère.
2. Compiler le petit programme qui la charge, puis nommer le lecteur `screen-ai` :

```sh
npm run build:screen-ai             # une fois ; demande Xcode ou ses outils en ligne de commande
npm run vision -- submit <dossier> --profile ofpra-person \
  --provider ollama-ocr --model screen-ai+bonsai-2:9b
```

Chrome peut retirer un composant dont il ne se sert plus, et une mise à jour peut en changer la
structure. Pour ne pas en dépendre, gardez-en une copie locale :

```sh
npm run screen-ai:copy              # copie la version la plus haute dans vendor/screen-ai/<version>/
npm run screen-ai:copy -- --force   # recopie une version déjà présente
npm run screen-ai:copy -- <dossier> # depuis un autre dossier que le profil de Chrome
```

La commande affiche la version et la taille copiées ; une version déjà copiée n'est pas remplacée
sans `--force`, et une version copiée reste stable quoi que fasse Chrome ensuite. La copie reste
sur ce poste : `vendor/` n'est pas suivi par git, et ces fichiers ne doivent pas être redistribués.

Le composant est cherché, dans cet ordre : dans le dossier donné par `VISION_SCREEN_AI_DIR` ; dans
la copie locale `vendor/screen-ai/` (version la plus haute) ; dans
`~/Library/Application Support/Google/Chrome/screen_ai/` (version la plus haute). L'interface
propose `screen-ai` parmi les lecteurs quand le programme est compilé et le composant présent,
copie locale comprise.

La bibliothèque et ses modèles appartiennent à Google. Ils ne sont pas distribués avec ce
projet, dont le dépôt n'en contient aucun fichier : le programme les charge depuis votre copie
locale ou là où Chrome les a mis. Leur usage hors de Chrome n'est couvert par aucune licence
publiée connue : à chacun d'en juger.
Ses mesures, à côté de celles des autres lecteurs, sont dans
[docs/mesures-modeles.md](docs/mesures-modeles.md).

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
  Pour un fournisseur distant, `eval` lit la clé dans la variable `VISION_…_API_KEY` : il n'ouvre
  pas la base et n'emploie donc pas une clé enregistrée dans les réglages.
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

La file affiche d'abord les 100 travaux les plus récents ; la suite se charge d'elle-même quand
la fin de la liste approche (un bouton « Afficher 100 de plus » reste là pour le clavier), et le
total est toujours indiqué. Tant qu'un travail attend ou tourne, seule la partie récente est
relue toutes les 5 secondes : le défilement et les cases cochées ne bougent pas. Supprimer se
fait par une corbeille discrète ; le rouge est réservé au bouton final de la confirmation.

Relecture d'une page (`#/travaux/<id>`) :

| Action | Raccourci |
| --- | --- |
| Enregistrer la relecture et rester sur la page | Ctrl/⌘ + Entrée, ou Ctrl/⌘ + S |
| Enregistrer puis passer à la page suivante à relire | Maj + Ctrl/⌘ + Entrée |
| Page précédente, page suivante | Alt + flèche gauche, Alt + flèche droite |
| Zoom de l'image (hors d'un champ) | `+` et `-` |

Enregistrer sans rien modifier valide la proposition telle quelle. Quitter la page, changer de
page ou changer d'essai affiché avec une saisie non enregistrée demande confirmation.

### Essais : relancer avec un autre modèle et comparer

Une page peut porter plusieurs **essais** d'extraction : relancer n'efface rien. Chaque essai a
sa cible (fournisseur et modèle, ou lecteur, interprète et image), son état, ses erreurs, sa
proposition, sa durée et sa date. Un essai par page est **retenu** : c'est lui que montrent la
file et l'écran de relecture, et la relecture part de lui. Les relectures, elles, sont
rattachées à la page : elles servent de référence à tous ses essais.

- « Relancer avec un autre modèle » (écran de relecture), « Relancer » sur un document ou sur la
  sélection (documents et pages cochés dans la file) : une boîte propose le même sélecteur qu'à
  la soumission, pré-rempli avec la cible de l'essai retenu ; passer d'un fournisseur local à un
  distant y affiche le même avertissement.
- Un essai qui se termine devient l'essai retenu, **sauf si la page est déjà relue** : la
  relecture a été faite à partir de l'essai retenu, c'est alors à vous de choisir (« Retenir »).
  Enregistrer une relecture depuis un autre essai le retient d'abord.
- « Voir » affiche la proposition d'un autre essai ; « Supprimer » efface un essai non concluant
  (le dernier essai d'une page ne se supprime pas : on supprime alors la page).
- « Comparer les essais » : un tableau par champ et par fiche, une colonne par essai terminé et
  une pour la dernière relecture. Face à une relecture, chaque valeur porte un signe : `=`
  identique, `≈` même valeur écrite autrement (casse, espaces, accents), `≠` différente, `−`
  manquante, `+` en trop.
- Le contexte de la page précédente transmis à un essai reste celui de la page précédente : sa
  relecture si elle existe, sinon son essai retenu.

Un document dont le profil déclare un assemblage porte, dans la file, un lien « Blocs assemblés »
(`#/documents/<id>/blocs`) : la liste de ses blocs, les incertains d'abord avec leur motif. Pour
chaque bloc, le texte lu, où un repère devant chaque passage ouvre la page dont il vient, et à
côté chaque transformation avec son état (pas encore faite, en attente, en cours, à jour, périmée,
en erreur), un bouton pour la lancer, la refaire ou l'annuler, et la mention « texte reconstruit ».
L'écran exporte les blocs en texte et en JSON. Voir « Assemblage et transformations ».

### Réglages

L'écran des réglages montre une carte par fournisseur :

- l'état de sa clé d'API (aucune, enregistrée ici, de l'environnement avec le nom de sa variable ;
  les quatre derniers caractères de la clé employée), un champ pour l'enregistrer et un bouton pour la supprimer ;
- « Tester la connexion », qui n'envoie aucune image et dit ce qui échoue (injoignable, clé
  refusée, quota) ;
- « Rafraîchir les modèles », qui relit les modèles réellement disponibles (Ollama : ceux
  installés et exécutés sur le serveur, les modèles relayés vers un service distant sont écartés).

Une clé enregistrée est chiffrée (AES-256-GCM) avant d'être écrite dans la base ; l'API ne la
rend jamais. La clé de chiffrement vient de `VISION_SECRET_KEY` ; à défaut elle est créée dans
`secret.key`, dans le dossier de données, lisible du seul propriétaire. La clé enregistrée
dans les réglages prime. À défaut, le service lit la variable dédiée à vision
(`VISION_GEMINI_API_KEY`, `VISION_OPENAI_API_KEY`, `VISION_MISTRAL_API_KEY`). Il ne ramasse pas
les clés qui traînent : aucune autre variable du poste n'est lue, même si elle porte le nom
habituel du fournisseur. Si la clé de chiffrement est
perdue ou changée, les clés enregistrées sont signalées illisibles : elles sont à ressaisir ou à
supprimer, et la variable d'environnement ne sert pas tant qu'une clé illisible est en place.
Avec `secret.key` dans le même dossier que la base, le chiffrement protège une copie de la base
seule (sauvegarde, export), pas un accès complet au dossier : sur un serveur, donner
`VISION_SECRET_KEY` comme secret du conteneur.

Les montages nomment une combinaison de fournisseur, de modèles et d'options. À la soumission,
on choisit un montage ou, en détail, un fournisseur, puis « lecture directe » ou « double
passe » (lecteur, interprète, et l'option de transmettre aussi l'image à l'interprète). Chaque
modèle indique s'il est local ou distant, sa taille et la durée médiane mesurée sur ce poste.
Si le modèle par défaut n'est pas disponible, un remplaçant est proposé et l'écran le dit : un
modèle de la même famille (même nom avant « : »), sinon un modèle de vision dont le nom ou la
famille évoque la lecture de documents (`vl`, `vision`, `ocr`), sinon le premier de la liste ;
à égalité, le plus petit. Si la liste est indisponible, le nom du modèle se saisit librement.

À la soumission, chaque vignette porte une case à cocher : seules les pages cochées sont
envoyées (tout sélectionner, tout désélectionner, inverser, plage par Maj+clic). Les pages
déjà traitées, reconnues par l'empreinte de leur image, sont encadrées, décochées par défaut,
et renvoient vers leur travail.

### Préparer les images : rotation et cadre

Moins de pixels inutiles, c'est une lecture plus rapide par le modèle. Chaque page peut être
tournée par quarts de tour et recadrée **avant l'envoi** :

- un clic sur une vignette (ou Entrée) ouvre la page en grand : quarts de tour, cadre à tirer
  par ses poignées ou à déplacer aux flèches du clavier (avec Maj : à grands pas), « Détecter
  la page », « Réinitialiser », page précédente et suivante ;
- « Appliquer ce cadre à toutes les pages » et « Appliquer cette rotation à toutes les pages »
  traitent une série de captures identiques ; chaque page reste modifiable ;
- « Détecter la page sur chaque image » propose un cadre pour tout le dossier, avec avancement
  et annulation ; une page sans cadre sûr reste entière ;
- la vignette dit ce qui est fait (« Recadrée : 41 % gardés », « Tournée de 90° »).

Le cadre vise la feuille, pas le bloc de texte, avec une marge de sécurité : c'est une
proposition, jamais imposée. La préparation est une donnée (rotation, cadre en fractions de
l'image tournée) : **l'image d'origine et son empreinte ne changent jamais**. Le service
prépare l'image au moment de l'envoyer au modèle, avec `sharp`, qui n'est chargé que si une
page a une préparation ; sans lui, un travail préparé échoue avec un message qui le dit, et les
pages sans préparation partent comme avant.

À la relecture, le même outil montre l'originale avec son cadre ; la rotation et le cadre
changés sont mémorisés, sans rien relancer. « Voir l'image envoyée au modèle » bascule sur
l'image préparée. Chaque extraction garde la préparation avec laquelle elle a été faite : si
elle a changé depuis, un bandeau le dit.

## API

`http://127.0.0.1:8377`, en JSON sauf l'interface et les images.

| Méthode et chemin | Effet |
| --- | --- |
| `GET /`, `GET /assets/...` | interface web |
| `GET /profiles` | profils (identifiant, version, réglages dont `context` et `textField`, schéma, libellés des champs par langue ; `assembly` et `transforms` quand le profil en déclare, sans leur consigne) |
| `GET /providers` | fournisseurs ; `doublePassOf` nomme le fournisseur dont celui-ci est la double passe |
| `GET /providers/:id/models[?refresh=1]` | modèles disponibles, gardés en mémoire : `{"models": [...], "fetchedAt": ...}` ; pour `ollama-ocr` : `{"readers": [...], "interpreters": [...], "fetchedAt": ...}` |
| `GET /settings/providers` | par fournisseur : `id`, `local`, `defaultModel` et `key` (`source` : `"env"`, `"stored"` ou `null` ; `lastFour`, `updatedAt` ; `unreadable` si la clé enregistrée ne se déchiffre plus) |
| `PUT /settings/providers/:id/key` | enregistre la clé chiffrée : `{"key": "..."}` ; depuis le poste seulement |
| `DELETE /settings/providers/:id/key` | supprime la clé enregistrée ; depuis le poste seulement |
| `POST /settings/providers/:id/test` | test de connexion sans image : `{"ok": true}` ou `{"ok": false, "code": "unreachable"\|"auth"\|"quota"\|"provider", "message": ...}` |
| `GET /presets`, `POST /presets` | montages : `{"name", "provider", "model"?, "reader"?, "withImage"?}` ; nom unique, 100 caractères au plus |
| `PUT /presets/:id`, `DELETE /presets/:id` | modifie (ou renomme) et supprime un montage |
| `POST /documents` | soumet un document ; `name` et `reference` facultatifs ; chaque page peut porter `preparation` |
| `GET /documents[?q=&limit=&offset=]` | documents, le plus récent d'abord : avancement, pages relues ; `total` avant pagination |
| `GET /documents/:id` | un document, avec `counts` : ce que sa suppression emporterait (`pages`, `extractions`, `reviews`), sans aucune donnée |
| `DELETE /documents/:id[?reviews=delete]` | supprime définitivement le document : pages, travaux, erreurs, propositions, relectures et images ; rend `{"deleted": {"documents", "pages", "extractions", "reviews"}}` |
| `POST /documents/delete[?reviews=delete]` | suppression groupée, tout ou rien : `{"ids": [...]}` (500 au plus) ; rend `{"deleted": {...}, "documents": [{"id", "deleted": {...}}]}` |
| `POST /documents/:id/pages` | ajoute des pages à la suite : `{"pages": [...]}` ; une image déjà dans le document rend son travail existant (et garde sa préparation) |
| `GET /documents/:id/blocks` | blocs assemblés du document, recalculés à chaque appel : `blocks` (identifiant, titre, texte, `sha256`, `parts` avec la page de provenance, `uncertain` avec le motif et la page en cause, `transforms` avec leur état) et `transforms` (celles que déclare le profil) ; `404 no_assembly` si le profil ne déclare pas d'assemblage |
| `GET /documents/:id/blocks.txt`, `GET /documents/:id/blocks.json` | export des blocs : texte lu et transformations qui ont un résultat, chacune marquée comme reconstruction, et comme périmée ou tirée d'un bloc incertain quand c'est le cas |
| `POST /documents/:id/blocks/:blockId/transforms/:transformId` | met en file la transformation du bloc ; corps facultatif `{"provider"?, "model"?}` ; `202`, `409 conflict` si elle attend ou tourne déjà, `409 empty_block` si le bloc n'a pas de texte, `400 unsupported_provider` si le fournisseur ne transforme pas de texte |
| `POST /documents/:id/blocks/:blockId/transforms/:transformId/cancel` | annule une transformation en attente ou en cours |
| `POST /pages/lookup` | `{"sha256": [...]}` (1000 au plus) : pages déjà connues par l'empreinte de leur image, sans donnée extraite |
| `GET /jobs` | résumé des travaux et `total` ; filtres `state`, `reviewed=true\|false`, `document=<id>`, `q=<texte>` ; `limit` (1 à 1000) et `offset` facultatifs |
| `GET /jobs/:id` | la page et son essai retenu : état, avancement, extraction, relectures, différence ; `attempts` : résumé de tous ses essais, sans données (identifiant, cible, état, erreurs, durée, date, `retained`) ; `retainedAttemptId` ; `preparation` de la page et, dans `extraction`, celle avec laquelle elle a été lue et `context`, la provenance du contexte de la page précédente (`{"data": "review" \| "extraction" \| null, "tail": "review" \| "extraction" \| "transcription" \| null}`, sans aucune donnée) |
| `DELETE /jobs/:id[?reviews=delete]` | supprime définitivement une seule page ; les suivantes remontent d'un rang, un document vidé de sa dernière page est supprimé ; même réponse que pour un document |
| `GET /jobs/:id/extraction` | proposition du modèle |
| `GET /jobs/:id/image[?prepared=1]` | image de la page, octets d'origine ; avec `prepared=1`, l'image tournée et recadrée telle qu'elle part au modèle |
| `PUT /jobs/:id/preparation` | remplace la préparation : `{"rotation"?: 0\|90\|180\|270, "crop"?: {"x", "y", "width", "height"} \| null}` ; rend le travail, ne relance rien |
| `POST /images/detect` | cadre de la feuille : `{"data": "<base64>"}` ou `{"jobId": ...}`, `rotation` facultative ; rend `{"box": {...}, "confidence": 0..1}` ou `{"box": null}` si rien n'est sûr |
| `GET /jobs/:id/next?reviewed=false` | `{"id": ...}` : travail terminé non relu suivant (suite du document, puis le plus ancien ailleurs) ou `null` |
| `POST /jobs/:id/reviews` | enregistre une relecture : `{"data": ...}` |
| `POST /jobs/:id/cancel` | annule les essais en attente ou en cours de la page |
| `POST /jobs/:id/retry` | relance l'essai retenu, s'il est en erreur ou annulé |
| `POST /jobs/:id/attempts` | relance la page : ajoute un essai en attente. `{"provider"?, "model"?, "reader"?, "withImage"?}` ou `{"preset": <id de montage>}`, validés comme à la soumission ; sans rien, la cible de l'essai retenu ; sans `provider`, celui de l'essai retenu. `201 {"attempts": [{"jobId", "attemptId"}]}` |
| `POST /documents/:id/attempts` | même corps : un essai pour chaque page du document |
| `POST /attempts` | même corps plus `"jobIds": [...]` (1 à 500) : un essai par page citée ; tout ou rien, `404` avec `details.missing` si un travail est inconnu |
| `GET /jobs/:id/attempts/:attemptId` | un essai, avec ses erreurs et sa proposition complète |
| `PUT /jobs/:id/retained` | `{"attemptId": ...}` : désigne l'essai retenu (un essai terminé, sinon `409`) ; rend le travail |
| `DELETE /jobs/:id/attempts/:attemptId` | supprime définitivement un essai, sa proposition et ses erreurs ; `409 last_attempt` pour le dernier essai d'une page ; si l'essai était retenu, le plus récent essai terminé le devient. `{"retainedAttemptId": ...}` |
| `POST /jobs/:id/attempts/:attemptId/cancel`, `…/retry` | annule un essai en attente ou en cours ; relance un essai en erreur ou annulé |
| `GET /jobs/:id/compare` | `fields`, `attempts` (essais terminés), `review` (auteur et date de la dernière relecture, ou `null`) et `persons` : pour chaque fiche, les valeurs de la relecture et, par essai, `{present, values, statuses}` ; `statuses` n'existe que face à une relecture : `same`, `form`, `different`, `missing`, `extra`, `both_empty` |
| `GET /queue` | état de la file : pause, essai en cours (`current`), essais restants, durée médiane par modèle ; `transforms` (en attente, en cours) quand des transformations de blocs sont en file |
| `POST /queue/pause`, `POST /queue/resume` | suspend ou reprend le traitement ; le travail en cours se termine, la pause survit au redémarrage |

`q` cherche dans le nom du document, sa référence et le nom de la page (pour `/documents` :
nom et référence), sans tenir compte de la casse. Le résumé d'un travail porte son profil, le
modèle demandé et le modèle utilisé (ceux de l'essai retenu), la durée de l'extraction, le nombre
de relectures, le nom et la référence de son document, le nombre d'essais (`attemptCount`) et,
quand une relance n'a pas encore abouti, `activeAttempt` (identifiant, état, cible) ; il ne
contient aucune donnée extraite ou relue. `tries` compte les prises de l'essai retenu par la
file. Le filtre `state` porte sur l'essai retenu ; `pending` et `running` trouvent aussi les
pages dont un autre essai attend ou tourne.

Un travail est une page à extraire : son identifiant ne change jamais, quel que soit le nombre
d'essais. Le premier essai d'une page porte le même identifiant que son travail ; les essais
suivants prennent les identifiants libres de la même suite, jamais réattribués.

### Suppression

La suppression est définitive : il n'y a ni corbeille ni annulation. Un identifiant inconnu rend
`404` (pour la suppression groupée, `details.missing` liste les inconnus, et rien n'est supprimé).

Garde-fou contre la perte de travail : si ce qui est visé porte au moins une relecture, la
suppression est refusée par `409 has_reviews`, avec le nombre de relectures
(`details.reviews`, et `details.documents` par document) ; rien n'est supprimé. Pour supprimer
aussi les relectures, la requête doit le dire : `?reviews=delete`. L'interface annonce avant de
confirmer le nombre de documents, de pages, de propositions et de relectures, et exige une case
à cocher de plus s'il y a des relectures.

Un travail en cours sur une page supprimée est d'abord interrompu, comme une annulation ; ses
travaux en attente quittent la file. L'image d'une page n'est effacée du disque que si plus
aucune page, d'aucun document, ne la référence, avec ses images préparées en cache ; un fichier
qui n'a pas pu être effacé est ramassé au démarrage suivant du service. Un identifiant supprimé
n'est jamais réattribué.

Une proposition reste immuable : la base refuse tout `UPDATE` et tout `DELETE` direct sur
`extractions`. Seule la suppression d'un document ou d'une page l'efface, pour les travaux
qu'elle déclare dans la table `deletions` le temps de sa transaction.

Les transformations de blocs d'un document supprimé partent avec lui, et celle qui est en cours
pour lui est interrompue. La suppression d'une page recompose les blocs du document : les
transformations en attente ou en cours pour ce document sont abandonnées, et un résultat gardé
dont le bloc n'a plus le même texte est signalé périmé.

Soumission :

```json
{
  "profile": "ofpra-person",
  "provider": "ollama",
  "model": "nom-du-modele",
  "pages": [{
    "name": "page1.png", "data": "<image en base64>", "sourceUrl": "https://...",
    "preparation": { "rotation": 90, "crop": { "x": 0.28, "y": 0.02, "width": 0.44, "height": 0.9 } }
  }]
}
```

`preparation` est facultative : `rotation` (0, 90, 180 ou 270, sens des aiguilles d'une montre)
puis `crop`, en fractions (0 à 1) de l'image déjà tournée, origine en haut à gauche. Tout autre
champ ou valeur hors bornes refuse la soumission entière. Le cadre de l'image entière est rendu
`null`. Une préparation impossible répond `503 image_unavailable` (`sharp` absent) ou
`422 image_unreadable`.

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
| `VISION_SCREEN_AI_DIR` | copie locale `vendor/screen-ai/`, sinon profil de Chrome (`~/Library/Application Support/Google/Chrome/screen_ai/`), version la plus haute | dossier du composant Screen AI |
| `VISION_SCREEN_AI_OCR` | `tools/bin/screen-ai-ocr` | programme de lecture à la place de Screen AI |
| `VISION_OLLAMA_URL` | `http://localhost:11434` | serveur Ollama ; seule cette variable est lue, pas une adresse Ollama définie ailleurs sur le poste |
| `VISION_GEMINI_API_KEY`, `VISION_OPENAI_API_KEY`, `VISION_MISTRAL_API_KEY` | | clés des fournisseurs distants, employées seulement si aucune clé n'est enregistrée dans les réglages ; les variables sans le préfixe `VISION_` sont ignorées |
| `VISION_SECRET_KEY` | fichier `secret.key` du dossier de données | clé de chiffrement des clés d'API enregistrées : 32 octets en base64 ou en hexadécimal (`openssl rand -base64 32`) ; une valeur invalide empêche de démarrer |

## Où vont les données

Tout est sous `VISION_DATA` (`data/` par défaut). S'il n'existe pas, le dossier est créé lisible
du seul propriétaire (mode 700) ; les droits d'un dossier existant ne sont pas modifiés.

- `vision.sqlite` : documents, travaux, essais, propositions des modèles, relectures, montages et clés d'API chiffrées ;
- `vision-avant-essais.sqlite` : copie complète de la base, faite une fois, juste avant sa conversion aux
  essais multiples (voir ci-dessous) ; elle contient les mêmes données personnelles et peut être
  supprimée une fois la nouvelle version éprouvée ;
- `secret.key` : clé de chiffrement des clés d'API, créée au premier démarrage si `VISION_SECRET_KEY` n'est pas définie (mode 600) ;
- `store/` : copies des images d'origine, nommées par leur empreinte, jamais modifiées ;
- `prepared/` : images tournées et recadrées, gardées pour ne pas les recalculer (nom : empreinte
  de l'originale et préparation) ; ce dossier peut être supprimé, il se reconstitue ;
- `serve.lock` : verrou du service en cours.

À la première ouverture par cette version, une base antérieure est convertie : chaque travail
devient le premier essai, retenu, de sa page, sous le même identifiant (les liens
`#/travaux/<id>` restent valables) ; les propositions ne sont ni recopiées ni modifiées, les
relectures sont rattachées à la page. La conversion se fait en une transaction, vérifiée avant
d'être validée (comptes, relectures identiques, rattachements) : au moindre écart elle est
refusée et la base reste telle quelle.

Git ignore `data/`, `vendor/` (copie locale de Screen AI) et les fichiers `*.jsonl`. Un autre dossier de données placé dans le dépôt
ne serait pas ignoré.

Les documents contiennent des données personnelles. Avec Ollama sur ce poste, rien ne sort
de la machine : les modèles « cloud » d'Ollama sont refusés. Avec un fournisseur distant
(Gemini, OpenAI, Mistral), **l'image et la consigne
lui sont envoyées**. Avec `VISION_OLLAMA_URL` vers une autre machine, elles y sont envoyées ;
sans cette variable, le service ne s'adresse qu'à l'Ollama du poste (`http://localhost:11434`).

Les clés d'API viennent des réglages, où elles sont chiffrées dans la base, ou, à défaut, des
variables `VISION_…_API_KEY` : elles ne sont ni en clair sur le disque, ni dans les journaux, ni dans les réponses.

## Profils

Un profil est un dossier `profiles/<id>/` : `schema.json` (JSON Schema), `prompt.md`
(consigne) et `profile.json` (version, réglages). Un fichier facultatif `labels.json` donne les
libellés des champs par langue : `{"fr": {"<champ>": {"label": "...", "help": "..."}}, "en": {...}}`.
En ajouter un ne demande aucun code.
Un schéma, une consigne ou un réglage invalide empêche le démarrage, avec une erreur qui nomme le profil.

### Variables de consigne

`prompt.md` peut employer trois variables. `{{nom}}` insère la valeur en JSON (un texte arrive donc
entre guillemets, sauts de ligne échappés) ; `{{#nom}} … {{/nom}}` délimite une section retirée
quand la variable est vide. Les sections ne s'imbriquent pas. Une valeur insérée n'est jamais relue
comme gabarit : des accolades venues d'un document ne déclenchent rien.

| Variable | Contenu |
| --- | --- |
| `existing` | éléments déjà indexés pour la page ; reconnue par le gabarit, mais le service ne la renseigne pas aujourd'hui (section toujours retirée) |
| `previous` | données de la page précédente du document : sa dernière relecture quand elle existe, sinon la proposition du modèle |
| `previous_tail` | fin du texte de la page précédente (300 caractères par défaut), espaces de fin retirés, sans couper un caractère |

Le texte de `previous_tail` vient du champ désigné par `textField` (dans une liste, celui du dernier
élément où il n'est pas vide), lu dans la relecture quand elle existe, sinon dans la proposition ; à
défaut, de la transcription gardée par la double passe. Rien de disponible : la section disparaît.
`previous_tail` ne dépend pas de `previous` : elle reste disponible quand les données précédentes
sont vides. Une page précédente sans extraction (en erreur, annulée, pas encore traitée) ne donne
ni l'une ni l'autre, comme la première page. En double passe, ce contexte part à l'interprète ; le
lecteur ne reçoit que l'image. L'évaluation (`vision eval`) traite des pages isolées, sans contexte.

Chaque extraction garde la provenance de son contexte (`extraction.context` dans `GET /jobs/:id`),
jamais son contenu ; seul ce que la consigne emploie y figure.

### Réglages (`profile.json`)

```json
{
  "version": "1.0.0",
  "settings": {
    "provider": "ollama",
    "timeoutMs": 900000,
    "textField": "text",
    "context": { "previous": true, "tailChars": 300 }
  }
}
```

| Réglage | Effet |
| --- | --- |
| `provider`, `model`, `timeoutMs` | fournisseur, modèle et délai par défaut du profil |
| `textField` | nom d'un champ de type texte du schéma, source de `previous_tail` ; un champ inconnu ou non textuel empêche le démarrage |
| `context.previous` | `true` par défaut ; `false` ne joint ni `previous` ni `previous_tail` |
| `context.tailChars` | longueur de `previous_tail`, entier de 0 à 2000, 300 par défaut ; 0 la désactive |

### Assemblage et transformations

Un texte suivi ne s'arrête pas aux bords des pages. Un profil qui déclare `assembly` reçoit, pour
chacun de ses documents, des **blocs** : les segments des pages successives réunis en textes entiers.

```json
{
  "version": "1.0.0",
  "settings": { "textField": "text", "context": { "previous": true, "tailChars": 300 } },
  "assembly": { "textField": "text", "continuesField": "continues_previous", "keyFields": ["number", "date"] },
  "transforms": [
    { "id": "old-orthography", "label": { "fr": "Orthographe d'avant la réforme", "en": "Pre-reform orthography" }, "prompt": "old-orthography.md" }
  ]
}
```

| Règle | Effet |
| --- | --- |
| `assembly.textField` | champ de texte du schéma qui porte le texte d'un segment |
| `assembly.continuesField` | champ booléen du schéma : vrai sur le premier segment d'une page qui poursuit la page précédente |
| `assembly.keyFields` | champs du schéma qui font l'en-tête d'un segment ; leurs valeurs non vides donnent le titre du bloc |
| `assembly.joiner` | ce qui sépare deux pages dans le texte assemblé, une espace par défaut (8 caractères au plus) |
| `transforms[]` | `id`, `label` par langue (`fr` requis), `prompt` (fichier `.md` du dossier du profil), `provider` et `model` facultatifs |

Un champ absent du schéma, ou du mauvais type, empêche le démarrage avec une erreur qui nomme le
profil. Un profil sans `assembly` n'a pas de blocs.

**Comment les blocs sont faits.** Les pages sont prises dans l'ordre, chacune avec sa dernière
relecture quand elle existe, sinon la proposition de son essai retenu. Une page dont l'essai retenu
est en erreur ou annulé compte comme manquante ; une relance en attente ou en cours à côté d'un
essai retenu terminé ne change rien tant qu'elle n'a pas abouti. Le premier segment d'une page déclaré
« suite » prolonge le dernier bloc de la page précédente ; tout autre segment ouvre un bloc. Le
modèle ne rend que ce booléen : l'identifiant d'un bloc est attribué par le service, d'après la
page et le rang du segment qui l'ouvre (`p3-s2` : deuxième segment de la troisième page). Rien
n'est enregistré : corriger une page à la relecture, ou retenir un autre essai d'une page non
relue, corrige le bloc à la demande suivante.

Entre deux pages, les textes sont joints par une espace. Un mot coupé par un trait d'union en fin
de page et repris par une minuscule est recollé (un mot composé coupé exactement à son trait
d'union le perd : l'image reste la référence). Chaque partie d'un bloc garde sa page de provenance.

**Un bloc est marqué incertain**, avec son motif et la page en cause, quand la continuité n'est
pas établie : une page manque, est en erreur ou n'est pas encore lue là où le texte pouvait se
poursuivre ; une page se dit « suite » après une fin de phrase nette ; une page ne se dit pas
« suite » alors que le texte précédent s'arrêtait au milieu d'une phrase ; une « suite » n'a rien
avant elle, ou porte un en-tête (elle ouvre alors un nouveau bloc). Rien n'est réparé ni deviné.

**Une transformation** fait réécrire le texte d'un bloc par un modèle : un appel de texte, sans
image. Sa consigne est un fichier du profil ; `{{text}}` y reçoit le texte du bloc (à défaut, il
est ajouté à la fin). Le résultat est gardé à côté du texte lu, avec l'empreinte du texte dont il
vient, le fournisseur, le modèle et la date. C'est une **reconstruction**, toujours présentée
comme telle. Quand le texte du bloc change ensuite (relecture, autre essai retenu, essai retenu
supprimé, page supprimée), elle est signalée **périmée** jusqu'à ce qu'on la refasse ; l'ancien résultat reste lisible entre-temps. Un bloc incertain peut être
transformé : le résultat en garde la marque.

Les transformations passent par la même file que les pages, une à la fois, et seulement quand
aucun essai de page n'attend, relances comprises ; la pause les retient, elles s'annulent, et un
arrêt du service les remet en attente. L'en-tête de la file montre l'essai en cours, sinon la
transformation en cours. Supprimer une page annule les transformations du document qui attendent
ou tournent (les blocs sont désignés par le rang de leur page) ; supprimer un document les emporte. Le fournisseur et le modèle sont ceux de la demande, sinon ceux que déclare la
transformation, sinon ceux du document (en double passe : le fournisseur doublé et l'interprète).
`ollama`, `gemini`, `openai` et `mistral` (hors modèles d'OCR) transforment du texte ; `ollama-ocr`
non. Les garde-fous sont ceux de l'extraction : délai du profil, refus des modèles « cloud »
d'Ollama, clé résolue par le service, arrêt sur boucle de répétition, et un plafond de sortie
proportionné à la longueur du texte (deux jetons par caractère). Avec un modèle local, un bloc
trop long pour le contexte est refusé plutôt que tronqué.

Le profil `prikaz` lit un recueil d'ordres imprimé en orthographe russe d'avant la réforme. Les
modèles lisent bien ces pages mais rendent du russe moderne : la consigne le leur demande donc, et
la transformation `old-orthography` réécrit ensuite chaque bloc assemblé en orthographe ancienne.

### Exemple : texte suivi sur plusieurs pages

Pour un texte qui court d'une page à l'autre, la consigne peut rappeler la fin de la page précédente :

```
{{#previous_tail}}
END OF THE PREVIOUS PAGE (context only):
{{previous_tail}}
This is how the text of the previous page ends. Use it ONLY to understand how the current page
begins: a sentence or a word may have been cut at the page break and continue at the top of this
page. Do NOT copy this reminder into your answer: transcribe only what is visible on the current
image, starting at its first word, even if that word completes one from the reminder.
{{/previous_tail}}
```

Le profil `ofpra-person` n'emploie pas `previous_tail` : ses pages sont des formulaires.

## Tester

```sh
npm test
npm run typecheck
```

Les tests n'utilisent que des données fictives et de faux serveurs locaux.

## Licence

MIT.
