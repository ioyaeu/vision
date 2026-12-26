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
