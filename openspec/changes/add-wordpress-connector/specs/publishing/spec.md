## ADDED Requirements

### Requirement: Destination WordPress
Le système SHALL enregistrer une destination WordPress (adresse, compte, mot de passe d'application) et vérifier la connexion sans rien écrire sur le site.

#### Scenario: Jeton enregistré
- **WHEN** un mot de passe d'application est saisi
- **THEN** il est chiffré avant d'être écrit et n'est jamais rendu par l'API ni journalisé

#### Scenario: Test de connexion
- **WHEN** la connexion est testée
- **THEN** le résultat nomme le compte reconnu et ses droits, ou la cause de l'échec

#### Scenario: Correspondance des sites
- **WHEN** la connexion est testée
- **THEN** le résultat dit, pour chaque langue, si la correspondance entre le chemin du site et son identifiant dans le réseau est vérifiée, non vérifiée ou contradictoire

#### Scenario: Adresse modifiée alors que des articles y sont rattachés
- **WHEN** l'adresse d'une destination est modifiée alors que des articles publiés y sont rattachés
- **THEN** la modification est refusée avec le nombre de ces liens et la façon de les oublier, et rien ne change tant qu'ils existent

#### Scenario: Détection des sites
- **WHEN** l'utilisateur demande de détecter les sites avec l'adresse, le compte et le mot de passe d'application
- **THEN** le service propose, pour chaque site du réseau de la même origine, son chemin, son identifiant, son nom et la langue lue sur sa page d'accueil, sans rien écrire sur le site ni rien enregistrer

#### Scenario: Site qui ne se laisse pas lister
- **WHEN** le site n'offre pas la liste de ses sites
- **THEN** une erreur explicite le dit, et la saisie à la main reste possible, avec une aide qui dit où trouver l'identifiant de site

#### Scenario: Ligne de site incomplète
- **WHEN** une ligne du tableau des sites a un champ rempli mais pas de langue, de chemin valide ou d'identifiant
- **THEN** l'enregistrement est bloqué, le champ en cause est signalé et reçoit le focus, et aucune saisie n'est abandonnée en silence

#### Scenario: Site principal
- **WHEN** le chemin d'un site est « / » ou vide
- **THEN** il désigne le site principal, et l'écran l'affiche comme tel

#### Scenario: Refus du service
- **WHEN** le service refuse l'enregistrement d'une destination
- **THEN** son message exact s'affiche à côté du champ qu'il nomme, et un second enregistrement corrigé réussit sans recharger la page

#### Scenario: Test sur un état non enregistré
- **WHEN** un mot de passe d'application est saisi mais pas enregistré, ou qu'aucun n'est enregistré
- **THEN** le test de connexion est désactivé, avec la raison affichée à côté

#### Scenario: Adresse ou compte modifiés
- **WHEN** l'origine de l'adresse ou le compte d'une destination change
- **THEN** le jeton enregistré est effacé dans la même écriture, la réponse et l'écran le signalent, et rien n'est envoyé au nouvel hôte

#### Scenario: Jeton d'une autre origine
- **WHEN** l'adresse ou le compte gardés avec un jeton ne sont plus ceux pour lesquels il a été chiffré
- **THEN** le jeton ne se déchiffre pas, et aucune requête ne part

#### Scenario: Site qui redirige
- **WHEN** le site répond par une redirection vers un autre hôte
- **THEN** elle n'est pas suivie, et le jeton n'est envoyé à aucun autre hôte

#### Scenario: Destination sans HTTPS
- **WHEN** l'adresse d'une destination n'est pas en HTTPS
- **THEN** elle est refusée

### Requirement: Publication en brouillon
Le système SHALL créer les articles en brouillon et MUST NOT les mettre en ligne sans une action explicite de l'utilisateur.

#### Scenario: Première publication
- **WHEN** un bloc est publié vers une destination
- **THEN** un brouillon est créé dans chaque langue prévue, avec le titre, le corps, la date et les rubriques du gabarit

#### Scenario: Article mis à jour à la main sur le site
- **WHEN** l'état est actualisé et qu'un article envoyé par l'application, modifié sur le site ou à mettre à jour, porte le titre, le jour, le contenu (à la réécriture du site près) et toutes les rubriques qui seraient envoyés, commentaires et rétroliens fermés, quelles que soient les rubriques que le site lui a données en plus
- **THEN** il est enregistré comme envoyé et n'est plus dit modifié ni à mettre à jour, sans aucune écriture sur le site ; un article retouché autrement (texte, rubrique de l'application retirée, commentaires rouverts), ou rattaché sans avoir été envoyé, garde son état, et un envoi continue de demander confirmation

#### Scenario: Classement fait à la main sur le site
- **WHEN** un article déjà envoyé, rangé sur le site dans d'autres rubriques, est mis à jour
- **THEN** ses rubriques du site sont gardées et celles de l'application s'y ajoutent ; seul un brouillon créé vide par le module de langues, jamais touché, voit sa rubrique par défaut remplacée

#### Scenario: Ordre qui porte un numéro et un titre
- **WHEN** un bloc a un numéro et un titre propre, et que le gabarit déclare un intertitre facultatif tiré de ce titre
- **THEN** l'article est intitulé par son numéro et son texte s'ouvre sur le titre propre, dans chaque langue ; un bloc sans titre propre, ou dont le titre est déjà celui de l'article, n'a pas cet intertitre

#### Scenario: Date absente ou illisible
- **WHEN** le champ de date du bloc est vide ou ne se lit pas comme une date
- **THEN** le bloc n'est pas publié, la raison est donnée, et aucune date n'est inventée

#### Scenario: Rubrique absente du site
- **WHEN** une rubrique du gabarit n'existe pas sur le site
- **THEN** elle n'est créée qu'avec une confirmation explicite

#### Scenario: Rubrique renommée sur le site
- **WHEN** le gabarit déclare le slug d'une rubrique et que celle-ci a changé de nom sur le site
- **THEN** elle est retrouvée par ce slug, sous sa rubrique mère, avant toute recherche par nom exact

#### Scenario: Slug déclaré, articles déjà envoyés
- **WHEN** un slug est ajouté à une rubrique du gabarit
- **THEN** aucun article déjà envoyé ne devient « à mettre à jour »

#### Scenario: Échec en cours d'envoi
- **WHEN** l'envoi échoue ou le service s'arrête après la création d'un brouillon
- **THEN** la reprise poursuit sur ce brouillon et n'en crée pas un second

#### Scenario: Article qui n'est plus un brouillon
- **WHEN** l'article d'un bloc est en ligne, programmé, privé ou en attente sur le site
- **THEN** son contenu n'est remplacé qu'avec une confirmation distincte donnée à chaque envoi, et ni sa date ni son statut ne sont envoyés

#### Scenario: Article programmé
- **WHEN** un article programmé est mis à jour avec un bloc dont la date est passée
- **THEN** il reste programmé à la même date et n'est pas mis en ligne

#### Scenario: Statut changé pendant l'envoi
- **WHEN** le statut ou la date de modification de l'article changent entre sa relecture et l'écriture
- **THEN** rien n'est écrit et l'envoi le signale

#### Scenario: Envoi groupé
- **WHEN** tous les blocs prêts sont publiés et que l'un d'eux a un article qui n'est plus un brouillon
- **THEN** cet article est nommé avant l'envoi et ne part pas sans sa confirmation

### Requirement: Date perdue à la mise en ligne
Le système SHALL signaler les articles en ligne qu'il a créés et dont la date envoyée a été remplacée par le jour de leur mise en ligne, et MUST NOT écrire sur le site pour les corriger sans une demande explicite.

#### Scenario: Mise en ligne groupée sur le site
- **WHEN** des brouillons ont été mis en ligne par une modification groupée, qui remplace leur date, puis que l'état est actualisé
- **THEN** l'écran compte ces articles, montre pour chacun le jour du site et le jour attendu, et propose de rétablir les dates

#### Scenario: Dates rétablies
- **WHEN** l'utilisateur demande de rétablir les dates
- **THEN** l'ancienne et la nouvelle date de chaque article lui sont montrées ; après son accord, chaque article est relu, puis seule sa date repart : celle du bloc si toutes ses pages sont relues, sinon celle qui avait été envoyée ; ni son texte, ni son statut, ni ses rubriques ne changent

#### Scenario: Page relue autrement depuis l'envoi
- **WHEN** une page relancée donne au bloc une autre date, pas encore relue
- **THEN** c'est la date envoyée qui est remise, jamais la nouvelle

#### Scenario: Date choisie sur le site
- **WHEN** la date du site est antérieure au jour où l'application a envoyé la sienne
- **THEN** elle n'est pas tenue pour perdue

#### Scenario: Lien touché pendant l'écriture
- **WHEN** un envoi, un rattachement, un oubli ou une actualisation est demandé pendant le rétablissement
- **THEN** il est refusé en conflit, et le rétablissement ne réécrit jamais un lien disparu ou remplacé

#### Scenario: Article laissé tel quel
- **WHEN** un article n'est pas daté (il a changé, n'est plus en ligne, contient un cadre ou un script que le compte ne peut pas réenregistrer, ou le site refuse)
- **THEN** la raison est dite, et le rétablissement s'arrête si le site a retiré un article de la ligne ou changé son contenu

#### Scenario: Article envoyé avant ce suivi
- **WHEN** la date envoyée n'a pas été gardée
- **THEN** la date du bloc vaut si toutes ses pages sont relues ou si l'article serait renvoyé à l'identique, et un renvoi du contenu n'efface pas le signalement

#### Scenario: Article qui n'est pas concerné
- **WHEN** l'article est un brouillon, programmé, privé, en attente, rattaché, ou que la date de son bloc est à venir
- **THEN** sa date n'est jamais écrite

#### Scenario: Fuseau du site
- **WHEN** le site rend une autre heure pour le même jour
- **THEN** la date n'est pas tenue pour perdue

### Requirement: Sans doublon
Le système SHALL mettre à jour l'article existant d'un bloc au lieu d'en créer un second, et reconnaître un article déjà présent sur le site.

#### Scenario: Republication
- **WHEN** un bloc déjà publié est publié de nouveau après correction
- **THEN** son article est mis à jour et aucun autre n'est créé

#### Scenario: Article déjà en ligne
- **WHEN** le site contient déjà un article dont le titre a la forme d'un titre d'ordre du gabarit, avec le même numéro complet et la même date
- **THEN** l'application propose de le rattacher ou de créer quand même, et ne crée rien sans confirmation

#### Scenario: Numéro à suffixe
- **WHEN** le numéro d'un bloc porte un suffixe (« № 7а »)
- **THEN** il est repris tel quel dans les titres de toutes les langues et n'est pas rapproché de l'article du numéro sans suffixe

#### Scenario: Titre libre contenant un chiffre
- **WHEN** un bloc sans numéro a un titre qui contient un chiffre
- **THEN** il n'est rapproché que d'un article de titre identique et de même date

#### Scenario: Reprise après une réponse perdue
- **WHEN** la réponse d'une création est perdue et que le brouillon existe sur le site
- **THEN** la reprise le reconnaît, entités du titre comprises, et n'en crée pas un second

#### Scenario: Article déjà lié à un autre bloc
- **WHEN** un article du site est déjà celui d'un autre bloc
- **THEN** il n'est pas rattaché une seconde fois

#### Scenario: Lien orphelin
- **WHEN** un lien dont le bloc n'existe plus est oublié
- **THEN** c'est ce lien-là qui est supprimé, pas celui du bloc qui porte le même identifiant

#### Scenario: Rattachement pendant un envoi
- **WHEN** un article est rattaché à un bloc pour lequel une demande attend ou tourne
- **THEN** le rattachement est refusé

#### Scenario: Article rattaché
- **WHEN** un article existant a été rattaché à un bloc
- **THEN** il n'est pas modifié sans une confirmation distincte

#### Scenario: Article modifié sur le site
- **WHEN** l'article a été modifié sur le site depuis le dernier envoi
- **THEN** il n'est pas écrasé sans confirmation

### Requirement: Gabarit par langue
La forme d'un article MUST venir du gabarit du profil, par langue, sans champ propre à un profil dans le code.

#### Scenario: Trois langues
- **WHEN** le gabarit prévoit trois langues
- **THEN** chaque article porte le texte commun en haut et, en dessous, le texte de sa langue

#### Scenario: Texte manquant ou périmé
- **WHEN** le texte d'une langue manque ou est périmé
- **THEN** l'article de cette langue n'est pas publié, et la raison est affichée

### Requirement: Contenu inoffensif
Tout texte venu d'un document ou d'un modèle MUST être échappé avant d'être placé dans le contenu d'un article.

#### Scenario: Texte contenant du balisage
- **WHEN** un texte lu contient du HTML ou un code de thème
- **THEN** il apparaît tel quel dans l'article, sans être interprété

#### Scenario: Code entre crochets
- **WHEN** un texte lu contient un code de thème ou de module entre crochets
- **THEN** les crochets sont neutralisés et le site n'exécute rien

#### Scenario: Adresse seule dans un paragraphe
- **WHEN** un paragraphe, un titre ou un intertitre contient une adresse web, seule ou non
- **THEN** elle est neutralisée et le site n'embarque aucun contenu

#### Scenario: Titre démesuré
- **WHEN** le titre d'une langue dépasse 300 caractères
- **THEN** cette langue n'est pas publiée et la raison est donnée

### Requirement: Liaison des langues
Le système SHALL relier entre eux les articles d'un même bloc quand le site le permet, et signaler toute liaison non faite.

#### Scenario: Article source absent
- **WHEN** l'article de la langue source n'existe pas encore
- **THEN** les autres langues ne sont pas créées, et la raison est donnée

#### Scenario: Liaison impossible
- **WHEN** le module de langues refuse ou ne permet pas la liaison
- **THEN** les articles restent créés et la liaison est signalée comme à faire

#### Scenario: Identifiant de site mal réglé
- **WHEN** l'identifiant rendu par la liaison ne désigne pas, sur le site visé, le brouillon provisoire tout juste créé
- **THEN** rien n'est écrit sur ce site, et l'erreur nomme le réglage en cause

#### Scenario: Réponse de la liaison perdue
- **WHEN** la liaison a créé son brouillon mais que sa réponse s'est perdue ou que le service s'est arrêté
- **THEN** la reprise retrouve ce brouillon sur le site cible et poursuit sur lui, sans second article ni brouillon orphelin

#### Scenario: Brouillon provisoire d'un autre ordre de même titre
- **WHEN** un brouillon provisoire de même titre, laissé par un autre bloc, était sur le site cible avant la demande de liaison
- **THEN** il n'est jamais adopté, ni à la reprise ni après un refus « existe déjà », et rien n'y est écrit : seul un brouillon apparu depuis le relevé du site pris avant la demande (plus grand identifiant d'article, à défaut brouillons déjà présents) peut l'être, sans dépendre de l'horloge du site

#### Scenario: Traduction déjà existante
- **WHEN** le module répond que la traduction existe déjà
- **THEN** aucun article non relié n'est créé : le brouillon lié est retrouvé, ou l'envoi s'arrête avec une erreur explicite

#### Scenario: Brouillon provisoire repris à la main
- **WHEN** le brouillon provisoire d'un envoi interrompu a été complété, mis en ligne ou programmé sur le site
- **THEN** il n'est pas écrasé sans confirmation

### Requirement: Publication au niveau du bloc
L'interface SHALL proposer la publication sur le bloc assemblé, dans un écran du document dont les onglets dépendent de ce que le profil déclare.

#### Scenario: Profil sans publication
- **WHEN** le profil d'un document ne déclare aucune publication
- **THEN** aucun élément de publication n'est affiché pour ce document

#### Scenario: État par langue
- **WHEN** l'onglet de publication d'un document est ouvert
- **THEN** chaque bloc montre, pour chaque langue, où en sont sa traduction et son article

#### Scenario: Une carte par langue
- **WHEN** l'onglet des blocs d'un document est ouvert sur un écran large
- **THEN** chaque bloc montre côte à côte le texte lu et une carte par langue, avec le titre qu'aura l'article, la traduction, son état et un seul bouton, sans qu'une carte passe sous une autre

#### Scenario: Consentement à la transmission
- **WHEN** les traductions d'un document partent vers un fournisseur distant
- **THEN** le consentement est demandé une fois par écran et par fournisseur, dans un bandeau qui le nomme avec son modèle, et aucun bouton de traduction ne transmet rien avant

#### Scenario: Traduction par lot
- **WHEN** l'utilisateur demande de traduire tous les blocs complets
- **THEN** seules les traductions manquantes, périmées ou en erreur sont mises en file, et les blocs incertains ou incomplets sont laissés de côté et nommés, sauf demande explicite

#### Scenario: Premier envoi vers une destination
- **WHEN** un envoi est demandé pour la première fois sur l'écran
- **THEN** le bouton nomme la destination vers laquelle le texte part

#### Scenario: Bloc non relu ou incertain
- **WHEN** un bloc est incertain ou qu'une de ses pages n'est pas relue
- **THEN** sa publication demande une confirmation explicite qui en donne la raison

### Requirement: Glossaire du profil
Un profil SHALL pouvoir porter un glossaire dont les équivalents sont joints à la consigne des traductions qui le demandent, pour les seuls termes présents dans le texte.

#### Scenario: Terme présent dans le texte
- **WHEN** un terme du glossaire figure dans le texte d'un bloc, sous une forme fléchie ou non, et qu'il a un équivalent dans la langue visée
- **THEN** la consigne de la traduction reçoit cet équivalent, avec l'instruction de l'employer

#### Scenario: Aucun terme utile
- **WHEN** aucun terme du glossaire ne figure dans le texte
- **THEN** la consigne ne porte pas de section de glossaire

#### Scenario: Entrée appliquée modifiée
- **WHEN** une entrée du glossaire appliquée à un bloc est modifiée
- **THEN** la traduction de ce bloc dans la langue concernée est signalée comme périmée

#### Scenario: Glossaire invalide
- **WHEN** le fichier du glossaire est mal formé ou qu'une valeur contient une accolade
- **THEN** le service refuse de démarrer, avec une erreur qui nomme le profil

### Requirement: Traduction par langue, titre et texte ensemble
Une transformation SHALL pouvoir déclarer plusieurs sorties nommées, produites par un seul appel au modèle et validées avant d'être gardées.

#### Scenario: Un appel par langue
- **WHEN** la traduction d'un bloc qui porte un titre est demandée dans une langue
- **THEN** le titre et le texte sont traduits par un seul appel, et gardés comme deux sorties du même résultat

#### Scenario: Ordre numéroté sans titre propre
- **WHEN** le bloc a un numéro et pas de titre propre
- **THEN** la consigne ne demande pas de titre, la sortie du titre reste vide, et l'article est titré à partir du numéro

#### Scenario: Réponse non conforme
- **WHEN** la réponse du modèle n'est pas un objet JSON aux clés demandées, chacune un texte non vide
- **THEN** la traduction est en erreur, rien n'est gardé comme résultat, et la réponse brute est conservée avec l'erreur

#### Scenario: Sortie inconnue dans le gabarit
- **WHEN** le gabarit de publication d'un profil cite une sortie qu'aucune transformation ne déclare
- **THEN** le profil est refusé au chargement, avec une erreur qui nomme la sortie

#### Scenario: Titre source modifié
- **WHEN** le titre d'un bloc, son texte ou une entrée appliquée du glossaire change
- **THEN** la traduction de ce bloc est signalée comme périmée

#### Scenario: Ancien résultat
- **WHEN** un résultat gardé date d'avant les sorties nommées
- **THEN** il reste lisible, vaut le texte seul, et n'est pas périmé de ce seul fait
