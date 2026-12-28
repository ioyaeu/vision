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
3. Profil et connecteur WordPress (en cours : destinations, gabarit de publication, brouillons dans trois langues).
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
les réglages (`#/reglages`). Depuis la file, chaque document s'ouvre dans son propre écran
(`#/documents/<id>`), à onglets selon ce que déclare son profil : « Pages » toujours, ses blocs
assemblés sous le nom que leur donne le profil (« Ordres », `#/documents/<id>/blocs`) s'il assemble,
« Publication » (`#/documents/<id>/publication`) s'il publie. Un profil qui ne publie pas ne montre
aucun élément de publication. L'en-tête donne le nom du document, sa référence, et le nombre de
pages, de blocs et de publiés ; la file porte le même compteur (« 5 ordres, 2 publiés ») sur la
ligne d'un document dont le profil publie.

La file affiche d'abord les 100 travaux les plus récents ; la suite se charge d'elle-même quand
la fin de la liste approche (un bouton « Afficher 100 de plus » reste là pour le clavier), et le
total est toujours indiqué. Tant qu'un travail attend ou tourne, seule la partie récente est
relue toutes les 5 secondes : le défilement et les cases cochées ne bougent pas. Supprimer se
fait par une corbeille discrète ; le rouge est réservé au bouton final de la confirmation.

Relecture d'une page (`#/travaux/<id>`) :

| Action | Raccourci |
| --- | --- |
| Enregistrer la relecture et rester sur la page | Ctrl + Entrée ou Ctrl + S (⌘ sur macOS) |
| Enregistrer puis passer à la page suivante à relire | Maj + Ctrl + Entrée (Maj + ⌘ + Entrée sur macOS) |
| Page précédente, page suivante | Alt + flèche gauche, Alt + flèche droite |
| Zoom de l'image (hors d'un champ) | `+` et `-` |

Les boutons ne portent que leur libellé : le raccourci de la plateforme est dans leur infobulle et
dans leur description pour les lecteurs d'écran. Enregistrer sans rien modifier valide la proposition telle quelle.
Si le service ne répond plus pendant une relecture, un bandeau le dit et la lecture est réessayée :
le formulaire et la saisie restent en place. Ce qui est marqué enregistré est exactement ce qui a
été envoyé ; une frappe faite pendant l'envoi reste à enregistrer. Une page déjà relue se rouvre
avec ses fiches appariées à celles de la proposition par identité (fiche inchangée, puis nom, puis
rang) : une fiche retirée reste seule parmi les fiches retirées, une fiche ajoutée n'a rien à rétablir.

**Transmission hors du poste.** Dès que la cible effective est un fournisseur distant (à
l'ouverture, après un changement de profil, de montage ou de fournisseur, dans une relance
pré-remplie), le sélecteur l'annonce et le nomme. À la soumission, dans la boîte de relance et sur
la boîte de relance, le premier envoi vers ce fournisseur se fait par un bouton qui le nomme
(« Transmettre à gemini ») ; ensuite, sur le même écran, le bouton reprend son libellé habituel.
Sur l'écran d'un document (onglets des blocs et Publication), le consentement se donne UNE fois
par écran et par fournisseur, dans un bandeau en tête de l'onglet (« Les textes seront transmis à
gemini, hors de ce poste » — « Autoriser la transmission à gemini ») : tant qu'il manque, les
boutons de traduction sont grisés et rien ne part ; ensuite ils s'appellent « Traduire ». Le
fournisseur et le modèle sont dits une fois, dans ce bandeau, pas dans chaque carte.
Une relance groupée ne propose une cible que si tous les éléments ont la même ; sinon elle demande
de la choisir. Ajouter des pages à un document existant montre le profil et la cible de CE
document à la place du choix en cours. Ni le texte recherché ni un nom de document ne sont écrits
dans l'adresse ou dans le titre de l'onglet : un document se montre seul par `#/travaux?document=<id>`. Quitter la page, changer de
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

### Destinations

Sous les fournisseurs, l'écran des réglages liste les **destinations** : les sites WordPress où
les blocs assemblés sont publiés. Une destination porte un nom, l'adresse du site (**HTTPS
exigé**), l'identifiant d'un compte dédié (rôle Éditeur sur chaque site) et, pour chaque langue,
le site du réseau qui la reçoit : son chemin (`/ru`… ; `/` ou vide pour le site principal), son
identifiant de site, et au besoin des rubriques propres à ce site (« Mère > Fille »).

**Détecter les sites.** Ces identifiants ne sont pas affichés par WordPress : le formulaire ne
demande que l'adresse, le compte et le mot de passe d'application, puis « Détecter les sites »
(`POST /destinations/discover` avec `{"baseUrl", "account", "token"}` pour une saisie en cours,
rien n'est enregistré ; `POST /destinations/:id/discover` pour une destination enregistrée).
Le service interroge `xmlrpc.php` (`system.listMethods`, puis `wp.getUsersBlogs` si le site
l'annonce) par un client XML-RPC minimal : valeurs échappées, réponse lue sans déclaration de type
ni entité, taille et profondeur plafonnées, mêmes règles d'hôte que le reste (HTTPS, aucune
redirection suivie pour cet appel, jeton jamais repris dans un message). Seuls les sites de la même
origine, sous l'adresse de la destination, sont proposés ; le chemin vient de leur adresse. La
langue de chacun est lue dans l'attribut `lang` de sa page d'accueil, par une requête publique sans
en-tête d'authentification (`fr-FR` → `fr`) ; illisible ou déjà prise, elle reste à choisir. Les
rubriques existantes de chaque site (`wp/v2/categories`) alimentent une liste de propositions, la
saisie restant libre. La proposition s'affiche dans le tableau (site, langue, chemin, identifiant,
rubriques), à valider ou corriger ; un identifiant ainsi obtenu est gardé « détecté » (`detected`)
tant que ni le chemin ni l'identifiant ne sont corrigés à la main, et le test de connexion le dit.
Si le site ne se laisse pas interroger (`502 site_no_listing` : « le site ne permet pas de lister
ses sites »), la saisie à la main reste possible ; l'aide dit où trouver l'identifiant
(administration du réseau, page « Sites » : le nombre après `id=` ; le site principal porte en
général le numéro 1).

**Aucune saisie jetée en silence.** Aucune case ne porte de texte d'exemple (il se lit comme une
valeur) : les exemples sont dans l'aide. Une ligne dont un champ est rempli mais dont la langue,
le chemin ou l'identifiant manque bloque l'enregistrement, nomme la ligne et le champ, et y place
le focus ; seule une ligne entièrement vide est ignorée ; deux lignes de même langue, de même
chemin ou de même identifiant sont refusées. Un refus du service s'affiche avec son message exact,
à côté du champ qu'il nomme (`error.details` : `field`, `language`) ; le bouton redevient actif et
un second enregistrement, corrigé, part sans recharger la page. « Tester la connexion » porte
toujours sur ce qui est enregistré : il est grisé, avec la raison à côté, tant qu'un jeton saisi
n'est pas enregistré ou qu'aucun jeton ne l'est. Modifier l'adresse d'une destination à laquelle
des articles publiés sont rattachés est refusé (`409 destination_in_use`, le message dit combien et
comment les oublier), sauf `?publications=forget` : les numéros d'articles ne valent que pour le
site où ils ont été relevés.

Le mot de passe d'application du compte se saisit à part. Il est chiffré par le même coffre que
les clés d'API (AES-256-GCM, clé maître de `VISION_SECRET_KEY` ou de `secret.key`) ; il n'est
jamais rendu par l'API, jamais journalisé, et ne quitte le service que vers l'hôte de sa
destination, en en-tête d'authentification. Il est **lié à l'origine du site et au compte** pour
lesquels il a été saisi : modifier l'adresse (schéma, hôte ou port) ou le compte d'une destination
efface le jeton dans la même écriture, la réponse le dit (`tokenCleared`) et l'écran affiche
« Jeton à ressaisir » ; l'origine et le compte entrent en outre dans les données authentifiées du
chiffré, si bien qu'un jeton ne se déchiffre pas pour une autre adresse, même changée directement
dans la base (il est alors dit illisible, et rien n'est envoyé). Un jeton enregistré avant cette
règle est dans ce cas : il se ressaisit une fois. Tant qu'il n'y a pas de comptes, une destination
et son jeton ne se règlent que depuis le poste qui héberge le service. « Tester la connexion »
interroge chaque site (`users/me`) et affiche le compte reconnu et ses rôles, ou la cause de
l'échec ; rien n'est écrit sur le site. Il dit aussi, pour chaque langue, où en est la
correspondance entre le chemin du site et son identifiant dans le réseau : **vérifiée** (une
liaison aboutie l'a prouvée), **non vérifiée** (aucune route du site ne la donne sans y écrire ;
elle est contrôlée à la première liaison, et si elle est fausse l'envoi est refusé sans rien
écrire), ou **contradictoire** (deux langues sur le même identifiant avec deux chemins, ou
l'inverse : le test échoue). Supprimer une destination à laquelle des articles sont
rattachés demande une seconde confirmation : seuls les liens gardés par l'application sont
oubliés, rien n'est supprimé sur le site.

### Publication

L'onglet « Publication » d'un document montre un tableau : une ligne par bloc, une colonne
« relecture » (relu, pages à relire, incertain), puis une colonne par langue du gabarit. Chaque
case dit l'état en toutes lettres : à traduire, traduction en cours, traduction à relire (périmée :
le texte ou le glossaire a changé), prête, brouillon sur le site, en ligne, modifiée sur le site,
rattachée, bloquée avec sa raison. Une case ouvre le bloc dans cette langue, présenté comme sur le
site (titre, texte commun, séparateur, intertitre, texte de la langue), avec « Traduire » ou
« Refaire la traduction », « Publier en brouillon », « Voir sur le site », « Rattacher à un
article existant » et « Oublier le lien ». « Publier en brouillon tous les blocs prêts » liste
d'abord ce qui partira et ce qui est bloqué. Garde-fous :

- **créé en brouillon, jamais mis en ligne** : l'application crée des brouillons et n'envoie
  jamais de statut ; commentaires et rétroliens sont fermés ;
- **aucune écriture sur un statut supposé** : avant toute mise à jour, l'article est relu sur le
  site, et relu encore juste avant l'écriture (s'il a changé entre-temps, rien n'est écrit). La
  date n'est envoyée qu'à un brouillon : sur un article programmé, une date passée le mettrait en
  ligne. Remplacer le contenu d'un article **en ligne, programmé, privé ou en attente** demande
  une confirmation à part (`online`), redemandée **à chaque envoi** ; l'écran le dit alors sans
  détour (« Cet article est en ligne : son contenu public sera remplacé »), le bouton aussi
  (« Remplacer le contenu en ligne sur … »), et sa date comme son statut ne changent jamais.
  « Publier en brouillon tous les blocs prêts » nomme ces articles un à un et ne les envoie
  qu'avec leur case cochée ;
- **aucune écriture sur un identifiant non vérifié** : l'identifiant que rend le module de langues
  n'est pas cru sur parole. L'article qu'il désigne **sur le site visé** doit être le brouillon
  provisoire tout juste créé (brouillon, titré « From ru: <titre source> » ou comme l'article
  source, modifié à l'instant) ; sinon l'envoi est refusé, rien n'est écrit, et le message nomme
  le réglage en cause (chemin et identifiant de site de la langue). Sur un réseau, chaque site
  numérote ses articles à part : avec un identifiant de site mal saisi, le même numéro désigne
  ailleurs un autre article, parfois en ligne. Un article du site n'appartient qu'à un bloc : il
  ne se rattache pas à un second ;
- **texte inoffensif** : tout texte venu d'un document ou d'un modèle est échappé avant d'entrer
  dans l'article, crochets compris (`&#91;`, `&#93;`) : un code de thème ou de module écrit entre
  crochets serait sinon exécuté par le site. Une adresse web y est écrite `https:&#47;&#47;…` :
  elle se lit de la même façon, mais le site n'y reconnaît plus une adresse à embarquer (une
  adresse seule dans son paragraphe devient sinon une vidéo ou un cadre). Le corps n'est fait que
  de `<p>`, `<hr />` et `<h2>`. Un titre tient sur une ligne, sans caractère de contrôle, en 300
  caractères au plus ; au-delà, la langue est bloquée avec la raison ;
- **sans doublon** : republier met l'article à jour. Avant une première création, le site est
  interrogé. Le numéro d'un ordre vient du champ du bloc que le gabarit désigne (`numberField`),
  jamais d'un titre libre, et garde son suffixe (« 7а » n'est pas « 7 ») ; un article du site n'est
  rapproché que si son titre a la **forme** d'un titre d'ordre du gabarit (« Приказъ № … »,
  « Приказ № … », « Prikaz n° … », « Prikaz No. … »), avec le même numéro complet et le même jour.
  Un bloc sans numéro ne se rapproche que d'un titre identique, le même jour. Deux issues, au
  choix : **rattacher** l'article trouvé, ou **créer quand même** (confirmation `createAnyway`).
  Un article rattaché n'est modifié qu'après une confirmation distincte ;
- **rien n'est écrasé en silence** : s'il a été modifié sur le site depuis le dernier envoi, il
  faut le confirmer. Il en va de même d'un brouillon provisoire repris à la main entre deux essais
  (complété, mis en ligne, programmé) ; supprimé, il est signalé disparu ;
- **date de l'ordre** : `JJ/MM/AAAA` devient la date de publication, à midi. Absente ou illisible,
  la publication est refusée : aucune date n'est inventée ;
- **confirmations explicites** : bloc incertain, page non relue, rubrique à créer sur le site,
  écrasement, contenu qui n'est plus un brouillon, création malgré un équivalent — chacune est une case à cocher, le bouton par défaut est « Annuler », et le premier
  envoi de l'écran se fait par un bouton qui nomme la destination (« Envoyer à … ») ;
- **langues reliées** : l'article de la langue source est créé d'abord ; les autres sont créés à
  partir de lui par le module Multisite Language Switcher, puis mis à jour. Tant que l'article
  source n'existe pas, les autres langues attendent. Si le module manque ou refuse, l'article est
  créé quand même et la liaison est signalée « à faire à la main ». S'il répond que la traduction
  existe déjà, aucun article non relié n'est créé : le brouillon lié est retrouvé, ou l'envoi
  s'arrête avec une erreur qui invite à rattacher ;
- **reprise** : l'état est enregistré à chaque étape, et l'intention de liaison est écrite
  **avant** l'appel au module. Après un échec, une réponse perdue ou un arrêt du service, la
  reprise cherche d'abord sur le site cible le brouillon provisoire de l'essai et poursuit sur
  lui ; il n'est jamais recréé, et aucun brouillon « From … » ne reste orphelin. « Créé depuis »
  ne se juge pas à l'horloge du site : avant la demande, le plus grand identifiant d'article du
  site cible est noté avec l'intention (à défaut, ses brouillons déjà présents), et seul un
  brouillon apparu ensuite est repris. Le brouillon provisoire d'un autre ordre de même titre
  n'est donc jamais adopté.

Les publications passent par la file, après les essais de pages et les transformations, une à la
fois ; la pause les retient, elles s'annulent, un arrêt les remet en attente. Lire l'état d'un
document n'appelle jamais le site : « Actualiser depuis le site » le fait, sur demande, pour
relever le statut des articles et voir ceux qui ont été modifiés ou supprimés. Supprimer un
document ou une page oublie les liens correspondants, sans rien supprimer sur le site ; un
article dont le bloc n'existe plus (en-tête corrigé) est listé à part. Chaque lien a sa propre
clé : « Oublier » un lien orphelin oublie celui-là, jamais celui du bloc qui porte aujourd'hui
le même identifiant. Rattacher un article est refusé tant qu'un envoi attend ou tourne pour le
même bloc.

### Préparer les images : rotation et cadre

Moins de pixels inutiles, c'est une lecture plus rapide par le modèle. Chaque page peut être
tournée par quarts de tour et recadrée **avant l'envoi** :

- un clic sur une vignette (ou Entrée) ouvre la page en grand : quarts de tour, cadre à tirer
  par ses poignées ou à déplacer aux flèches du clavier (avec Maj : à grands pas), « Détecter
  la page », « Réinitialiser », page précédente et suivante ;
- le cadre et la rotation de la page affichée s'étendent au dossier de deux façons : « Appliquer à
  toutes les pages » (une série de captures identiques), ou « Appliquer une page sur deux, à partir
  de celle-ci » — les pages du même côté d'un livre numérisé, dont la marge n'est pas celle des
  pages d'en face. La parité se compte dans l'ordre du dossier, avant comme après la page
  affichée ; une page déjà envoyée n'est pas touchée et ne décale pas les suivantes. Chaque page
  reste modifiable ;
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
| `GET /providers/:id/models` | modèles gardés en mémoire par le service, sans jamais appeler le fournisseur : `{"models": [...], "fetchedAt": ...}` ; pour `ollama-ocr` : `{"readers": [...], "interpreters": [...], "fetchedAt": ...}` ; `{"fetchedAt": null}` tant qu'aucune liste n'a été demandée |
| `POST /providers/:id/models` | interroge le fournisseur et remplace la liste gardée (même réponse) |
| `GET /settings/providers` | par fournisseur : `id`, `local`, `defaultModel` et `key` (`source` : `"env"`, `"stored"` ou `null` ; `lastFour`, `updatedAt` ; `unreadable` si la clé enregistrée ne se déchiffre plus) |
| `PUT /settings/providers/:id/key` | enregistre la clé chiffrée : `{"key": "..."}` ; depuis le poste seulement |
| `DELETE /settings/providers/:id/key` | supprime la clé enregistrée ; depuis le poste seulement |
| `POST /settings/providers/:id/test` | test de connexion sans image : `{"ok": true}` ou `{"ok": false, "code": "unreachable"\|"auth"\|"quota"\|"provider", "message": ...}` |
| `GET /profiles/:id/glossary` | glossaire effectif du profil : `{profileId, languages, entries: [{source, variants?, targets, note?, origin, overridden, profile?}], conflicts}` ; `origin` : `profile`, `modified`, `local` ou `disabled` |
| `GET /profiles/:id/glossary.json` | le même, au format du fichier du profil, à télécharger |
| `PUT /profiles/:id/glossary/entries` | écrit une entrée locale : `{"action": "save", "entry": {...}, "replaces"?, "disabled"?}`, ou `{"action": "disable" \| "enable", "source"}` ; `replaces` désigne l'entrée modifiée (sans lui, c'est un ajout, refusé si le terme existe déjà) ; l'entrée enregistrée est active, sauf `"disabled": true` ; `422 invalid_glossary_entry` avec `details: [{field, message}]` ; rend le glossaire |
| `DELETE /profiles/:id/glossary/entries?source=…` | supprime l'entrée locale (l'entrée du profil retrouve sa valeur) |
| `POST /profiles/:id/glossary/impact` | même corps (ou `{"action": "remove", "source"}`) : `{stale, corrected, documents}`, traductions à jour qui périmeraient ; rien n'est écrit |
| `POST /profiles/:id/glossary/match` | `{"text"}` : `{matches: [{source, found, text, origin, targets}]}`, entrées reconnues dans la phrase ; calcul local |
| `GET /presets`, `POST /presets` | montages : `{"name", "provider", "model"?, "reader"?, "withImage"?}` ; nom unique, 100 caractères au plus |
| `PUT /presets/:id`, `DELETE /presets/:id` | modifie (ou renomme) et supprime un montage |
| `POST /documents` | soumet un document ; `name` et `reference` facultatifs ; chaque page peut porter `preparation` ; `attemptToken` facultatif (16 à 64 lettres, chiffres, `-`, `_`) : jeton de la tentative, qui ne crée qu'un document (`409 submission_exists` ensuite) ; `413 image_too_many_pixels` pour une image de plus de 100 millions de pixels |
| `GET /submissions/:token` | document créé par cette tentative (`documentId`, `profileId`, `provider`, `model`, `pages` avec empreinte et travail) ; `404` si elle n'en a créé aucun. C'est par là, et non par les empreintes, que l'interface reprend un envoi interrompu |
| `GET /documents[?q=&limit=&offset=]` | documents, le plus récent d'abord : avancement, pages relues ; `total` avant pagination |
| `GET /documents/:id` | un document, avec `counts` : ce que sa suppression emporterait (`pages`, `extractions`, `reviews`), sans aucune donnée |
| `DELETE /documents/:id[?reviews=delete]` | supprime définitivement le document : pages, travaux, erreurs, propositions, relectures et images ; rend `{"deleted": {"documents", "pages", "extractions", "reviews"}}` |
| `POST /documents/delete[?reviews=delete]` | suppression groupée, tout ou rien : `{"ids": [...]}` (500 au plus) ; rend `{"deleted": {...}, "documents": [{"id", "deleted": {...}}]}` |
| `POST /documents/:id/pages` | ajoute des pages à la suite : `{"pages": [...]}` ; une image déjà dans le document rend son travail existant (et garde sa préparation) |
| `GET /documents/:id/blocks` | blocs assemblés du document, recalculés à chaque appel : `blocks` (identifiant, titre, texte, `sha256`, `parts` avec la page de provenance, `uncertain` avec le motif et la page en cause, `transforms` avec leur état ; `extraTexts` quand le profil assemble d'autres champs de texte), `transforms` (celles que déclare le profil, puis celles qu'il ne déclare plus mais dont un résultat est gardé, marquées `retired`), `extraTextFields` et `transformTargets` (par transformation, la cible résolue : `provider`, `model`, `local` ; `null` si aucun fournisseur ne convient) ; `404 no_assembly` si le profil ne déclare pas d'assemblage |
| `GET /documents/:id/blocks.txt`, `GET /documents/:id/blocks.json` | export des blocs : texte lu et transformations qui ont un résultat, chacune marquée comme reconstruction, et comme périmée ou tirée d'un bloc incertain quand c'est le cas |
| `POST /documents/:id/blocks/:blockId/transforms/:transformId` | met en file la transformation du bloc ; corps facultatif `{"provider"?, "model"?, "replaceManual"?}` ; `202`, `409 conflict` si elle attend ou tourne déjà, `409 manual_correction` si le résultat a été corrigé à la main et que `replaceManual` n'est pas `true`, `409 empty_block` si le bloc n'a pas de texte, `400 unsupported_provider` si le fournisseur ne transforme pas de texte |
| `POST /documents/:id/blocks/:blockId/transforms/:transformId/cancel` | annule une transformation en attente ou en cours |
| `PUT /documents/:id/blocks/:blockId/transforms/:transformId/correction` | enregistre une correction manuelle du résultat gardé, à côté de lui : `{"outputs": {"title"?, "text", "signature"?}}`, un texte par sortie que le bloc demande (`{"text"}` pour une transformation à texte seul), 1 Mio au plus ; rien n'est transmis à un fournisseur ; `200`, `400 invalid_correction` (détails `{reason, field}`), `409 no_result` sans résultat à corriger, `409 conflict` si un calcul attend ou tourne |
| `DELETE /documents/:id/blocks/:blockId/transforms/:transformId/correction` | retire la correction : le résultat du modèle est de nouveau lu ; `404` sans correction |
| `DELETE /documents/:id/blocks/:blockId/transforms/:transformId` | efface le résultat gardé d'une transformation, déclarée ou retirée du profil ; `409 conflict` si elle attend ou tourne, `404` sans résultat |
| `GET /destinations`, `POST /destinations` | destinations de publication ; corps `{"name", "baseUrl", "account", "sites": {"<langue>": {"path", "blogId", "categories"?}}}` ; `baseUrl` en HTTPS ; le jeton n'est jamais rendu (`token: {present, updatedAt?, unreadable?}`) |
| `PUT /destinations/:id[?publications=forget]`, `DELETE /destinations/:id[?publications=forget]` | modifie ou supprime ; si l'origine de l'adresse ou le compte changent, le jeton est effacé et la réponse porte `tokenCleared: true` ; `409 destination_in_use` si des articles y sont rattachés et que la destination est supprimée ou que son adresse change, sauf `publications=forget` (les liens sont oubliés, rien n'est supprimé sur le site) ; un refus `400` nomme le champ (`details: {field, language?}`) |
| `POST /destinations/discover`, `POST /destinations/:id/discover` | sites du réseau proposés : `{sites: [{language \| null, path, blogId, name, categories}]}` ; le premier prend `{"baseUrl", "account", "token"}` et n'enregistre rien ; `502 site_no_listing`, `502 site_auth` ; rien n'est écrit sur le site |
| `POST /documents/:id/blocks/translations` | met en file les traductions manquantes, périmées ou en erreur : `{"blockIds"?, "includeUncertain"?, "except"?}` ; sans `blockIds`, les blocs incertains ou incomplets sont laissés de côté (`skipped`) ; une traduction corrigée à la main n'est jamais relancée par lot, elle est nommée (`manual`) ; `except` (`[{blockId, transformId}]`, 200 au plus) désigne les traductions à laisser parce qu'une saisie y est en cours à l'écran, nommées dans `held` ; `202 {queued, skipped, manual, held}`, `409 no_translation` |
| `PUT /destinations/:id/token`, `DELETE /destinations/:id/token` | enregistre (`{"token": "…"}`) ou supprime le mot de passe d'application ; comme toute écriture d'une destination, depuis le poste du service seulement |
| `POST /destinations/:id/test` | compte reconnu et rôles sur chaque site (`{ok, account, blogIds, sites: [{language, path, ok, blog, roles \| code, message}]}`) ; `blog` et `blogIds` : correspondance chemin ↔ identifiant de site `verified`, `unverified` ou `conflict` (`ok` est alors faux) ; rien n'est écrit sur le site |
| `GET /documents/:id/publication[?destination=<id>]` | par bloc et par langue : `state`, titre qui serait envoyé, `blockers`, état de la traduction, article connu, dernière issue non aboutie ; `orphans`, `counts` ; n'appelle jamais le site ; `404 no_publish` si le profil ne publie pas |
| `POST /documents/:id/publication/refresh` | `{"destinationId"}` : relève sur le site le statut, la date et la dernière modification des articles connus, puis rend le même état ; `lostDates` compte les articles en ligne dont la date envoyée a été remplacée par le jour de leur mise en ligne (`lostDate` par langue) ; un article envoyé par l'application, modifié sur le site ou à mettre à jour, qui porte déjà ce qui serait envoyé (même titre, même jour, même contenu à la réécriture du site près, toutes les rubriques voulues, celles que le site a en plus n'étant pas comptées, commentaires et rétroliens fermés) est enregistré comme envoyé, sans rien écrire sur le site ; l'heure d'un brouillon n'est pas comparée |
| `POST /documents/:id/publication/dates` | `{"destinationId"}` : remet aux articles en ligne qui l'ont perdue la date de leur bloc, relue ou envoyée (WordPress la remplace lors d'une mise en ligne groupée) ; la date seule, jamais le statut ni le contenu. Rend `{restored, skipped, overview}`, `skipped` avec la raison de chaque article laissé. Pendant ce temps, envoyer, rattacher, oublier ou actualiser ce document rend `409 conflict` |
| `GET /documents/:id/blocks/:blockId/publication/:lang/preview` | le titre, le HTML, la date et les rubriques qui seraient envoyés, et `parts` (les mêmes parties en texte seul) ; `409 not_ready` avec les raisons |
| `POST /documents/:id/blocks/:blockId/publish` | met en file : `{"destinationId", "languages"?, "confirm"?: {"uncertain"?, "unreviewed"?, "overwrite"?, "createCategories"?, "attach"?, "online"?, "createAnyway"?}}` (`attach` et `createAnyway` s'excluent) ; `202`, `409 confirmation_required` (bloc incertain, page non relue, article connu qui n'est plus un brouillon : `details.confirm` nomme ce qui manque, `details.online` les langues et leur statut), `409 nothing_to_publish`, `409 no_token` ; `…/publish/cancel` annule |
| `POST /documents/:id/publish` | tous les blocs prêts, tout ou rien par bloc : `{queued, skipped}` avec les raisons (`online` : un article du bloc n'est plus un brouillon et `confirm.online` manque) ; `202` si quelque chose part, `200` sinon |
| `POST /documents/:id/blocks/:blockId/publication/:lang/attach` | `{"destinationId", "postId"}` : rattache un article existant, sans le modifier ; `409 conflict` si un envoi attend ou tourne pour ce bloc, `409 article_in_use` si l'article est déjà celui d'un autre bloc |
| `DELETE /documents/:id/blocks/:blockId/publication/:lang` | oublie le lien du bloc courant, côté application ; rien n'est supprimé sur le site |
| `DELETE /documents/:id/publications/:linkId` | oublie ce lien-là, par sa propre clé (`article.id`, `orphans[].id`) : la seule façon d'oublier un lien dont le bloc n'existe plus |
| `POST /pages/lookup` | `{"sha256": [...]}` (1000 au plus) : pages déjà connues par l'empreinte de leur image, avec leur document, son profil et sa cible, sans donnée extraite |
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
aucune page, d'aucun document, ne la référence, avec ses images préparées en cache. L'effacement
est consigné dans la base (`pending_removals`) dans la transaction de la suppression : s'il échoue,
le démarrage suivant reprend ces fichiers-là, et eux seuls, après avoir revérifié qu'aucune page ne
référence l'empreinte. Une image de `store/` que la base ouverte ne connaît pas (base neuve, base
restaurée d'une copie plus ancienne) n'est **jamais** effacée d'office : le journal dit seulement
« N fichiers sans page ». Le cache `prepared/` perd ses entrées sans original ; il se reconstitue.
Un identifiant supprimé n'est jamais réattribué. La base est ouverte avec `secure_delete` : le
contenu d'une ligne supprimée est écrasé dans le fichier.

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

Il n'y a **ni authentification, ni comptes, ni rôles, ni quotas**. Ce que cela veut dire, sans détour :

- **tout programme et tout compte de ce poste** qui peut ouvrir une connexion vers
  `127.0.0.1:8377` lit tous les documents, leurs images et leurs relectures, soumet, relance,
  supprime, et déclenche des envois vers les fournisseurs distants avec les clés enregistrées.
  Seuls l'enregistrement et la suppression d'une clé d'API sont réservés à un client de la boucle
  locale — donc, sur un poste partagé, à n'importe lequel de ses comptes aussi ;
- les fichiers, eux, sont protégés par leurs droits : `serve` et `submit` restreignent l'umask
  (077), la base, les images, le cache et les copies sont créés en 600, les dossiers en 700. Un
  dossier de données existant et lisible par le groupe ou les autres est signalé au démarrage, avec
  la commande à lancer (`chmod -R go-rwx <dossier>`) ; le service ne change pas ses droits lui-même.

Ce qui tient lieu de barrière, côté navigateur :

- le service n'écoute que sur la boucle locale et refuse de démarrer sur une autre adresse ;
- une requête dont l'en-tête `Host` n'est pas local est refusée (protection contre le DNS rebinding) ;
- une requête portant un en-tête `Origin` est refusée, sauf si c'est l'origine du service
  lui-même (l'interface web) ou une origine listée dans `VISION_ORIGINS` ;
- une requête que le navigateur dit venir d'un autre site (`Sec-Fetch-Site: cross-site`, ou
  `same-site` d'une origine non autorisée) est refusée, **lectures comprises** (`403
  forbidden_fetch_site`). Seule exception : l'ouverture de la page d'accueil `/` par un lien, qui
  ne contient aucune donnée. Les clients sans cet en-tête (curl, ligne de commande) sont acceptés ;
- toutes les réponses portent `Cross-Origin-Resource-Policy: same-origin` et `nosniff` ; les
  réponses JSON, les images et les exports portent `Content-Security-Policy: default-src 'none'` ;
  l'image d'une page n'est pas gardée par le navigateur (`Cache-Control: no-store`) ; une lecture
  (`GET`) n'appelle jamais un fournisseur.

**Derrière un proxy HTTPS, cela casse**, et ce n'est pas un réglage à faire : c'est le changement
des comptes qui le traitera.

- l'en-tête `Host` transmis par le proxy (le nom public) n'est pas local : toutes les requêtes sont
  refusées (`403 forbidden_host`) ;
- l'origine attendue est écrite en dur en `http://` + `Host` : l'interface servie en `https://`
  envoie une origine en `https://`, que le service ne reconnaît pas comme la sienne (`403
  forbidden_origin` sur chaque écriture), sauf à la lister dans `VISION_ORIGINS` ;
- le client vu par le service est le proxy, sur la boucle locale : la règle « clés d'API depuis le
  poste seulement » ne protège plus rien, tout visiteur du proxy passe pour local.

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

- `vision.sqlite` : documents, travaux, essais, propositions des modèles, relectures, montages, clés d'API chiffrées,
  destinations de publication (jeton chiffré) et articles connus des blocs (identifiant distant, empreinte du contenu envoyé, jamais le contenu) ;
- `vision-avant-essais.sqlite` : copie complète de la base, faite une fois, juste avant sa conversion aux
  essais multiples (voir ci-dessous). **Elle n'est jamais mise à jour : elle contient encore les
  documents, les propositions et les relectures supprimés depuis.** Une fois la nouvelle version
  éprouvée, s'en défaire : `rm <dossier de données>/vision-avant-essais.sqlite` (sur un disque
  chiffré, cela suffit ; sinon, le contenu reste récupérable tant que l'espace n'est pas réécrit) ;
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

Git ignore `data/`, `vendor/` (copie locale de Screen AI) et les fichiers `*.jsonl`, ainsi que le
contenu d'un dossier de données placé ailleurs dans le dépôt : `*.sqlite*`, `secret.key`,
`serve.lock`, `store/`, `prepared/`.

Une image de plus de 100 millions de pixels est refusée dès la soumission, d'après son en-tête, et
n'est jamais décodée. Les programmes de lecture (Apple Vision, Screen AI) sont lancés avec un
environnement réduit (`HOME`, `PATH`, `TMPDIR`, et le dossier du composant pour Screen AI) : ils ne
voient ni les clés d'API ni `VISION_SECRET_KEY`. Dans une consigne, tout texte venu d'un document
(page précédente, transcription de la double passe, texte d'un bloc) est annoncé comme une donnée
et encadré par un délimiteur tiré au hasard à chaque appel. Les appels à OpenAI demandent de ne
rien conserver (`store: false`).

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
  "version": "1.1.0",
  "settings": { "textField": "text", "context": { "previous": true, "tailChars": 300 } },
  "assembly": {
    "textField": "text", "continuesField": "continues_previous", "continuesNextField": "continues_next",
    "keyFields": ["number", "date", "place"], "headingFields": ["number"], "closingFields": ["date", "place"],
    "extraTextFields": ["text_old"]
  }
}
```

Un profil peut aussi déclarer des `transforms` (réécriture du texte d'un bloc par un second appel) :
`{ "id": "resume", "label": { "fr": "Résumé" }, "prompt": "resume.md" }`.

| Règle | Effet |
| --- | --- |
| `assembly.textField` | champ de texte du schéma qui porte le texte d'un segment |
| `assembly.continuesField` | champ booléen du schéma : vrai sur le premier segment d'une page qui poursuit la page précédente |
| `assembly.continuesNextField` | facultatif, champ booléen : vrai sur le dernier segment d'une page quand son texte n'est pas terminé sur cette page |
| `assembly.keyFields` | champs qui **titrent** un bloc : pour chacun, la première valeur non vide parmi les parties du bloc, dans l'ordre (le numéro vient du début, la date et le lieu de la fin) |
| `assembly.headingFields` | champs qui **ouvrent** un bloc (par défaut le premier de `keyFields`) : un segment « suite » sans en-tête prolonge le bloc, quels que soient ses autres champs |
| `assembly.closingFields` | facultatif, champs dont la présence dit que le texte s'achève dans ce segment (date et lieu imprimés à la fin d'un ordre) |
| `assembly.extraTextFields` | facultatif, autres champs de texte assemblés en parallèle, avec la même jointure (réécriture produite à la lecture) ; présentés comme « texte reconstruit », et « incomplet » quand une partie du bloc ne l'a pas |
| `assembly.openUntilClosed` | facultatif (`true`), demande `closingFields` : seul un en-tête ouvre un bloc tant que le bloc courant n'est pas **clos**, c'est-à-dire tant qu'aucun de ses segments ne porte un champ de fin sans annoncer lui-même une suite (une date imprimée sous l'en-tête d'un ordre qui continue ne le clôt pas). Un segment sans en-tête s'y rattache, à n'importe quel rang de la page et même s'il ne se dit pas « suite » (une lecture qui découpe un long texte à ses intertitres). Après un bloc clos, un segment sans en-tête ouvre un bloc. Un en-tête qui arrive avant toute fin ouvre quand même son bloc, et le précédent est marqué incertain. Un segment rattaché alors que rien n'annonçait de suite (ni le segment précédent, ni lui) marque aussi le bloc incertain, avec sa page : un texte étranger, une table des matières après le dernier ordre, n'y entre pas sans alerte |
| `assembly.markup` | facultatif (`"markdown"`) : les textes des segments (`textField`, `extraTextFields`) et ceux des transformations portent un sous-ensemble fermé de Markdown (titres `#`, `##`, `###`, `*italique*`, `**gras**`, citation `>`, échappement `\`). La jointure garde un titre ou une citation en tête de ligne, l'interface les montre mis en forme, la publication les convertit en HTML. Les exports gardent le texte tel quel |
| `assembly.endFields` | facultatif : pour un texte du bloc (`textField`, `extraTextFields`), le champ gardé avec le bloc que l'interface montre à la fin de ce texte (`{ "text": "signature", "text_old": "signature_old" }`) |
| `assembly.joiner` | ce qui sépare deux pages dans le texte assemblé, une espace par défaut (8 caractères au plus) |
| `transforms[]` | `id`, `label` par langue (`fr` requis), `prompt` (fichier `.md` du dossier du profil), `provider` et `model` facultatifs |

Un champ absent du schéma, ou du mauvais type, empêche le démarrage avec une erreur qui nomme le
profil. Un profil sans `assembly` n'a pas de blocs.

**Comment les blocs sont faits.** Les pages sont prises dans l'ordre, chacune avec sa dernière
relecture quand elle existe, sinon la proposition de son essai retenu. Une page dont l'essai retenu
est en erreur ou annulé compte comme manquante ; une relance en attente ou en cours à côté d'un
essai retenu terminé ne change rien tant qu'elle n'a pas abouti. Le premier segment d'une page déclaré
« suite » et sans en-tête prolonge le dernier bloc de la page précédente, même s'il porte une date
ou un lieu ; tout autre segment ouvre un bloc. Le modèle ne rend que des booléens : l'identifiant
d'un bloc est attribué par le service, d'après le travail de la page qui l'ouvre et le rang du
segment dans cette page (`j12-s2` : deuxième segment de la page dont le travail est 12). Il ne
dépend pas du rang de la page : supprimer une autre page ne le change pas. Un résultat de
transformation est rattaché à l'identité du segment d'ouverture (son en-tête, sinon son texte) :
il suit son bloc si un segment est ajouté avant lui, n'est jamais attribué à un autre, et part
avec la page qui ouvrait le bloc. Rien d'autre
n'est enregistré : corriger une page à la relecture, ou retenir un autre essai d'une page non
relue, corrige le bloc à la demande suivante.

Entre deux pages, les textes sont joints par une espace. Un mot coupé par un trait d'union en fin
de page et repris par une minuscule est recollé (un mot composé coupé exactement à son trait
d'union le perd : l'image reste la référence). Chaque partie d'un bloc garde sa page de provenance.

**Un bloc est marqué incertain**, avec son motif et la page en cause, quand la continuité n'est
pas établie. Avec `continuesNextField`, elle se juge d'abord sur les deux indications : le dernier
segment d'une page dit « continue » et le premier de la suivante dit « suite » → même bloc, sans
incertitude ; les deux disent non → blocs distincts ; l'un dit oui et l'autre non → incertain, et
les deux pages sont nommées ; un dernier segment qui dit « continue » sans page après lui →
« inachevé ». Quand l'indication manque (règle non déclarée, page lue avant qu'elle existe), le
repli est la ponctuation et les champs de fin : une page se dit « suite » après une fin de phrase
nette ou après un segment qui porte sa date ou son lieu ; une page ne se dit pas « suite » alors
que le texte précédent s'arrêtait au milieu d'une phrase. S'y ajoutent : une page qui manque, est
en erreur ou n'est pas encore lue là où le texte pouvait se poursuivre ; une « suite » qui n'a
rien avant elle, ou qui porte un en-tête (elle ouvre alors un nouveau bloc) ; deux valeurs
différentes pour un même champ clé dans un bloc (la première est gardée). Rien n'est réparé ni deviné.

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
ou tournent (le texte des blocs voisins change) et efface les résultats des blocs qu'elle ouvrait :
l'export ne sort jamais le texte d'une page supprimée ; supprimer un document les emporte. Avant
tout lancement, l'écran dit où part le texte (fournisseur, modèle, local ou distant).

**Une carte par langue.** Sur écran large, chaque bloc tient en une rangée de colonnes égales :
« Texte lu », puis une carte par traduction (« Français », « English ») ; une colonne sur écran
étroit. Les textes supplémentaires (`extraTextFields` : l'orthographe ancienne, relue page par page
face à l'image) ne sont pas des colonnes : ils se lisent dans un volet replié sous le texte lu, qui
signale s'ils sont incomplets. Une carte montre le titre qu'aura l'article dans sa langue (« composé
à partir du numéro » ou « traduit »), la traduction, son état, le glossaire appliqué et UN bouton :
« Traduire », « Refaire », « Annuler ». « Traduire dans les deux langues » met en file, pour un
bloc, les langues manquantes, périmées ou en erreur ; « Traduire tous les ordres complets (n) », en
tête de l'onglet, fait de même pour tous les blocs, en laissant de côté et en nommant les blocs
incertains ou incomplets, qu'une case permet d'inclure (`POST /documents/:id/blocks/translations`,
corps `{"blockIds"?, "includeUncertain"?}`, réponse `{queued, skipped, manual}`).

**Corriger une traduction à la main.** Chaque carte qui a un résultat porte une bascule « Aperçu /
Modifier ». « Modifier » montre une zone de saisie par sortie (titre, texte, signature quand le bloc
les demande), en Markdown brut ; « Enregistrer » garde la correction à côté du résultat du modèle,
qui n'est jamais écrasé. C'est la correction qui est ensuite affichée (« corrigée à la main le … »),
exportée et publiée ; enregistrée après une publication, elle rend l'article à republier. « Revenir
à la traduction du modèle » la retire. Les règles sont celles d'une réponse du modèle (aucune sortie
vide ni inattendue), et un titre ou une signature tient sur une ligne de 300 caractères au plus. Si
le texte, le titre ou le glossaire change ensuite, la correction est périmée comme l'aurait été le
résultat du modèle : elle bloque la publication, reste visible et modifiable, et se réenregistre
pour être déclarée à jour. « Refaire » sur une traduction corrigée demande confirmation — le nouveau
résultat remplacera la correction — et une relance de lot ne touche jamais une correction : elle la
saute et le dit. Une saisie non enregistrée survit à la bascule et aux rafraîchissements ; quitter
l'onglet avec une saisie en cours demande confirmation. Version 12 de la base : quatre colonnes
ajoutées à `block_transforms` (`manual`, `manual_outputs`, `manual_sha256`, `manual_at`), aucun
résultat réécrit.

**Sorties nommées.** Une transformation peut déclarer plusieurs sorties, rendues par UN SEUL appel
au modèle : `"outputs": {"title": {"source": "title"}, "text": {}}`. Chaque sortie transforme le
texte assemblé, ou le champ du bloc qu'elle nomme ; une sortie dont la source est vide n'est pas
demandée (un ordre numéroté sans titre propre n'a pas de titre à traduire). Dans la consigne,
`{{nom}}` reçoit la source (encadrée comme une donnée), `{{#nom}}…{{/nom}}` n'est gardé que si la
sortie est demandée, `{{output}}` reçoit la forme de la réponse attendue : un objet JSON dont les
clés sont exactement les sorties demandées, chacune un texte non vide. La réponse est validée par
le service (aucun fournisseur n'impose de schéma en génération de texte) ; une clôture de code
autour du JSON est tolérée, rien d'autre. Une réponse non conforme met la transformation en erreur
(`invalid_output`) et la réponse brute est gardée avec l'erreur (`error.raw`, 20 000 caractères au
plus), consultable dans la carte. Le résultat porte `outputs` ; `text` reste la sortie principale.
Une traduction est périmée si le texte, un champ source (le titre) ou une entrée appliquée du
glossaire — cherché dans le titre comme dans le texte — a changé. Un résultat d'avant (texte seul)
vaut sa sortie `text` et reste à jour tant que le bloc n'a pas de titre à traduire ; version 11 de
la base : deux colonnes ajoutées à `block_transforms` (`result_outputs`, `error_raw`), aucun
résultat réécrit.

Une
transformation que le profil ne déclare plus n'a plus de colonne : ses résultats gardés se lisent dans un
volet replié au bas des blocs qui en ont (« Résultats d'une ancienne version du profil »), d'où ils
se suppriment un à un ; elle ne se relance pas, et les exports ne les reprennent que sur demande
(`?retired=1`). Une transformation peut porter sur un champ gardé avec le bloc plutôt que sur son
texte (`"source": "title"` : traduire un titre) ; elle ne périme alors que si ce champ change. Le fournisseur et le modèle sont ceux de la demande, sinon ceux que déclare la
transformation, sinon ceux du document (en double passe : le fournisseur doublé et l'interprète).
`ollama`, `gemini`, `openai` et `mistral` (hors modèles d'OCR) transforment du texte ; `ollama-ocr`
non. Les garde-fous sont ceux de l'extraction : délai du profil, refus des modèles « cloud »
d'Ollama, clé résolue par le service, arrêt sur boucle de répétition, et un plafond de sortie
proportionné à la longueur du texte (deux jetons par caractère). Avec un modèle local, un bloc
trop long pour le contexte est refusé plutôt que tronqué.

#### Glossaire

Un profil peut porter un glossaire, `profiles/<id>/glossary.json`, que l'utilisateur tient
lui-même : les équivalents à employer pour le vocabulaire propre au fonds.

```json
[
  { "source": "отряд", "targets": { "fr": "troupe", "en": "troop" } },
  { "source": "волчата", "targets": { "fr": "louveteaux", "en": "wolf cubs" }, "note": "anglais à valider" }
]
```

Une transformation qui déclare `"glossary": true` et sa langue cible (`"language": "fr"`) reçoit
dans sa consigne, à l'endroit de `{{glossary}}` (sinon juste avant le texte), les entrées dont le
terme source figure dans le texte à traduire et qui ont un équivalent dans cette langue : une
ligne par terme (source → cible, note éventuelle), avec la consigne de les employer en accordant
le nombre et le genre, sans les appliquer à un homonyme. La comparaison ignore la casse et accepte
les formes fléchies simples (« отрядов », « Старшего Русского Скаута »). Sans terme utile, la
section est omise. Une langue absente de `targets` veut dire : pas de consigne pour ce terme dans
cette langue, le modèle traduit librement. Le fichier est validé au chargement (erreur nommant le
profil) ; ses valeurs ne peuvent contenir ni accolade ni saut de ligne.

L'empreinte d'une traduction tient compte des termes qui lui ont été joints : **modifier une
entrée appliquée à un bloc périme sa traduction dans la langue concernée**, et elle seule ; une
entrée absente du texte ne périme rien. L'écran des blocs montre, sous chaque traduction à jour,
un volet « Glossaire appliqué (n termes) » : les équivalents joints, et les termes présents
« sans équivalent fixé », avec un lien vers le glossaire du profil.

**Variantes.** Une entrée peut porter plusieurs graphies de son terme (`"variants": ["…"]`,
mêmes règles que `source`) : elle est reconnue si l'une d'elles figure dans le texte, et la ligne
jointe à la consigne cite la graphie rencontrée. Une graphie n'appartient qu'à une entrée.

```json
{ "source": "скаутмастер", "variants": ["скаутмастор"], "targets": { "fr": "scoutmestre", "en": "scoutmaster" } }
```

**Glossaire local et écran « Glossaire ».** Le fichier du profil est livré avec le dépôt et le
service ne l'écrit jamais. L'utilisateur tient par-dessus un glossaire local, gardé dans sa base
(table `glossary_entries`, version 13 du schéma) : une entrée locale de même terme remplace celle
du fichier, ou la désactive ; les autres s'ajoutent à la suite. « Ajouter » ne remplace jamais une
entrée qui porte déjà ce terme (refus, avec de quoi ouvrir l'entrée existante) : la remplacer,
c'est la modifier. Un glossaire porte au plus 600 graphies (termes et variantes), de 8 mots au plus. Les traductions n'emploient que
cette fusion, le glossaire effectif. L'écran (Réglages → Glossaires, ou le bouton « Glossaire du
profil » de l'onglet des blocs d'un document) liste les entrées avec leur origine (profil,
modifiée, locale, désactivée), les cherche, les ajoute, les modifie, les désactive, les supprime
ou revient à la valeur du profil. Avant d'enregistrer, il dit combien de traductions à jour
deviendront périmées ; rien n'est relancé automatiquement. Un essai de reconnaissance dit quelles
entrées sont reconnues dans une phrase collée, et sous quelle graphie, sans appeler de modèle.
« Exporter (JSON) » télécharge le glossaire effectif au format du fichier du profil, pour le
reporter dans le dépôt.

#### Gabarit de publication

`publish`, dans `profile.json`, décrit l'article de chaque langue de destination ; aucun champ
propre à un profil n'est dans le code.

```json
"publish": {
  "source": "ru", "dateField": "date", "numberField": "number",
  "languages": {
    "fr": {
      "title": ["Prikaz n° {number|number}", "{transform:fr.title}"],
      "body": [
        { "type": "text", "field": "text_old" }, { "type": "separator" },
        { "type": "heading", "sameAsTitle": true }, { "type": "text", "transform": "fr.text" }
      ],
      "categories": [{ "name": "Prikazy" }]
    }
  }
}
```

Une partie du corps peut être **repliée** : `{ "type": "details", "summary": "…", "body": [ … ] }`
rend `<details><summary>…</summary>…</details>`, son corps fait des mêmes parties (texte, intertitre,
séparateur ; pas de repli dans un repli). Le résumé est un texte fixe du profil, sur une ligne, échappé
comme tout texte.

Une **ligne** (`{ "type": "line", "templates": ["{signature}"], "align": "right" }`) rend un
paragraphe tiré du premier modèle applicable, comme un titre : omise quand rien ne la remplit,
attendue quand elle cite une traduction qui manque. `align` ne vaut que `"right"` et pose la classe
`has-text-align-right`, écrite par le service ; la ligne est échappée et n'est jamais du Markdown.

Un intertitre peut être **facultatif** (`{ "type": "heading", "templates": ["{title}"], "optional": true }`) :
il est omis quand aucun modèle ne s'applique, ou quand son texte répète le titre de l'article ou
l'intertitre juste avant lui. C'est ainsi que le titre propre d'un ordre numéroté ouvre son texte,
l'article étant intitulé par son numéro, sans se répéter quand ce titre est déjà celui de l'article.

Un titre ou un intertitre est une liste de modèles essayés dans l'ordre : le premier dont tous
les champs ont une valeur est retenu. Un modèle cite un champ gardé avec le bloc (`{number}`), son
numéro sans sa marque (`{number|number}` : « № 7а » donne « 7а », suffixe compris ; un champ qui n'a
pas la forme d'un numéro ne donne rien, et le modèle suivant s'applique) ou le résultat d'une
transformation (`{transform:resume}`) ou l'une de ses sorties nommées (`{transform:fr.title}`,
`"transform": "fr.text"`). Un gabarit qui cite une transformation ou une sortie que le profil ne
déclare pas, ou une transformation à sorties sans en nommer une, est refusé au chargement. Une
traduction à jour qui n'a pas la sortie citée (titre non demandé) laisse la place au modèle suivant.
Les parties du corps sont, dans l'ordre : un texte du bloc (`field` : le texte assemblé ou un texte
de `extraTextFields`) ou d'une transformation (`transform`), un séparateur, un intertitre.
`source` est la langue créée d'abord ; `dateField` le champ qui porte la date ; `numberField`
(facultatif) le champ qui porte le numéro du bloc : c'est de lui, et des modèles de titre qui ne
citent que lui, que vient le rapprochement avec un article déjà sur le site ; les rubriques sont
désignées par leur nom (`parent` : le nom de leur rubrique mère). Le gabarit est validé au
chargement : un champ, une transformation ou une forme inconnus empêchent le service de démarrer,
avec une erreur qui nomme le profil et le point en cause. Une langue dont un texte manque, est
incomplet, ou dont la traduction est absente, en erreur ou périmée, n'est pas publiée, et la
raison est donnée. Deux règles d'assemblage accompagnent le gabarit : `extraKeyFields` (champs
gardés avec le bloc comme les champs clés, sans entrer dans son titre affiché) et `blockLabel` (le
nom d'un bloc dans l'interface, par langue : `{"fr": {"one": "ordre", "other": "ordres"}}`).

Le profil `prikaz` (version 1.2.0) lit un recueil d'ordres imprimé en orthographe russe d'avant
la réforme. Les modèles lisent bien ces pages mais rendent du russe moderne : la consigne leur
demande donc le texte lu en russe moderne (`text`), puis, **dans le même appel**, sa réécriture mot
pour mot en orthographe ancienne (`text_old`). La réécriture se relit ainsi face à l'image de la
page, dans le formulaire de relecture, et ne coûte pas un second appel ; l'assemblage joint les
deux textes en parallèle et présente le second comme reconstruit. (Jusqu'à la version 1.0.0, c'était
une transformation du bloc assemblé, `old-orthography` : ses résultats restent consultables.)
Dans ce recueil, la date et le lieu d'un ordre sont le plus souvent imprimés à la FIN de son
texte : ils appartiennent au segment où leurs lignes figurent, y compris une « suite », restent
dans le texte, et sont recopiés dans `date` (JJ/MM/AAAA quand elle se lit en entier) et `place`
(forme usuelle en français). Chaque segment dit s'il poursuit la page précédente
(`continues_previous`, premier segment seulement) et s'il se poursuit à la suivante
(`continues_next`, dernier segment seulement) : ordre entier, début, milieu ou fin. Les pages lues
avec la version 1.0.0, sans `continues_next` ni `text_old`, restent lisibles, assemblables et
relisibles : la case est proposée décochée, le texte ancien du bloc est dit incomplet pour ces pages.

Depuis la version 1.2.0, chaque segment porte aussi `title_old` (son titre en orthographe
ancienne, vide sans titre propre), et le profil déclare la publication dans trois langues. Site
russe : titre « Приказъ № 86. » (le titre ancien pour un texte sans numéro), texte ancien, ligne,
intertitre « Приказ № 86 », texte moderne. Sites français et anglais : « Prikaz n° 86 » et
« Prikaz No. 86 » (le titre traduit pour un texte sans numéro), texte ancien, ligne, le même
intertitre, puis la traduction. Rubriques : « Приказы » en russe (une sous-rubrique propre au
site s'ajoute dans la destination), « Prikazy » en français et en anglais ; date de publication :
celle de l'ordre. Depuis la version 1.3.0, il y a UNE traduction par langue (`fr`, `en`) : titre et
texte sont rendus ensemble, par un seul appel (sorties `title` et `text`) ; le titre n'est demandé
que si l'ordre a un titre propre, et un ordre numéroté reste titré par son numéro. Les anciennes
transformations `title-fr` et `title-en` ne sont plus déclarées : leurs résultats restent lisibles
dans le volet des résultats d'une ancienne version. Ce sont des
transformations du bloc assemblé : un ordre entier, texte russe moderne en entrée, fidèle, sans
résumé ni ajout, noms propres translittérés à l'usage de la langue, « Prikaz » gardé pour
« Приказ », avec le glossaire du profil. Les pages lues en 1.1.0, sans `title_old`, restent
lisibles, relisibles et assemblables.

Depuis la version 1.4.0, un ordre long reste UN ordre et garde sa mise en forme :

- **Un segment par ordre, jamais par section.** Seul l'en-tête d'un ordre (« Приказ № … ») en ouvre
  un. Sa date, son lieu ou sa signature le closent (`closingFields`, l'un des trois suffit) ; avec
  `openUntilClosed`, tout segment sans en-tête lu avant cette fin lui est rattaché, même si la lecture
  l'a découpé à ses intertitres. Un nouvel en-tête qui arrive avant toute fin ouvre son ordre, et le
  précédent est signalé (« sa fin n'a peut-être pas été lue »).
- **Mise en forme en Markdown**, sous-ensemble fermé, identique dans `text`, `text_old` et les
  traductions : intertitres `#`, `##`, `###` selon la hiérarchie imprimée, `*italique*`, `**gras**`
  (espacement et petites capitales d'emphase compris), remarques mises en avant (« Замечание »,
  « Примечание ») en citation `>`. Les listes restent du texte, chaque élément sur sa ligne avec sa
  marque imprimée (« I. », « 1. », « а) ») : la syntaxe de liste de Markdown renuméroterait et ne
  connaît ni les chiffres romains ni les lettres cyrilliques. Un `*`, `#` ou `>` imprimé s'écrit
  `\*`, `\#`, `\>`. Aucun HTML.
- **À l'écran**, ces textes se lisent mis en forme (onglet des ordres, aperçu de publication, cartes
  de traduction). À la relecture d'une page, chaque champ en Markdown a une bascule « Aperçu /
  Modifier » : l'aperçu par défaut, la saisie en Markdown brut ; la valeur enregistrée est toujours
  celle de la saisie.
- **À la publication**, le service convertit ce Markdown en HTML (`<h3>` à `<h5>`, `<em>`,
  `<strong>`, `<blockquote>`), après échappement de tout le texte : aucune balise, aucun code entre
  crochets, aucune adresse ne vient du texte lui-même. Un Markdown mal formé reste du texte.
- **Forme des articles.** Sites français et anglais : la langue du site seule (titre et traduction),
  rien en russe. Site russe : titre « Приказ № 86 » (le titre de l'ordre pour un texte sans numéro),
  texte en russe moderne, puis l'orthographe d'origine repliée sous « Текст в дореформенной
  орфографии » (intertitre « Приказъ № 86. », texte ancien ; sans numéro ni titre ancien, l'intertitre
  est omis). Un article déjà en ligne sous l'ancien
  titre « Приказъ № 86. » est toujours rapproché de son ordre par son numéro ; son contenu n'est
  remplacé qu'à la publication suivante.

Depuis la version 1.5.0, la signature d'un ordre revient dans ses articles. Chaque segment signé
porte `signature` et `signature_old` (la même, mot pour mot, en orthographe d'origine ; vide sans
signature) ; les deux sont gardées avec le bloc (`extraKeyFields`), et `signature` reste un champ de
fin. Les traductions ont une sortie de plus, `signature`, demandée seulement pour un ordre signé :
fonction traduite, nom translittéré, glossaire appliqué ; la traduction déjà faite d'un ordre signé
devient périmée. Dans l'article, la signature est le dernier paragraphe de chaque texte, à droite :
en russe, la moderne après le texte moderne et l'ancienne à la fin du texte replié ; en français et
en anglais, la traduite après la traduction. Sans signature, rien ; signée mais pas encore traduite,
la langue attend, comme pour un titre. Les pages lues avant la version 1.5.0, sans `signature_old`,
restent lisibles, relisibles et assemblables : leur article russe porte la signature moderne seule.

Les pages lues avant la version 1.4.0 restent assemblables : leurs segments de section rejoignent
leur ordre, mais leurs intertitres (rangés alors dans `title`) ne sont pas dans le texte ; les relire
ou les relancer les y remet.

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
