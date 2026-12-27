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

#### Scenario: Texte titré après un texte terminé
- **WHEN** un segment sans en-tête porte un champ de départ (`startFields`), ne se dit pas « suite », et que le segment d'avant dit son texte terminé
- **THEN** il ouvre son propre bloc, dont le nom commence par ce champ

#### Scenario: Texte titré après un ordre sans fin
- **WHEN** ce segment suit un bloc qui a un en-tête et n'a reçu aucun champ de fin
- **THEN** les deux blocs sont signalés (`title_before_end`) avec la page du texte titré

#### Scenario: Page manquante
- **WHEN** une page manque entre un bloc ouvert et un segment sans en-tête
- **THEN** le segment est rattaché au bloc, et le bloc est marqué incertain pour la page manquante

#### Scenario: Identité conservée
- **WHEN** la règle rattache à un bloc des segments qui formaient auparavant d'autres blocs
- **THEN** l'identité du bloc, à laquelle ses traductions sont rattachées, ne change pas

#### Scenario: Profil sans la règle
- **WHEN** le profil ne déclare pas la règle
- **THEN** les blocs et leurs motifs d'incertitude sont ceux d'avant

### Requirement: Rattachement sans annonce de suite signalé
Sous la règle du bloc ouvert, un segment sans en-tête rattaché alors que rien n'annonçait de suite (ni le segment précédent, ni lui-même) MUST marquer le bloc incertain, avec sa page : un texte étranger n'entre pas dans un bloc sans alerte.

#### Scenario: Rattachement sans annonce de suite
- **WHEN** un segment sans en-tête est rattaché à un bloc ouvert alors que le segment précédent n'annonçait pas de suite et que lui-même ne se déclare pas « suite »
- **THEN** le bloc est marqué incertain avec un motif qui le dit et la page du segment, une seule fois par page

#### Scenario: Page bien lue d'un ordre long
- **WHEN** un segment sans en-tête est rattaché à un bloc ouvert dont le segment précédent annonçait une suite, ou se déclare lui-même « suite »
- **THEN** ce rattachement ne marque pas le bloc

#### Scenario: Ordre jamais clos en fin de document
- **WHEN** le dernier ordre du document n'a reçu aucun champ de fin et qu'un texte sans en-tête le suit en dernière page, sans annonce de suite (une table des matières)
- **THEN** ce texte lui est rattaché et le bloc est marqué incertain avec la page de ce texte

### Requirement: Jointure qui respecte le balisage
Pour un profil qui déclare ses textes en Markdown, le système SHALL joindre par un retour à la ligne un texte qui commence par un titre ou une citation, et tout texte qui suit un titre, et MUST appliquer la même jointure aux textes supplémentaires.

#### Scenario: Titre en tête de page
- **WHEN** une page déclarée « suite » commence par une ligne de titre
- **THEN** le titre commence sur sa propre ligne dans le texte du bloc

#### Scenario: Mot coupé
- **WHEN** une page finit par un mot coupé et que la suivante reprend sa fin
- **THEN** le mot est recollé, comme sans balisage

#### Scenario: Mot coupé dans une citation poursuivie
- **WHEN** la dernière ligne d'une page est une ligne de citation qui finit par un mot coupé, et que la page suivante reprend par une ligne de citation qui commence par une minuscule
- **THEN** le mot est recollé dans la même ligne de citation, la marque de citation de la reprise étant retirée

#### Scenario: Citation poursuivie sans mot coupé
- **WHEN** une page finit par une ligne de citation et que la suivante commence par une ligne de citation
- **THEN** les deux lignes se suivent et forment une seule citation

#### Scenario: Mot coupé sous une emphase
- **WHEN** une page finit par un mot coupé sous une emphase fermée et que la suivante commence par la même marque suivie d'une minuscule
- **THEN** le mot est recollé sous une seule emphase ; si les marques diffèrent, rien n'est recollé

#### Scenario: Identité après recollage
- **WHEN** le texte d'ouverture d'un bloc sans en-tête finit par un mot coupé sous une emphase, recollé quand la page suivante est lue
- **THEN** l'identité du bloc est la même avant et après

### Requirement: Signature gardée avec le bloc
Le système SHALL garder avec un bloc sa signature et sa forme en orthographe d'origine, sans qu'elles entrent dans son titre, et MUST marquer incertain un bloc dont deux parties donnent des signatures différentes, en gardant la première.

#### Scenario: Signature en fin d'ordre
- **WHEN** le dernier segment d'un ordre porte une signature
- **THEN** le bloc la garde, et le bloc est clos

#### Scenario: Signatures contradictoires
- **WHEN** deux segments d'un même bloc portent des signatures différentes
- **THEN** le bloc est marqué incertain et garde la première

### Requirement: Correction manuelle d'un résultat de transformation
Le système SHALL permettre d'enregistrer, pour un résultat de transformation gardé, une correction saisie à la main, gardée à côté du résultat du modèle sans le modifier. Elle SHALL être lue à sa place partout où il est lu (blocs, exports, article et son empreinte) et pouvoir être retirée. Rien n'est transmis à un fournisseur.

#### Scenario: Correction enregistrée
- **WHEN** une correction valide est enregistrée pour une traduction à jour
- **THEN** le bloc rend le texte et les sorties corrigés, marqués comme corrigés à la main avec la date, et le résultat du modèle est toujours gardé

#### Scenario: Retour au résultat du modèle
- **WHEN** la correction est retirée
- **THEN** le bloc rend de nouveau le résultat du modèle, sans marque de correction

#### Scenario: Exports
- **WHEN** un bloc corrigé est exporté en texte ou en JSON
- **THEN** l'export porte le texte corrigé et dit qu'il a été corrigé à la main

#### Scenario: Article déjà publié
- **WHEN** une correction est enregistrée après la publication de l'article du bloc
- **THEN** l'empreinte de l'article rendu diffère de celle envoyée, et l'article est à republier

#### Scenario: Aucun résultat à corriger
- **WHEN** une correction est demandée pour une transformation sans résultat gardé, ou pendant qu'un calcul attend ou tourne
- **THEN** elle est refusée et rien n'est écrit

#### Scenario: Identité du bloc changée
- **WHEN** l'en-tête d'un bloc corrigé change
- **THEN** le nouveau bloc n'hérite ni du résultat ni de la correction

### Requirement: Validation d'une correction
Le système SHALL appliquer à une correction les règles d'une réponse du modèle : ses clés sont exactement les sorties que le bloc demande, chacune un texte non vide. Une sortie tirée d'un champ du bloc (titre, signature) SHALL de plus tenir sur une ligne de 300 caractères au plus. Un refus SHALL dire son motif et nommer la sortie en cause.

#### Scenario: Texte vide
- **WHEN** une correction laisse vide une sortie demandée
- **THEN** elle est refusée, la sortie est nommée, rien n'est écrit

#### Scenario: Titre sur plusieurs lignes
- **WHEN** une correction donne un titre qui contient un saut de ligne, ou de plus de 300 caractères
- **THEN** elle est refusée et le titre est nommé

#### Scenario: Sortie non demandée
- **WHEN** une correction donne un titre pour un bloc sans titre propre
- **THEN** elle est refusée

#### Scenario: Transformation à texte seul
- **WHEN** la transformation ne déclare pas de sorties nommées
- **THEN** la correction est un texte, sous la clé « text »

### Requirement: Péremption d'une correction
Une correction SHALL se périmer selon la règle d'empreinte d'un résultat du modèle : texte du bloc, champ source d'une sortie, entrée appliquée du glossaire. Périmée, elle SHALL bloquer la publication comme un résultat périmé, rester gardée, lisible et modifiable. La réenregistrer SHALL la rattacher à l'empreinte courante.

#### Scenario: La source change
- **WHEN** le texte du bloc change après la correction
- **THEN** la traduction est périmée, la correction est toujours rendue, et l'article ne peut pas être rendu

#### Scenario: Déclarée à jour
- **WHEN** la correction périmée est réenregistrée, modifiée ou non
- **THEN** la traduction est à jour

#### Scenario: Sortie apparue
- **WHEN** le bloc reçoit un titre après la correction
- **THEN** la correction est périmée, et la réenregistrer demande aussi le titre

### Requirement: Relance du modèle sur un résultat corrigé
Le système SHALL refuser de relancer une transformation dont le résultat porte une correction manuelle, sauf demande explicite (`replaceManual`). Sur demande explicite, la correction SHALL rester lue jusqu'à l'écriture du nouveau résultat, qui la remplace ; un calcul en échec ou annulé SHALL la laisser en place. Une relance de lot SHALL sauter les résultats corrigés et les nommer dans sa réponse.

#### Scenario: Relance sans demande explicite
- **WHEN** la transformation d'un bloc corrigé est relancée sans `replaceManual`
- **THEN** la demande est refusée (409 `manual_correction`) et rien n'est mis en file

#### Scenario: Relance explicite aboutie
- **WHEN** elle est relancée avec `replaceManual` et que le modèle rend un résultat
- **THEN** ce résultat est gardé et la correction n'existe plus

#### Scenario: Relance explicite en échec
- **WHEN** elle est relancée avec `replaceManual` et que le calcul échoue
- **THEN** la correction est toujours rendue, et une nouvelle relance demande de nouveau `replaceManual`

#### Scenario: Relance de lot
- **WHEN** les traductions manquantes ou périmées d'un document sont mises en file et qu'une traduction périmée est corrigée à la main
- **THEN** elle n'est pas mise en file, sa correction est gardée, et la réponse la nomme

#### Scenario: Relance de lot pendant une saisie
- **WHEN** la demande de lot désigne des traductions à laisser (`except` : une saisie y est en cours à l'écran)
- **THEN** celles qui seraient parties ne sont pas mises en file, et la réponse les nomme (`held`)

### Requirement: Routes de correction
Le service SHALL offrir `PUT /documents/:id/blocks/:blockId/transforms/:transformId/correction` (corps `{"outputs": {…}}`, 1 Mio au plus) et `DELETE` à la même adresse, sous les mêmes contrôles que toute écriture : en-tête Host local, origine autorisée, `Sec-Fetch-Site`, corps borné.

#### Scenario: Enregistrement par l'API
- **WHEN** une correction valide est envoyée
- **THEN** la réponse est 200 avec l'état de la transformation, correction comprise

#### Scenario: Refus désigné
- **WHEN** une sortie est refusée
- **THEN** la réponse est 400 `invalid_correction` et ses détails portent le motif et le nom de la sortie

#### Scenario: Requête d'une autre origine
- **WHEN** l'écriture vient d'une origine non autorisée ou d'un autre site
- **THEN** elle est refusée (403) et rien n'est écrit

#### Scenario: Corps trop gros
- **WHEN** le corps dépasse la borne
- **THEN** la réponse est 413 et rien n'est écrit
