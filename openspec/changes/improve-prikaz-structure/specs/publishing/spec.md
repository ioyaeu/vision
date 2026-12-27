## ADDED Requirements

### Requirement: Markdown converti en HTML sûr
Pour un profil qui déclare ses textes en Markdown, le système SHALL convertir à la publication les titres, l'italique, le gras et les citations du sous-ensemble en HTML, et MUST échapper tout le texte avant de poser ses propres balises, de sorte qu'aucune entrée ne produise une balise, un attribut, un code entre crochets ou une adresse qu'il n'a pas écrits.

#### Scenario: Titres sous l'intertitre du gabarit
- **WHEN** un texte porte des titres de trois niveaux
- **THEN** ils sont rendus sous le niveau de l'intertitre du gabarit, sans se confondre avec lui

#### Scenario: Remarque mise en avant
- **WHEN** des lignes de citation se suivent
- **THEN** elles forment un seul bloc de citation, un paragraphe par ligne

#### Scenario: Vers d'un chant
- **WHEN** des lignes qui se suivent commencent par « : » suivi d'une espace
- **THEN** elles forment un bloc en retrait, chaque vers sur sa ligne, une ligne « : » seule ou une ligne vide séparant deux strophes ; le retrait part avec l'article en valeur fixe, et deux-points sans espace reste du texte

#### Scenario: Vers décalé
- **WHEN** un vers commence par deux, trois ou quatre deux-points suivis d'une espace
- **THEN** il est décalé de deux cadratins par cran au-delà du premier, écrits dans le texte du vers, à l'écran comme sur le site

#### Scenario: Tableau
- **WHEN** des lignes qui se suivent commencent par « | »
- **THEN** elles forment un tableau, une ligne de tirets fait de la ligne d'avant l'en-tête d'un tableau qui commence là, et une ligne vide termine le tableau

#### Scenario: Intitulés sur deux lignes
- **WHEN** un tableau commence par un intitulé étendu sur plusieurs colonnes, au-dessus d'une ligne d'intitulés qui laisse une case vide, suivie des tirets
- **THEN** les deux lignes forment l'en-tête d'un seul tableau

#### Scenario: Thème sans style de tableau
- **WHEN** un article contient un tableau
- **THEN** ses filets et ses marges partent avec lui, en valeurs fixes, et il défile dans son cadre s'il est plus large que l'écran

#### Scenario: Case étendue
- **WHEN** une case est suivie de barres collées, ou qu'une ligne a moins de cases que la plus longue
- **THEN** la case couvre les colonnes correspondantes, et aucun texte n'est perdu

#### Scenario: Liste
- **WHEN** un texte porte une liste numérotée en chiffres romains, en chiffres arabes ou en lettres
- **THEN** chaque élément est un paragraphe qui garde sa marque telle qu'elle est écrite

#### Scenario: Texte hostile
- **WHEN** un texte ou une traduction contient une balise, un code entre crochets ou une adresse, y compris à l'intérieur d'une marque
- **THEN** ils sont rendus en texte, et l'article ne contient que les balises du convertisseur

#### Scenario: Markdown mal formé
- **WHEN** une marque n'est pas fermée, ou deux marques se croisent
- **THEN** la marque sans paire est rendue en texte, sans erreur, et les balises restent appariées

#### Scenario: Appel de note
- **WHEN** un paragraphe porte deux appels de note « *) », ou « **) »
- **THEN** ils sont rendus en texte : un astérisque suivi d'une parenthèse fermante n'ouvre pas d'emphase

#### Scenario: Astérisque dans un mot ou un nombre
- **WHEN** des astérisques séparent des chiffres ou des lettres sans espace (« 2*3*4 »)
- **THEN** ils sont rendus en texte : une emphase ne s'ouvre qu'en début de ligne, après une espace ou une ponctuation ouvrante, et ne se ferme que devant la fin de la ligne, une espace ou une ponctuation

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

### Requirement: Signature en dernier paragraphe
Le gabarit SHALL pouvoir déclarer une ligne tirée d'un champ du bloc ou d'une sortie de traduction, rendue en un paragraphe échappé, jamais interprété comme du Markdown, et alignée à droite par une classe fixe quand le gabarit le demande. Le système MUST omettre la ligne quand rien ne la remplit, et MUST refuser de rendre la langue quand la ligne cite une traduction absente, en erreur ou périmée.

#### Scenario: Article russe signé
- **WHEN** l'article russe d'un ordre signé est rendu
- **THEN** la signature en russe moderne clôt le texte moderne, et la signature en orthographe d'origine clôt le texte replié

#### Scenario: Article traduit signé
- **WHEN** l'article français ou anglais d'un ordre signé est rendu et que sa traduction est à jour
- **THEN** la signature traduite est le dernier paragraphe, et rien n'y est en russe

#### Scenario: Ordre sans signature
- **WHEN** un ordre n'a pas de signature
- **THEN** l'article est rendu sans ligne de signature, dans toutes les langues

#### Scenario: Signature non traduite
- **WHEN** un ordre est signé et que sa traduction manque ou est périmée
- **THEN** l'article de cette langue n'est pas rendu, et la traduction en cause est nommée

#### Scenario: Signature hostile
- **WHEN** une signature contient une balise, un code entre crochets ou des marques de Markdown
- **THEN** elle est rendue en texte

### Requirement: Signature traduite avec l'ordre
Une traduction SHALL rendre la signature d'un ordre signé comme une sortie nommée, demandée seulement quand l'ordre en a une, et le système MUST tenir pour périmée la traduction d'un ordre signé faite sans elle.

#### Scenario: Ordre non signé
- **WHEN** un ordre sans signature est traduit
- **THEN** la signature n'est pas demandée, et une traduction déjà faite reste à jour

#### Scenario: Ordre signé déjà traduit
- **WHEN** un ordre signé a une traduction faite avant que la signature soit traduite
- **THEN** cette traduction est périmée
