## ADDED Requirements

### Requirement: Destination WordPress
Le système SHALL enregistrer une destination WordPress (adresse, compte, mot de passe d'application) et vérifier la connexion sans rien écrire sur le site.

#### Scenario: Jeton enregistré
- **WHEN** un mot de passe d'application est saisi
- **THEN** il est chiffré avant d'être écrit et n'est jamais rendu par l'API ni journalisé

#### Scenario: Test de connexion
- **WHEN** la connexion est testée
- **THEN** le résultat nomme le compte reconnu et ses droits, ou la cause de l'échec

#### Scenario: Destination sans HTTPS
- **WHEN** l'adresse d'une destination n'est pas en HTTPS
- **THEN** elle est refusée

### Requirement: Publication en brouillon
Le système SHALL créer les articles en brouillon et MUST NOT les mettre en ligne sans une action explicite de l'utilisateur.

#### Scenario: Première publication
- **WHEN** un bloc est publié vers une destination
- **THEN** un brouillon est créé dans chaque langue prévue, avec le titre, le corps, la date et les rubriques du gabarit

### Requirement: Sans doublon
Le système SHALL mettre à jour l'article existant d'un bloc au lieu d'en créer un second, et reconnaître un article déjà présent sur le site.

#### Scenario: Republication
- **WHEN** un bloc déjà publié est publié de nouveau après correction
- **THEN** son article est mis à jour et aucun autre n'est créé

#### Scenario: Article déjà en ligne
- **WHEN** le site contient déjà un article de même numéro et de même date
- **THEN** l'application propose de le rattacher et ne crée rien sans confirmation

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

### Requirement: Liaison des langues
Le système SHALL relier entre eux les articles d'un même bloc quand le site le permet, et signaler toute liaison non faite.

#### Scenario: Liaison impossible
- **WHEN** le module de langues refuse ou ne permet pas la liaison
- **THEN** les articles restent créés et la liaison est signalée comme à faire

### Requirement: Publication au niveau du bloc
L'interface SHALL proposer la publication sur le bloc assemblé, dans un écran du document dont les onglets dépendent de ce que le profil déclare.

#### Scenario: Profil sans publication
- **WHEN** le profil d'un document ne déclare aucune publication
- **THEN** aucun élément de publication n'est affiché pour ce document

#### Scenario: État par langue
- **WHEN** l'onglet de publication d'un document est ouvert
- **THEN** chaque bloc montre, pour chaque langue, où en sont sa traduction et son article

#### Scenario: Bloc non relu ou incertain
- **WHEN** un bloc est incertain ou qu'une de ses pages n'est pas relue
- **THEN** sa publication demande une confirmation explicite qui en donne la raison
