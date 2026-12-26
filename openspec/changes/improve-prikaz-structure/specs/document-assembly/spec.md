## ADDED Requirements

### Requirement: Bloc ouvert jusqu'à sa fin
Quand le profil le déclare, le système SHALL rattacher au bloc courant tout segment sans en-tête tant que ce bloc n'est pas clos, même si le segment n'est pas déclaré « suite », et MUST tenir un bloc pour clos dès qu'un de ses segments porte l'un des champs de fin déclarés sans annoncer lui-même une suite. Sans cette règle, l'assemblage MUST rester inchangé.

#### Scenario: Ordre long découpé à ses intertitres
- **WHEN** un ordre s'ouvre par son en-tête et que les segments suivants, sur la même page et sur les pages suivantes, n'ont pas d'en-tête et ne sont pas déclarés « suite »
- **THEN** ils forment un seul bloc avec lui, jusqu'au segment qui porte sa date, son lieu ou sa signature

#### Scenario: Un seul champ de fin suffit
- **WHEN** un segment du bloc porte la date sans le lieu, le lieu sans la date, ou la signature seule
- **THEN** le bloc est clos

#### Scenario: Date sous l'en-tête d'un ordre qui se poursuit
- **WHEN** le segment d'ouverture porte une date et un lieu et annonce qu'il continue à la page suivante, puis que deux pages sans en-tête suivent, la dernière signée
- **THEN** les trois segments forment un seul bloc, clos par la signature

#### Scenario: Date sous l'en-tête d'un ordre qui ne se poursuit pas
- **WHEN** le segment d'ouverture porte une date et un lieu sans annoncer de suite
- **THEN** le bloc est clos, et le segment suivant sans en-tête ouvre un nouveau bloc

#### Scenario: Après un bloc clos
- **WHEN** un segment sans en-tête suit un bloc clos sans être déclaré « suite »
- **THEN** il ouvre un nouveau bloc

#### Scenario: En-tête avant toute fin
- **WHEN** un segment avec en-tête arrive alors que le bloc courant n'a reçu aucun champ de fin
- **THEN** il ouvre un nouveau bloc, et le bloc précédent est marqué incertain avec un motif qui le dit

#### Scenario: Page manquante
- **WHEN** une page manque entre un bloc ouvert et un segment sans en-tête
- **THEN** le segment est rattaché au bloc, et le bloc est marqué incertain pour la page manquante

#### Scenario: Identité conservée
- **WHEN** la règle rattache à un bloc des segments qui formaient auparavant d'autres blocs
- **THEN** l'identité du bloc, à laquelle ses traductions sont rattachées, ne change pas

#### Scenario: Profil sans la règle
- **WHEN** le profil ne déclare pas la règle
- **THEN** les blocs et leurs motifs d'incertitude sont ceux d'avant

### Requirement: Jointure qui respecte le balisage
Pour un profil qui déclare ses textes en Markdown, le système SHALL joindre par un retour à la ligne un texte qui commence par un titre ou une citation, et tout texte qui suit un titre, et MUST appliquer la même jointure aux textes supplémentaires.

#### Scenario: Titre en tête de page
- **WHEN** une page déclarée « suite » commence par une ligne de titre
- **THEN** le titre commence sur sa propre ligne dans le texte du bloc

#### Scenario: Mot coupé
- **WHEN** une page finit par un mot coupé et que la suivante reprend sa fin
- **THEN** le mot est recollé, comme sans balisage

### Requirement: Signature gardée avec le bloc
Le système SHALL garder avec un bloc sa signature et sa forme en orthographe d'origine, sans qu'elles entrent dans son titre, et MUST marquer incertain un bloc dont deux parties donnent des signatures différentes, en gardant la première.

#### Scenario: Signature en fin d'ordre
- **WHEN** le dernier segment d'un ordre porte une signature
- **THEN** le bloc la garde, et le bloc est clos

#### Scenario: Signatures contradictoires
- **WHEN** deux segments d'un même bloc portent des signatures différentes
- **THEN** le bloc est marqué incertain et garde la première
