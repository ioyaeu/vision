## ADDED Requirements

### Requirement: Textes en Markdown mis en forme à la lecture
Pour un profil qui déclare ses textes en Markdown, l'interface SHALL montrer mis en forme les textes des blocs, leurs textes supplémentaires, leurs traductions et l'aperçu de publication, avec la même analyse que le service, et MUST construire cet affichage sans jamais insérer de HTML.

#### Scenario: Même structure que l'article
- **WHEN** un même texte est analysé pour l'affichage et pour la publication
- **THEN** les titres, emphases, citations et paragraphes sont les mêmes

#### Scenario: Texte hostile
- **WHEN** un texte contient une balise
- **THEN** elle est affichée comme du texte, et aucun élément de la page ne vient du texte

#### Scenario: Repères de page
- **WHEN** le texte lu d'un bloc est affiché mis en forme
- **THEN** chaque partie reste précédée du repère qui ouvre sa page, même au milieu d'un paragraphe

#### Scenario: Profil sans balisage
- **WHEN** le profil ne déclare pas de balisage
- **THEN** l'affichage de ses textes est inchangé

### Requirement: Bascule entre aperçu et saisie
À la relecture d'une page, chaque champ de texte déclaré en Markdown SHALL offrir une bascule entre un aperçu mis en forme, montré par défaut, et la zone de saisie en Markdown brut. La valeur du champ MUST rester celle de la zone de saisie dans les deux états.

#### Scenario: Passer en saisie
- **WHEN** l'utilisateur choisit « Modifier »
- **THEN** la zone de saisie est montrée et reçoit le focus

#### Scenario: Revenir à l'aperçu
- **WHEN** l'utilisateur revient à l'aperçu après une saisie non enregistrée
- **THEN** l'aperçu rend la valeur saisie, la saisie n'est pas perdue et la marque « modifié » reste visible

#### Scenario: Enregistrer depuis l'aperçu
- **WHEN** l'utilisateur enregistre, au bouton ou au clavier, alors que le champ est en aperçu
- **THEN** la valeur saisie est envoyée

#### Scenario: Erreur de validation
- **WHEN** l'enregistrement est refusé pour ce champ
- **THEN** le champ repasse en saisie et reçoit le focus

#### Scenario: Durée du choix
- **WHEN** l'utilisateur rouvre l'écran
- **THEN** le champ est de nouveau en aperçu

### Requirement: Signature montrée à la fin des textes
L'interface SHALL montrer la signature d'un bloc à la fin de son texte lu, de son texte en orthographe d'origine, de chaque traduction qui la rend et de l'aperçu de publication, comme elle sera publiée.

#### Scenario: Ordre signé
- **WHEN** un ordre signé et traduit est affiché
- **THEN** chaque texte est suivi de la signature dans sa forme : moderne, d'origine, traduite

#### Scenario: Ordre non signé
- **WHEN** un ordre sans signature est affiché
- **THEN** aucun texte n'est suivi d'une ligne de signature

### Requirement: Mode édition d'une traduction
Sur la carte d'une traduction gardée, l'interface SHALL offrir la bascule « Aperçu / Modifier » : en saisie, une zone par sortie que le bloc demande, en Markdown brut, avec « Enregistrer » et « Annuler ». Une saisie non enregistrée SHALL survivre à la bascule et aux rafraîchissements, et quitter l'écran ou l'onglet avec elle SHALL demander confirmation.

#### Scenario: Par défaut
- **WHEN** l'onglet des blocs s'ouvre
- **THEN** chaque traduction est en aperçu, mise en forme

#### Scenario: Modifier
- **WHEN** l'utilisateur choisit « Modifier » sur une traduction qui a un titre et une signature
- **THEN** trois zones de saisie portent le titre, le texte en Markdown brut et la signature

#### Scenario: Saisie gardée
- **WHEN** l'utilisateur saisit, revient à l'aperçu, et que l'écran se rafraîchit
- **THEN** l'aperçu rend la saisie, « Enregistrer » reste proposé et la saisie est intacte

#### Scenario: Enregistrer
- **WHEN** l'utilisateur enregistre
- **THEN** toutes les sorties sont envoyées, la carte revient à l'aperçu et dit « corrigée à la main » avec la date

#### Scenario: Refus sur un champ
- **WHEN** le service refuse une sortie
- **THEN** la carte repasse en saisie, le message est sous le champ désigné, qui reçoit le focus, et la saisie n'est pas perdue

#### Scenario: Quitter avec une saisie
- **WHEN** l'utilisateur change d'onglet ou d'écran avec une saisie non enregistrée et refuse la confirmation
- **THEN** l'onglet et la saisie restent

### Requirement: Correction manuelle visible et protégée à l'écran
L'interface SHALL marquer une traduction corrigée à la main, proposer « Revenir à la traduction du modèle » après confirmation, et demander une confirmation explicite avant de relancer le modèle sur elle (« la correction manuelle sera remplacée »). Une correction périmée SHALL rester visible et modifiable, marquée périmée, et pouvoir être réenregistrée telle quelle. Après une relance de lot, l'écran SHALL dire combien de traductions corrigées n'ont pas été relancées.

#### Scenario: Revenir au modèle
- **WHEN** l'utilisateur confirme « Revenir à la traduction du modèle »
- **THEN** la correction est retirée et la carte montre le résultat du modèle

#### Scenario: Refaire une traduction corrigée
- **WHEN** l'utilisateur choisit « Refaire » sur une traduction corrigée et confirme
- **THEN** la relance part avec la demande explicite ; sans confirmation, rien ne part

#### Scenario: Correction périmée
- **WHEN** la source a changé depuis la correction
- **THEN** la carte la dit périmée, la montre toujours, et « Enregistrer » est actif sans modification

#### Scenario: Relance de lot
- **WHEN** un lot a sauté des traductions corrigées
- **THEN** leur nombre est annoncé, et le compte du bouton de lot ne les inclut pas

### Requirement: Saisie en cours protégée
Tant qu'une saisie n'est ni enregistrée ni abandonnée sur une traduction, ni une relance (de la carte, du bloc ou du lot) ni le retour au modèle MUST NOT toucher cette traduction, et une saisie abandonnée parce que son bloc a changé d'identité MUST être dite.

#### Scenario: Relance pendant une saisie
- **WHEN** l'utilisateur relance les traductions d'un bloc ou de tous les blocs alors qu'une saisie est en cours sur l'une d'elles
- **THEN** cette traduction n'est pas relancée, la saisie reste, et l'écran dit combien de traductions en cours de saisie ont été laissées

#### Scenario: Revenir au modèle pendant une saisie
- **WHEN** une saisie est en cours sur une traduction corrigée
- **THEN** « Revenir à la traduction du modèle » est désactivé, comme « Refaire », jusqu'à l'enregistrement ou l'abandon de la saisie

#### Scenario: Saisie abandonnée par un changement du bloc
- **WHEN** le bloc d'une saisie non enregistrée change d'identité (ses pages ont été relues ou relancées)
- **THEN** un message dit qu'une saisie non enregistrée a été abandonnée, avec le titre de l'ordre
