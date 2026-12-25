## ADDED Requirements

### Requirement: File des travaux
L'interface SHALL lister les travaux groupés par document, avec pour chacun la page, le profil, le modèle, l'état et la durée, et permettre de filtrer par état.

#### Scenario: Suivi en direct
- **WHEN** un travail est en attente ou en cours et que l'onglet est visible
- **THEN** la liste se met à jour sans action de l'utilisateur

#### Scenario: Travail en erreur
- **WHEN** un travail est en erreur
- **THEN** son message est affiché et il peut être relancé depuis la liste

#### Scenario: À relire
- **WHEN** le filtre « à relire » est choisi
- **THEN** seuls les travaux terminés sans relecture sont listés

### Requirement: Relecture d'une page
L'interface SHALL afficher l'image de la page à côté d'un formulaire pré-rempli avec la proposition du modèle, et enregistrer la relecture.

#### Scenario: Correction d'un champ
- **WHEN** le relecteur modifie un champ
- **THEN** le champ est marqué comme modifié, la proposition d'origine reste visible et peut être rétablie

#### Scenario: Enregistrement
- **WHEN** le relecteur enregistre
- **THEN** la relecture est envoyée à l'API et l'écran passe à la page suivante à relire

#### Scenario: Relecture refusée
- **WHEN** l'API refuse la relecture comme non conforme au profil
- **THEN** les champs en cause sont signalés et rien de ce qui a été saisi n'est perdu

#### Scenario: Plusieurs personnes
- **WHEN** le profil décrit une liste de personnes
- **THEN** chaque personne a sa fiche, et le relecteur peut en ajouter ou en retirer

#### Scenario: Lecture de l'image
- **WHEN** le relecteur zoome, déplace ou fait pivoter l'image
- **THEN** le formulaire reste visible et utilisable

### Requirement: Formulaire tiré du profil
Le formulaire MUST être construit à partir du schéma du profil du travail, sans champ propre à un profil dans le code de l'interface.

#### Scenario: Liste fermée
- **WHEN** un champ du schéma a une liste de valeurs permises
- **THEN** il est présenté comme un choix parmi ces valeurs, avec la possibilité de le laisser vide si le schéma l'admet

#### Scenario: Autre profil
- **WHEN** un travail utilise un autre profil
- **THEN** son formulaire présente les champs de ce profil, dans l'ordre du schéma

### Requirement: Usage au clavier
La relecture SHALL pouvoir se faire entièrement au clavier.

#### Scenario: Enregistrer
- **WHEN** le relecteur utilise le raccourci d'enregistrement
- **THEN** la relecture est enregistrée, l'écran reste sur la page avec le focus inchangé, et quitter la page ne demande plus de confirmation

#### Scenario: Enregistrer et continuer
- **WHEN** le relecteur utilise le raccourci d'enregistrement avec la touche Majuscule
- **THEN** la relecture est enregistrée et le premier champ de la page suivante reçoit le focus

### Requirement: Soumission d'un document
L'interface SHALL permettre de soumettre des images en choisissant le profil, le fournisseur et le modèle.

#### Scenario: Bascule vers un fournisseur distant
- **WHEN** l'utilisateur passe d'un fournisseur local à un fournisseur distant
- **THEN** l'interface indique une fois que les images lui seront transmises

#### Scenario: Dossier volumineux
- **WHEN** un dossier de plusieurs centaines d'images est choisi
- **THEN** les images sont envoyées par lots, le traitement commence avant la fin de l'envoi et l'interface reste réactive

#### Scenario: Choix des pages
- **WHEN** l'utilisateur décoche des pages, ou utilise « tout sélectionner », « tout désélectionner » ou la sélection d'une plage
- **THEN** seules les pages cochées sont envoyées, dans l'ordre des noms, et le nombre annoncé avant l'envoi est celui de la sélection

#### Scenario: Envoi interrompu
- **WHEN** l'envoi d'un dossier est coupé puis repris
- **THEN** seules les pages manquantes sont envoyées

### Requirement: Identité des documents
L'interface SHALL reconnaître une image déjà traitée, quel que soit son nom de fichier.

#### Scenario: Page déjà traitée
- **WHEN** une image déjà connue est soumise
- **THEN** son état est affiché avant l'envoi et l'utilisateur choisit d'ouvrir l'existant ou de la retraiter

#### Scenario: Réouverture d'un dossier
- **WHEN** un dossier déjà soumis est choisi de nouveau
- **THEN** son document est retrouvé avec l'état de chaque page

### Requirement: Avancement de la file
L'interface SHALL montrer le travail en cours, sa durée écoulée et le nombre de travaux restants, et permettre de suspendre et de reprendre la file.

#### Scenario: File en pause
- **WHEN** la file est mise en pause
- **THEN** le travail en cours se termine et aucun autre ne démarre avant la reprise

### Requirement: Recherche
L'interface SHALL filtrer les travaux par nom de document, référence, nom de page et état.

#### Scenario: Recherche par référence
- **WHEN** une référence est saisie
- **THEN** seuls les documents qui la portent sont listés

### Requirement: Thèmes et lisibilité
L'interface SHALL exister en thèmes clair et sombre, suivre par défaut le réglage du système, et garder un contraste de texte d'au moins 4,5 pour 1.

#### Scenario: Choix manuel
- **WHEN** l'utilisateur choisit un thème
- **THEN** ce choix est conservé à la visite suivante

#### Scenario: État sans couleur
- **WHEN** un état est signalé par une couleur
- **THEN** un libellé le nomme aussi

### Requirement: Localisation
L'interface SHALL exister en français et en anglais, suivre par défaut la langue du navigateur et retenir un choix manuel. Les données extraites MUST NOT être traduites.

#### Scenario: Navigateur en anglais
- **WHEN** le navigateur demande l'anglais
- **THEN** les textes de l'interface, les libellés des champs et les messages d'erreur sont en anglais

#### Scenario: Texte manquant
- **WHEN** un texte n'existe pas dans la langue choisie
- **THEN** le texte français est affiché

### Requirement: Données affichées sans exécution
Toute valeur venant d'un document ou d'un modèle MUST être affichée comme du texte.

#### Scenario: Valeur contenant du balisage
- **WHEN** une valeur extraite contient du HTML ou du script
- **THEN** elle est affichée telle quelle et rien n'est exécuté
