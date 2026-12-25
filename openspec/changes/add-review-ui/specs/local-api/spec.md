## ADDED Requirements

### Requirement: Interface servie par le service
Le service SHALL servir l'interface web à la racine et ses fichiers sous `/assets/`, avec une politique de sécurité de contenu qui interdit les scripts et les styles en ligne et toute ressource externe.

#### Scenario: Page d'accueil
- **WHEN** un navigateur demande `/`
- **THEN** il reçoit l'interface et l'en-tête de politique de sécurité

#### Scenario: Chemin hors du dossier
- **WHEN** un chemin sous `/assets/` tente de sortir du dossier de l'interface
- **THEN** la réponse est « introuvable »

### Requirement: Image d'une page
L'API SHALL rendre l'image de la page d'un travail, avec son type réel.

#### Scenario: Image d'un travail
- **WHEN** l'image d'un travail existant est demandée
- **THEN** les octets d'origine sont rendus, et la réponse interdit au navigateur d'en garder une copie

#### Scenario: Travail inconnu
- **WHEN** le travail n'existe pas
- **THEN** la réponse est « introuvable »

### Requirement: Origine propre
Le service MUST accepter les requêtes dont l'origine est sa propre adresse d'écoute, et continuer de refuser les autres origines non listées.

#### Scenario: Écriture depuis l'interface
- **WHEN** l'interface enregistre une relecture
- **THEN** la requête est acceptée sans configuration d'origine

#### Scenario: Requête venue d'un autre site
- **WHEN** le navigateur indique qu'une requête vient d'un autre site, ou du même site depuis une origine non autorisée
- **THEN** elle est refusée, lecture comprise ; seule l'ouverture de la page d'accueil par un lien est admise

#### Scenario: Client sans indication de provenance
- **WHEN** une requête ne porte pas l'indication de provenance du navigateur (ligne de commande)
- **THEN** elle est acceptée

### Requirement: Réponses non réutilisables par un autre site
Toutes les réponses MUST interdire leur chargement depuis une autre origine ; les réponses qui ne sont pas la page de l'interface (JSON, image, export) MUST porter une politique qui n'autorise aucun chargement ni aucune exécution.

#### Scenario: Réponse JSON
- **WHEN** une réponse JSON est rendue
- **THEN** elle porte l'interdiction de chargement depuis une autre origine et une politique de contenu qui n'autorise rien

### Requirement: Lecture sans appel à un fournisseur
Une lecture (`GET`) MUST NOT déclencher d'appel à un fournisseur ; le rafraîchissement de la liste des modèles est une écriture.

#### Scenario: Liste des modèles
- **WHEN** la liste des modèles d'un fournisseur est lue
- **THEN** seule la liste gardée en mémoire est rendue, et le fournisseur n'est pas appelé

### Requirement: Images démesurées refusées
L'API SHALL refuser, d'après l'en-tête de l'image et avant tout décodage, une image de plus de cent millions de pixels environ.

#### Scenario: Soumission d'une image démesurée
- **WHEN** une image dont l'en-tête annonce plus de pixels que la borne est soumise
- **THEN** la réponse est un refus clair qui nomme l'image, et rien n'est enregistré

### Requirement: Reprise d'une soumission par son jeton
L'API SHALL permettre de retrouver le document créé par une tentative de soumission au moyen du jeton envoyé à la création, et MUST NOT créer deux documents pour le même jeton.

#### Scenario: Réponse perdue
- **WHEN** la création a abouti mais que sa réponse s'est perdue
- **THEN** le document est retrouvé par le jeton de la tentative

#### Scenario: Ancien document aux mêmes images
- **WHEN** un autre document contient déjà les mêmes images
- **THEN** il n'est pas rendu pour ce jeton

### Requirement: Appariement d'une relecture
L'API SHALL rendre, pour une page relue, l'appariement des fiches de sa dernière relecture aux fiches de la proposition : fiches identiques, puis même nom, puis nom proche, puis le reste par rang.

#### Scenario: Fiche retirée à la relecture
- **WHEN** la relecture a retiré la première de deux fiches
- **THEN** la fiche restante est appariée à la sienne, et la fiche retirée reste sans paire

### Requirement: Fichiers d'image jamais effacés à l'aveugle
Le service MUST NOT effacer un fichier d'image au seul motif que la base ouverte ne le référence pas ; seuls les effacements consignés par une suppression sont repris au démarrage, après revérification.

#### Scenario: Base neuve ou restaurée
- **WHEN** le service démarre avec une base neuve, ou restaurée d'une copie plus ancienne, et des images présentes
- **THEN** aucune image n'est effacée, et le journal donne le nombre de fichiers sans page

#### Scenario: Effacement en échec
- **WHEN** l'effacement d'une image a échoué lors d'une suppression
- **THEN** il est repris au démarrage suivant, pour ce fichier seulement

### Requirement: Fichiers réservés au propriétaire
Le service SHALL créer la base, les images, le cache et les copies lisibles du seul propriétaire, et signaler au démarrage un dossier de données accessible à d'autres comptes, sans en changer les droits.

#### Scenario: Dossier trop ouvert
- **WHEN** le dossier de données existant est accessible au groupe ou aux autres
- **THEN** le journal l'annonce avec la commande qui le réserve à son propriétaire, et les droits ne sont pas modifiés

### Requirement: Relectures dans le résumé
Le résumé d'un travail SHALL indiquer son nombre de relectures, son profil et son modèle.

#### Scenario: Travail relu
- **WHEN** un travail a une relecture
- **THEN** son résumé l'indique sans contenir les données relues

### Requirement: Ajout de pages à un document
L'API SHALL accepter l'ajout de pages à un document existant, à la suite des précédentes, sans doublon si le même lot est renvoyé.

#### Scenario: Lot renvoyé
- **WHEN** un lot déjà reçu est renvoyé après une coupure
- **THEN** aucune page n'est créée en double

### Requirement: Reconnaissance par empreinte
L'API SHALL dire, pour une liste d'empreintes d'images, lesquelles sont connues et dans quel état, sans rendre de donnée extraite.

#### Scenario: Empreinte connue
- **WHEN** une empreinte correspond à une page déjà traitée
- **THEN** la réponse donne son document, son travail et son état

### Requirement: Pause de la file
L'API SHALL permettre de suspendre et de reprendre le traitement, et de connaître le travail en cours.

#### Scenario: Reprise
- **WHEN** la file est reprise
- **THEN** le premier travail en attente démarre
