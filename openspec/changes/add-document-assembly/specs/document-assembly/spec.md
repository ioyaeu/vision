## ADDED Requirements

### Requirement: Blocs assemblés
Le système SHALL réunir en un bloc les segments de pages successives d'un même document quand un segment est déclaré comme la suite de la page précédente.

#### Scenario: Texte sur deux pages
- **WHEN** le premier segment d'une page est déclaré « suite » et que la page précédente s'achève par un segment
- **THEN** les deux segments forment un seul bloc, dans l'ordre des pages

#### Scenario: Texte sur trois pages
- **WHEN** une page entière est la suite de la précédente et se poursuit sur la suivante
- **THEN** les trois segments forment un seul bloc

#### Scenario: Nouvel en-tête
- **WHEN** un segment porte un champ d'en-tête déclaré par le profil
- **THEN** il ouvre un nouveau bloc

#### Scenario: Suite qui porte la date et le lieu de fin
- **WHEN** un ordre commence sur une page avec son numéro et se termine sur la suivante dans un segment « suite » qui porte une date et un lieu, suivi d'un nouvel ordre
- **THEN** deux blocs sont formés, et le premier est titré avec son numéro, sa date et son lieu

#### Scenario: Champs gardés sans titrer
- **WHEN** le profil déclare des champs gardés avec le bloc hors de ses champs clés
- **THEN** le bloc garde leur première valeur non vide, et son titre affiché ne change pas

#### Scenario: Valeurs contradictoires
- **WHEN** deux parties d'un même bloc donnent des valeurs différentes pour un même champ clé
- **THEN** le bloc est marqué incertain et garde la première valeur

### Requirement: Identifiant attribué par le service
L'identifiant d'un bloc MUST être calculé par le service à partir de la page qui l'ouvre (son travail) et du rang du segment dans cette page, et non recopié d'une réponse de modèle ni tiré du rang de la page dans le document.

#### Scenario: Identifiant stable
- **WHEN** l'assemblage d'un document est demandé deux fois sans modification
- **THEN** les blocs et leurs identifiants sont les mêmes

#### Scenario: Autre page supprimée
- **WHEN** une page qui n'ouvre pas le bloc est supprimée du document
- **THEN** l'identifiant du bloc ne change pas

### Requirement: Relecture prise en compte
L'assemblage SHALL utiliser la dernière relecture d'une page quand elle existe, sinon la proposition de son essai retenu, et refléter toute correction ou tout changement d'essai retenu sans autre action.

#### Scenario: Correction d'une page
- **WHEN** le texte d'un segment est corrigé à la relecture
- **THEN** le bloc assemblé contient le texte corrigé

#### Scenario: Autre essai retenu
- **WHEN** une page non relue porte plusieurs essais et qu'un autre essai terminé est retenu
- **THEN** le bloc assemblé contient le texte de la proposition de cet essai, et la provenance désigne toujours la page

### Requirement: Jointure entre pages
Le système SHALL joindre les segments en recollant un mot coupé par un trait d'union en fin de page, et conserver la provenance de chaque partie.

#### Scenario: Mot coupé
- **WHEN** une page finit par un mot coupé et que la suivante reprend sa fin
- **THEN** le bloc contient le mot entier

#### Scenario: Retour à l'image
- **WHEN** un passage d'un bloc est consulté
- **THEN** la page dont il vient est identifiable

### Requirement: Ruptures signalées
Le système SHALL marquer un bloc comme incertain quand la continuité entre deux pages n'est pas établie.

#### Scenario: Page manquante
- **WHEN** une page du document est en erreur ou absente au milieu d'un bloc
- **THEN** le bloc est marqué incertain, avec la page en cause

#### Scenario: Essai retenu sans proposition
- **WHEN** l'essai retenu d'une page est en erreur ou annulé
- **THEN** la page compte comme manquante pour l'assemblage

#### Scenario: Relance à côté d'un essai retenu terminé
- **WHEN** une page dont l'essai retenu est terminé est relancée et que le nouvel essai attend, tourne ou échoue
- **THEN** la page n'est pas manquante et le bloc garde le texte de l'essai retenu

#### Scenario: Indications concordantes
- **WHEN** le dernier segment d'une page dit que son texte continue et que le premier segment de la page suivante se dit « suite »
- **THEN** les deux segments forment un même bloc, sans incertitude, quelle que soit la ponctuation

#### Scenario: Indications en désaccord
- **WHEN** le dernier segment d'une page dit que son texte continue et que la page suivante ne se dit pas « suite », ou l'inverse
- **THEN** le bloc est marqué incertain, avec un motif qui nomme les deux pages

#### Scenario: Bloc inachevé
- **WHEN** le dernier segment d'un bloc dit que son texte continue et qu'aucune page ne le suit
- **THEN** le bloc est marqué « inachevé », motif distinct de celui d'une page manquante

#### Scenario: Indication absente
- **WHEN** une page a été lue avant que l'indication « continue à la page suivante » existe
- **THEN** la continuité se juge sur la ponctuation et sur les champs de fin : une page qui se dit « suite » après une fin nette, ou une page qui ne se dit pas « suite » après une phrase coupée, marque le bloc incertain

### Requirement: Règles déclarées par le profil
L'assemblage MUST être piloté par les règles du profil, sans champ propre à un profil dans le code.

#### Scenario: Profil sans assemblage
- **WHEN** un profil ne déclare aucune règle d'assemblage
- **THEN** ses documents ne proposent pas de blocs assemblés

#### Scenario: Règle qui nomme un champ inconnu
- **WHEN** une règle d'assemblage nomme un champ absent du schéma ou d'un autre type que celui attendu
- **THEN** le service refuse de démarrer, avec une erreur qui nomme le profil et la règle

### Requirement: Textes assemblés en parallèle
Le système SHALL assembler, avec la même jointure que le texte principal, les autres champs de texte que le profil déclare, et présenter chacun comme un texte reconstruit.

#### Scenario: Réécriture produite à la lecture
- **WHEN** chaque segment porte le texte lu et sa réécriture en orthographe ancienne
- **THEN** le bloc présente les deux textes, un mot coupé en fin de page étant recollé dans l'un comme dans l'autre, et le second est signalé comme reconstruit à l'écran et dans les exports

#### Scenario: Partie sans le texte supplémentaire
- **WHEN** une partie d'un bloc n'a pas le champ supplémentaire
- **THEN** le texte supplémentaire du bloc est signalé incomplet, la page en cause est nommée et le trou est marqué dans le texte

### Requirement: Transformation d'un bloc
Un profil SHALL pouvoir déclarer une transformation du texte assemblé par un modèle, dont le résultat est conservé à côté du texte lu et marqué comme produit par transformation.

#### Scenario: Réécriture d'un bloc
- **WHEN** le profil déclare une réécriture et qu'un bloc est assemblé
- **THEN** le bloc présente le texte lu et le texte réécrit, le second étant signalé comme reconstruit

#### Scenario: Profil sans transformation
- **WHEN** le profil ne déclare aucune transformation et qu'aucun résultat n'est gardé pour le document
- **THEN** l'écran des blocs ne montre aucune colonne de transformation

#### Scenario: Transformation retirée du profil
- **WHEN** le profil ne déclare plus une transformation dont un résultat est gardé
- **THEN** elle n'a plus de colonne ; le résultat reste consultable dans un volet replié du bloc qui le garde, marqué comme d'une ancienne version du profil ; il peut être supprimé, la transformation ne peut plus être lancée, et les exports ne le reprennent que sur demande

#### Scenario: Profil sans transformation active
- **WHEN** le profil ne déclare aucune transformation et que seuls des résultats de transformations retirées sont gardés
- **THEN** l'écran des blocs ne montre aucune colonne de transformation

#### Scenario: Transformation d'un champ du bloc
- **WHEN** une transformation déclare pour source un champ gardé avec le bloc
- **THEN** elle transforme la valeur de ce champ, et n'est signalée périmée que si ce champ change

#### Scenario: Cible annoncée
- **WHEN** l'écran des blocs propose une transformation
- **THEN** il dit où partira le texte (fournisseur, modèle, local ou distant), et le premier lancement vers un fournisseur distant demande un geste qui le nomme

#### Scenario: Résultat jamais réattribué
- **WHEN** une page est supprimée ou qu'une relecture ajoute un segment avant celui qui ouvre un bloc
- **THEN** aucun bloc ne reçoit le résultat d'un autre : le résultat suit son segment, ou n'est plus montré

#### Scenario: Bloc corrigé
- **WHEN** le texte lu d'un bloc change après une relecture
- **THEN** sa transformation est signalée comme périmée jusqu'à ce qu'elle soit refaite

#### Scenario: Essai retenu changé ou supprimé
- **WHEN** l'essai retenu d'une page non relue change, ou est supprimé au profit d'un autre essai
- **THEN** les transformations des blocs dont le texte a changé sont signalées comme périmées

#### Scenario: Essais de pages d'abord
- **WHEN** une transformation attend et qu'un essai de page attend aussi, même demandé après elle
- **THEN** l'essai est traité d'abord, et la transformation ne démarre que lorsqu'aucun essai n'attend

#### Scenario: Page supprimée
- **WHEN** une page du document est supprimée
- **THEN** les transformations en attente ou en cours du document sont annulées, les résultats des blocs que cette page ouvrait sont effacés, et les autres restent, périmés si le texte a changé

#### Scenario: Export après suppression
- **WHEN** l'export est demandé après la suppression d'une page
- **THEN** il ne contient ni le texte de cette page ni une transformation qui en venait
