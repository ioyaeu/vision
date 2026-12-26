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

#### Scenario: Date absente ou illisible
- **WHEN** le champ de date du bloc est vide ou ne se lit pas comme une date
- **THEN** le bloc n'est pas publié, la raison est donnée, et aucune date n'est inventée

#### Scenario: Rubrique absente du site
- **WHEN** une rubrique du gabarit n'existe pas sur le site
- **THEN** elle n'est créée qu'avec une confirmation explicite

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
