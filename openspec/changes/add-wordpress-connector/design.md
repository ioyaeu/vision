## Context

Constaté sur le site de destination, en lecture : un multisite WordPress de trois sites (français à la racine, russe, anglais), le module Multisite Language Switcher (routes REST `msls/v1/create-translation` et `untranslated-posts`), le thème Avada. Sur 87 articles, un seul contient un code du constructeur de pages ; les ordres existants sont du texte en paragraphes, une ligne horizontale et un intertitre. Leur date de publication est la date de l'ordre. Les mots de passe d'application sont activés. Les rubriques d'ordres n'existent que sur le site russe.

## Goals / Non-Goals

Goals : publier un ordre dans les trois langues sans ressaisie, sans doublon, en gardant la main sur la mise en ligne.
Non-Goals : piloter le thème, reproduire une mise en page du constructeur.

## Decisions

### D1. API REST et mot de passe d'application
Appels à l'API standard de WordPress, authentifiés par un mot de passe d'application d'un compte dédié au rôle Éditeur sur chaque site. Le jeton est saisi dans les réglages, chiffré dans le coffre, jamais rendu ni journalisé. HTTPS exigé pour une destination.
Précisions de l'implémentation : authentification HTTP Basic en en-tête seulement ; aucune redirection n'est suivie vers un autre hôte, et aucune écriture n'est rejouée après une redirection ; délai de 30 s par appel, réponse plafonnée à 2 Mo ; d'une réponse d'erreur du site, seul son code (« rest_cannot_create ») est repris, s'il en a la forme. Une destination et son jeton ne s'écrivent que depuis le poste du service, comme les clés d'API. Le test de connexion interroge chaque site associé à une langue (les rôles sont propres à chaque site du réseau). HTTP n'est admis que vers la boucle locale, par une option réservée aux essais (faux site), jamais par la configuration.
Alternatives écartées : piloter l'interface d'administration (fragile) ; un compte administrateur (droits excessifs) ; XML-RPC (obsolète).

### D2. Contenu simple, sans code de thème
Le corps est du HTML élémentaire : paragraphes, `<hr />`, `<h2>`. Le thème habille à l'affichage. Tout texte venu d'un document est échappé avant d'être placé dans le HTML, crochets compris (`&#91;`, `&#93;`) : l'essai du 26/12/2026 a montré qu'un code de thème écrit entre crochets dans le texte est exécuté par le site, alors que le balisage HTML échappé s'affiche tel quel. Commentaires et rétroliens fermés explicitement, comme sur les ordres existants.
Le titre est échappé de la même façon. Les caractères échappés : `& < > " '` et les crochets ; une entité déjà présente dans le texte est donc montrée telle qu'elle est écrite.
Alternative écartée : produire les codes du constructeur Avada, inutiles ici et liés à un thème.

### D3. Gabarit de publication dans le profil
`publish` dans `profile.json` décrit, pour chaque langue de destination : le titre, le corps (parties ordonnées : champ de texte, séparateur, intertitre), la date (champ du bloc) et les rubriques par leur nom. Aucun champ propre à `prikaz` dans le code.
Précisions : un titre ou un intertitre est une liste de modèles essayés dans l'ordre (« {number} », « {number|digits} », « {transform:title-fr} ») ; le premier dont tous les champs ont une valeur est retenu. La date se lit `JJ/MM/AAAA` et devient une date à midi ; absente ou illisible, la publication du bloc est refusée avec la raison : aucune date n'est inventée (la « date du jour » envisagée d'abord est abandonnée). Le gabarit est validé au chargement du profil. Deux règles d'assemblage l'accompagnent : `extraKeyFields` (champs gardés avec le bloc sans entrer dans son titre : `title`, `title_old`) et `blockLabel` (nom d'un bloc dans l'interface). Une rubrique propre à un site (sous-rubrique russe) se déclare dans la destination, pas dans le profil.
Pour `prikaz` : titre russe en orthographe ancienne (« Приказъ № 86. », ou le titre ancien de l'ordre sans numéro), « Prikaz n° 86 » en français, « Prikaz No. 86 » en anglais ; rubrique « Prikazy » en français et en anglais ; date de l'ordre dans les trois langues.

### D4. Brouillon d'abord
Un article est créé avec le statut brouillon. La mise en ligne reste un geste de l'utilisateur, sur le site. Rien n'est publié automatiquement, et ce changement n'offre aucun bouton de mise en ligne : une mise à jour n'envoie jamais de statut.

### D5. Sans doublon
L'application garde, par bloc et par langue, l'identifiant de l'article distant et l'empreinte de ce qui a été envoyé. Republier met l'article à jour. Avant une première création, elle cherche sur le site un article de même numéro et de même date dans la rubrique : s'il existe, elle propose de le rattacher au lieu de créer. Un article modifié sur le site depuis le dernier envoi n'est pas écrasé sans confirmation.
Précisions : l'identité du bloc est celle des transformations (`blockKeys`). La comparaison porte sur le numéro tiré du titre (« Приказъ № 86. », « Приказ № 86 », « Prikaz n° 86 ») et sur le jour de publication ; sans numéro, sur le titre entier. Un article rattaché n'est modifié qu'après une confirmation distincte (la même que pour un article modifié sur le site). Un article disparu du site n'est pas recréé d'office : le lien doit d'abord être oublié. Lire l'état d'un document n'appelle jamais le site ; « Actualiser depuis le site » relève, sur demande, statut et date de modification. Un lien dont le bloc n'existe plus (en-tête corrigé à la relecture) est listé à part : il n'est attribué à aucun autre bloc.

### D6. Traductions sur l'ordre assemblé
Les versions française et anglaise sont des transformations du bloc (mécanisme existant) : un ordre entier, texte seul, un appel par langue. Elles sont relues dans l'écran des blocs avant publication ; une traduction périmée bloque la publication de sa langue.
Précisions : le titre d'un texte sans numéro est traduit par une transformation qui porte sur un champ du bloc (`"source": "title"`), et ne périme que si ce champ change. Un glossaire par profil (`glossary.json`, tenu par l'utilisateur) fixe les équivalents du vocabulaire du fonds : seuls les termes présents dans le texte sont joints à la consigne, comme une instruction et non comme une donnée de document ; l'empreinte d'une traduction en tient compte, si bien que modifier une entrée appliquée périme la traduction de la langue concernée. Il n'y a pas d'état « relu » propre à une traduction : la case « traduction à relire » désigne une traduction périmée.
Alternative écartée : traduire page par page, qui coupe les phrases aux sauts de page.

### D7. Liaison des langues
Constaté par essai le 26/12/2026 : `POST msls/v1/create-translation` (article source, site source, site cible) crée sur le site cible un brouillon relié à la source, titré « From ru: … », avec le contenu copié, la date du jour et la rubrique par défaut. Une seconde création vers le troisième site relie les trois articles entre eux, dans les deux sens. Mettre ensuite le brouillon à jour par l'API (titre, contenu, date, rubriques) conserve les liens ; supprimer les articles retire les liens. Le déroulé est donc : créer l'article russe, créer ses deux traductions par cette route, puis les mettre à jour. L'état est enregistré dès que la route a répondu (brouillon « provisoire »), avant la mise à jour : un échec entre les deux se reprend sur ce brouillon, sans en créer un autre. Tant que l'article de la langue source n'existe pas (bloqué, à rattacher, en échec), les autres langues attendent. Si la route manque ou refuse, l'article est créé directement et la liaison est signalée « à faire ». La route ne relie pas deux articles déjà existants : pour un ordre déjà en ligne dans une seule langue, les autres langues sont créées à partir de lui ; relier deux articles existants reste « à faire à la main ».

### D8. Rubriques
Les rubriques nommées par le gabarit sont cherchées sur chaque site, par leur nom exact et leur rubrique mère ; une rubrique absente n'est créée qu'avec une confirmation explicite passée dans la demande.

### D9. Place dans l'interface
Trois niveaux, chacun son geste : la page (lire, relire), le bloc assemblé (traduire, publier), le document (suivre). La publication appartient au bloc et n'apparaît pas dans l'écran de relecture d'une page.
- Un écran « document » (`#/documents/<id>`), ouvert depuis la file, avec des onglets selon ce que le profil déclare : Pages (toujours), Blocs sous le libellé du profil (si `assembly`), Publication (si `publish`). Un profil sans assemblage ni publication ne montre que Pages. L'en-tête résume : pages, blocs, publiés.
- Onglet Publication : un tableau, une ligne par bloc, une colonne « relecture » puis une colonne par langue. Chaque case donne l'état de la langue (à traduire, traduction à relire, prête, brouillon sur le site, en ligne, modifiée sur le site, rattachée). Un clic ouvre le bloc dans cette langue, présenté comme sur le site (texte commun, séparateur, texte de la langue), avec « Traduire », « Publier en brouillon », « Voir sur le site ».
- Le premier envoi de l'écran vers une destination se fait par un bouton qui la nomme (« Envoyer à … »), comme pour un fournisseur distant ; l'aperçu du bloc est rendu en texte seul, jamais en injectant le HTML de l'article.
- Les publications passent par la file existante, après les essais de pages et les transformations ; elles s'annulent et reprennent après un arrêt.
- Un bloc incertain ou dont une page n'est pas relue ne se publie pas sans confirmation explicite. Publication d'un bloc, ou « publier en brouillon tous les blocs prêts » avec la liste affichée avant l'envoi.
- Réglages : section « Destinations » sous les fournisseurs (adresse, compte, jeton, test, correspondance des sites par langue).
- File : un compteur sur la ligne du document (« 5 ordres, 2 publiés »), qui mène à l'écran du document. La barre de navigation ne change pas.
Alternative écartée : une entrée « Publication » au premier niveau, visible aussi pour un profil qui ne publie rien.

## Risks / Trade-offs

- [La route de liaison crée d'abord un brouillon au titre et à la date provisoires] → mise à jour immédiate ; en cas d'échec entre les deux appels, le brouillon provisoire est repris ou supprimé à la reprise, jamais laissé en double.
- [Réglages du thème propres à un article non visibles par l'API] → essai fait : un brouillon créé par l'API a le même rendu et les mêmes classes qu'un ordre saisi à la main.
- [Jeton valable sur les trois sites avec les droits d'un Éditeur] → compte dédié, jeton révocable, brouillons seulement.
- [Dates de publication anciennes (années 1920)] → déjà pratiqué sur le site ; vérifier le tri et les archives du thème.

## Open Questions

- Faut-il publier aussi les textes sans numéro (avant-propos, lettres) ?
- La signature d'un ordre : dans le corps, comme aujourd'hui, ou dans un champ à part ?
