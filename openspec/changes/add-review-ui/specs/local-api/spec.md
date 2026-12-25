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
- **THEN** les octets d'origine sont rendus, sans mise en cache partagée

#### Scenario: Travail inconnu
- **WHEN** le travail n'existe pas
- **THEN** la réponse est « introuvable »

### Requirement: Origine propre
Le service MUST accepter les requêtes dont l'origine est sa propre adresse d'écoute, et continuer de refuser les autres origines non listées.

#### Scenario: Écriture depuis l'interface
- **WHEN** l'interface enregistre une relecture
- **THEN** la requête est acceptée sans configuration d'origine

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
