## ADDED Requirements

### Requirement: Markdown converti en HTML sûr
Pour un profil qui déclare ses textes en Markdown, le système SHALL convertir à la publication les titres, l'italique, le gras et les citations du sous-ensemble en HTML, et MUST échapper tout le texte avant de poser ses propres balises, de sorte qu'aucune entrée ne produise une balise, un attribut, un code entre crochets ou une adresse qu'il n'a pas écrits.

#### Scenario: Titres sous l'intertitre du gabarit
- **WHEN** un texte porte des titres de trois niveaux
- **THEN** ils sont rendus sous le niveau de l'intertitre du gabarit, sans se confondre avec lui

#### Scenario: Remarque mise en avant
- **WHEN** des lignes de citation se suivent
- **THEN** elles forment un seul bloc de citation, un paragraphe par ligne

#### Scenario: Liste
- **WHEN** un texte porte une liste numérotée en chiffres romains, en chiffres arabes ou en lettres
- **THEN** chaque élément est un paragraphe qui garde sa marque telle qu'elle est écrite

#### Scenario: Texte hostile
- **WHEN** un texte ou une traduction contient une balise, un code entre crochets ou une adresse, y compris à l'intérieur d'une marque
- **THEN** ils sont rendus en texte, et l'article ne contient que les balises du convertisseur

#### Scenario: Markdown mal formé
- **WHEN** une marque n'est pas fermée, ou deux marques se croisent
- **THEN** la marque sans paire est rendue en texte, sans erreur, et les balises restent appariées

#### Scenario: Texte sans marque
- **WHEN** un texte ne porte aucune marque
- **THEN** l'article est identique à celui d'avant, empreinte comprise

#### Scenario: Profil sans balisage
- **WHEN** le profil ne déclare pas de balisage
- **THEN** rien n'est interprété dans ses textes

### Requirement: Partie repliée du gabarit
Le gabarit SHALL pouvoir déclarer une partie repliée, faite d'un résumé fixe et d'un corps de parties, et le système MUST refuser au chargement un résumé vide ou de plusieurs lignes, un corps sans texte ou une partie repliée dans une autre.

#### Scenario: Orthographe d'origine repliée
- **WHEN** l'article russe d'un ordre est rendu
- **THEN** il porte le titre et le texte en russe moderne, puis, repliés sous un résumé, l'intertitre et le texte en orthographe d'origine

#### Scenario: Ordre sans numéro ni titre en orthographe d'origine
- **WHEN** l'article russe d'un ordre daté, sans numéro et sans titre en orthographe d'origine, est rendu
- **THEN** il est rendu avec son repli, l'intertitre replié étant omis et le texte d'origine suivant le résumé

#### Scenario: Langue du site seule
- **WHEN** l'article français ou anglais d'un ordre est rendu
- **THEN** il ne porte que le titre et le texte traduits, rien en russe

#### Scenario: Article déjà en ligne sous l'ancien titre
- **WHEN** un article du site porte un titre d'une forme citée dans une partie repliée du gabarit
- **THEN** il est rapproché de son ordre par son numéro
