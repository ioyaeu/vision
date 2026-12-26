## Context

Le profil `prikaz` lit un recueil d'ordres, une page par appel, et rend des segments ; l'assemblage les réunit en blocs, un bloc par ordre, un article par bloc et par langue. Trois décisions ont été prises avec l'utilisateur avant ce changement et ne sont pas rediscutées ici : (1) seul un en-tête d'ordre ouvre un ordre, et sa fin se reconnaît à sa date, à son lieu ou à sa signature ; (2) la mise en forme est rendue en Markdown, sous-ensemble fermé, dans les champs de texte du JSON ; (3) la conversion en HTML est faite par vision à la publication, pas par une extension du site.

## Goals / Non-Goals

Goals : un ordre long reste un bloc ; sa hiérarchie, ses emphases et ses remarques arrivent jusqu'à l'article ; l'article se lit d'abord dans la langue du site ; rien de ce que rend un modèle ne peut devenir une balise.
Non-Goals : un éditeur riche ; un Markdown complet ; relancer les pages déjà lues ; corriger les articles déjà en ligne.

## Decisions

### D1. `openUntilClosed` : un bloc reste ouvert jusqu'à un champ de fin
Sous la règle, un segment SANS en-tête se rattache au bloc courant tant que celui-ci n'est pas clos, à n'importe quel rang de la page et même s'il ne se dit pas « suite ». Un bloc est clos dès qu'un de ses segments porte un champ de `closingFields` ; un seul suffit, parce que la lecture peut en manquer un. Exception : un champ de fin porté par un segment qui annonce lui-même une suite (`continuesNextField` vrai) ne clôt pas — c'est la date imprimée sous l'en-tête d'un ordre qui se poursuit ; la clôture vient alors du premier segment suivant qui porte un champ de fin sans annoncer de suite, ou d'un nouvel en-tête (signalé, voir D2). Les champs de fin sont lus sur le segment lui-même : ils n'ont pas à être des champs clés (`signature` ne l'est pas). Le reste est inchangé : un segment avec en-tête ouvre toujours un bloc ; un segment sans en-tête après un bloc clos ouvre un bloc (ordre sans numéro, avant-propos) ; une « suite » déclarée se rattache comme avant, même après une fin.
La règle demande au moins un champ de fin, sans quoi aucun bloc ne se clôt : le profil est refusé au chargement.
Nom retenu : `openUntilClosed`, qui dit l'état du bloc et renvoie à `closingFields`. Alternatives écartées : `headingOnly` (ne dit pas quand la règle cesse de s'appliquer) ; changer le comportement par défaut (les profils sans date de fin souderaient tous leurs textes sans en-tête).
Alternative écartée : s'en remettre à la seule consigne. Une consigne corrige les lectures à venir, pas les pages déjà lues, et un modèle la suit inégalement sur trente pages ; la règle rend l'assemblage juste quelle que soit la découpe.

### D2. Ce qui reste signalé
- Un en-tête arrive alors que le bloc courant n'a reçu aucune fin : nouveau motif `heading_before_end`, porté par le bloc PRÉCÉDENT (c'est sa fin qui n'a peut-être pas été lue), avec la page du nouvel en-tête. Le dernier bloc du document n'est pas signalé pour cela.
- Tableaux (emploi du temps imprimé en colonnes) : le sous-ensemble Markdown reçoit le tableau. Une ligne qui commence par « | » est une ligne de tableau, les lignes qui se suivent forment le tableau ; une deuxième ligne de tirets fait de la première l'en-tête. Deux barres collées étendent la case d'avant d'une colonne, une espace entre deux barres est une case vide, une ligne plus courte voit sa dernière case aller jusqu'au bout : l'imprimeur étale souvent un mot sur les cases qu'il couvre, la consigne demande de le restituer une fois dans une case étendue. Converti en `<table>` à la publication (seul attribut écrit : `colspan`, entier calculé), rendu de même à l'écran ; la jointure des pages ne recolle rien dans une ligne de tableau ; la traduction garde les barres et traduit le contenu des cases.
- Textes annexes sans numéro d'ordre (programme, lettre, règlement) : `startFields` (prikaz : le titre). Un segment titré, qui ne se dit pas « suite », ouvre son bloc quand le segment d'avant dit explicitement que son texte est terminé ; la relecture qui sépare deux textes d'une page et titre le second est ainsi respectée. Si une suite était annoncée, ou après une page manquante, il reste rattaché : un intertitre d'un ordre long lu comme un titre ne découpe pas l'ordre.
- Un segment sans en-tête rattaché alors que rien n'annonçait de suite (le segment précédent ne dit pas « continue à la page suivante », lui-même ne se dit pas « suite ») : motif `attached_without_continuation`, avec sa page, une fois par page. Décision de la revue de sécurité : un texte étranger (table des matières après le dernier ordre, autre texte sans en-tête) entrait sinon dans un article déjà lié, sans alerte. Elle couvre aussi l'ordre jamais clos en fin de document. Conséquence assumée : une lecture qui découpe un ordre long à ses intertitres SANS annoncer de suite marque désormais le bloc incertain, y compris pour deux segments d'une même page (« continue à la page suivante » ne dit rien d'eux) ; une lecture qui annonce ou déclare la suite ne l'est pas.
- Une page manquante juste avant un segment rattaché par la règle : le segment est rattaché ET le bloc porte `missing_page`. Devant un en-tête, seule la page manquante est signalée : c'est elle qui explique l'absence de fin.
- Deux valeurs différentes pour un même champ gardé (un intertitre rangé dans `title` par une ancienne lecture, face au titre de l'ordre) : `conflicting_key`, la première valeur est gardée.
Ce que la règle tranche sans drapeau : deux pages en désaccord sur la suite quand le second segment n'a pas d'en-tête et que la première annonçait une suite. La décision 1 dit qu'il appartient à l'ordre ouvert ; un drapeau sur chacune des trente pages d'un ordre long noierait les vrais doutes.
Alternative écartée : réutiliser `no_continuation_after_break` pour l'en-tête prématuré. Son texte parle d'une phrase coupée ; ici la phrase peut être finie et la fin de l'ordre manquer.

### D3. Jointure d'un segment rattaché, et Markdown
Un segment rattaché par la règle commence un paragraphe : il est joint par un retour à la ligne. Exception : en tête de page, après un texte qui s'arrête sur une phrase ou un mot coupés, la jointure habituelle s'applique (espace, mot recollé). Les textes supplémentaires (`text_old`) suivent la même jointure, partie par partie.
Avec `markup: "markdown"`, un titre ou une citation en tête de page est joint par un retour à la ligne, et rien ne se colle à un titre qui finit une page : ces marques ne valent qu'en début de ligne. Sans `markup`, la jointure ne regarde pas ces caractères.
Limite connue, inchangée : un paragraphe ordinaire ou un élément de liste qui commence en tête de page, dans un segment déclaré « suite », est joint par une espace au paragraphe précédent (la jointure par défaut ne sait pas qu'un paragraphe s'achevait en bas de page).

### D4. Identité des blocs et traductions
L'identité d'un bloc (`blockKeys`) reste celle de son segment d'ouverture : le travail de la page, puis l'en-tête, ou à défaut le texte de ce segment. Elle ne change donc pas quand la règle rattache des segments à un bloc : les traductions d'un ordre lui restent rattachées, et deviennent périmées puisque son texte a changé. Les anciens blocs de section disparaissent ; leurs traductions ne sont plus rattachées à aucun bloc et ne sont plus montrées. L'identifiant affiché (`j12-s1`) ne change pas non plus.

### D5. Sous-ensemble Markdown, fermé
Titres `#`, `##`, `###` en début de ligne, suivis d'une espace ; `*italique*`, `**gras**`, `***les deux***` ; citation `>` en début de ligne, pour une remarque mise en avant, les lignes qui se suivent formant un bloc ; `\` devant `*`, `#`, `>` ou `\` pour le caractère imprimé. Rien d'autre : ni liste, ni lien, ni image, ni tableau, ni code, ni HTML.
Les listes restent du texte, chaque élément sur sa ligne avec sa marque imprimée : la syntaxe de liste de Markdown renumérote et ne connaît ni les chiffres romains ni les lettres cyrilliques, alors que ces marques sont citées ailleurs dans les ordres (« см. п. III »).
Un astérisque est ouvrant s'il est suivi d'un caractère visible, fermant s'il est précédé d'un caractère visible : « 2 * 3 » et un appel de note « *) » restent du texte. Une marque sans sa paire reste un caractère ; deux marques croisées : la paire extérieure vaut, l'autre reste littérale. Aucune entrée n'est une erreur.
Alternative écartée : du HTML dans le JSON. Il double l'échappement, se lit mal à la relecture, et tout ce que rend un modèle deviendrait du balisage à filtrer. Alternative écartée : une bibliothèque Markdown. Le dépôt n'ajoute pas de dépendance, et un Markdown complet rendrait liens, images et HTML en ligne.

### D6. Un seul analyseur, pour le navigateur et pour le service
L'analyse est un module pur, `web/assets/js/lib/markdown.js`, qui rend un arbre de données. Le service l'importe tel quel (`src/publishing/markdown.ts`) et en fait du HTML ; le navigateur en fait des nœuds. C'est le même fichier des deux côtés, sans étape de construction : il est écrit en JavaScript parce que le navigateur le charge directement, et son fichier de types voisin le type pour le service (comme les autres modules de `web/assets/js/lib`, déjà importés par les tests). Un jeu de cas inventés (`tests/markdown-cases.json`), injections et Markdown mal formé compris, est joué contre l'arbre, le HTML du service et les nœuds de la page.
Conséquence : `src/` dépend d'un fichier de `web/`. Les deux dossiers sont livrés ensemble (le service sert `web/`) ; une image qui n'embarquerait que `src/` ne démarrerait pas.
Alternative écartée : deux analyseurs tenus en accord par les seuls cas partagés. Deux codes divergent à la première retouche.
L'analyse parcourt le texte caractère par caractère, sans expression rationnelle à retour arrière ; au plus deux marques sont ouvertes à la fois. Le temps est linéaire (lignes de 200 000 caractères dans les tests).

### D7. Conversion en HTML : échapper d'abord, baliser ensuite
Le texte n'entre dans le HTML que par l'échappement existant (`& < > " '`, crochets en `&#91; &#93;`, `://` neutralisé), déplacé tel quel dans `src/publishing/escape.ts`. Les seules balises sont celles que le convertisseur écrit, sans attribut : `p`, `h3`, `h4`, `h5`, `em`, `strong`, `blockquote`. Aucune entrée ne peut donc produire une balise, un attribut, un code entre crochets ou une adresse.
Niveaux des titres : `#`, `##`, `###` deviennent `<h3>`, `<h4>`, `<h5>`. Le titre de l'article est le `<h1>` de la page ; le gabarit pose déjà ses intertitres en `<h2>` (le titre en orthographe d'origine, dans la partie repliée). Les titres du texte viennent dessous : `<h2>`/`<h3>`/`<h4>` aurait mis un chapitre de l'ordre au niveau de l'intertitre du gabarit.
La conversion ne s'applique qu'aux profils qui déclarent `markup`. Un texte sans marque rend exactement le HTML d'avant : l'empreinte d'un article déjà publié ne change pas pour cela. Les titres d'articles et les intertitres du gabarit ne sont jamais du Markdown.
Les exports (texte, JSON) gardent le Markdown tel quel : ce sont les textes lus, pas une mise en page.

### D8. Partie repliée du gabarit, et forme des articles
Le gabarit reçoit `{ "type": "details", "summary": …, "body": […] }`, rendu `<details><summary>…</summary>…</details>`. Le résumé est un texte fixe du profil (une ligne, échappé) : le libellé « Текст в дореформенной орфографии » est dans `profile.json`, pas dans le code. Le corps est fait des parties existantes ; pas de repli dans un repli. Les modèles de titre cités dans une partie repliée comptent pour reconnaître un article déjà en ligne : l'ancien titre « Приказъ № 86. » rapproche encore son ordre.
Forme retenue par l'utilisateur. Sites français et anglais : la langue du site seule. Site russe : titre et texte en russe moderne, puis l'orthographe d'origine repliée à la suite, avec son propre intertitre. Chaque langue reste d'un seul tenant : pas d'alternance section par section entre moderne et ancien.
Alternative écartée : coder cette forme dans le rendu. Le gabarit décrit déjà l'ordre des parties ; un autre profil voudra un autre ordre.
Dans une partie repliée, un intertitre dont aucun modèle ne peut être rempli est omis, et le texte suit le résumé : un ordre sans numéro ni titre en orthographe d'origine reste publiable, comme avant ce changement. Hors d'une partie repliée, et pour le titre de l'article, l'absence reste une erreur. Un intertitre replié qui attend une traduction bloque toujours.
L'aperçu en texte seul montre la partie repliée à plat, sous son résumé.

### D10. Signature : gardée avec le bloc, traduite, dernier paragraphe de chaque texte
La consigne sort la signature du texte (elle sert de champ de fin, D1). Elle revient dans l'article par trois voies, toutes génériques.
- **Lecture** : `signature_old`, la même signature mot pour mot en orthographe d'origine, comme `title_old` ; null quand `signature` est null. Le champ est requis par le schéma ; une page lue avant la version 1.5.0 ne l'a pas : elle reste assemblable, le formulaire de relecture la rouvre avec le champ vide et l'enregistre, exactement comme `title_old` à son introduction.
- **Assemblage** : `signature` et `signature_old` entrent dans `extraKeyFields` (première valeur non vide, sans entrer dans le titre du bloc) ; `signature` reste champ de fin. Deux signatures différentes dans un même bloc : comportement existant, `conflicting_key`, la première est gardée. Aucune raison précise de faire autrement n'a été trouvée : un ordre n'a qu'une signature, et deux valeurs différentes sont le signe de deux ordres soudés ou d'une lecture à reprendre, ce que le drapeau dit.
- **Traduction** : une sortie nommée de plus, `signature`, dont la source est le champ ; elle n'est demandée que si l'ordre est signé (mécanique de la sortie `title`). L'empreinte d'un ordre signé comprend désormais sa signature : sa traduction d'avant devient périmée, c'est voulu. Celle d'un ordre non signé ne change pas.
- **Gabarit** : une partie `{ "type": "line", "templates": […], "align": "right" }`, un paragraphe tiré du premier modèle applicable, comme un titre. Aucun modèle applicable (pas de signature) : la ligne est omise, sans blocage. Elle cite une traduction absente, en erreur ou périmée : la langue attend, comme pour un titre non traduit. Une traduction à jour qui n'a pas cette sortie (ordre non signé) : omise. La ligne est échappée et n'est jamais du Markdown.
Alignement : `align: "right"` rend `<p class="has-text-align-right">`. C'est la classe que l'éditeur du site pose lui-même pour un paragraphe aligné à droite, donc celle que son thème sait rendre ; elle est écrite en dur dans le rendu, seule valeur possible. Alternatives écartées : un attribut `style` (c'est exactement le genre d'attribut libre que l'échappement existe pour interdire, et un filtre de contenu peut le retirer) ; une classe propre à vision (aucun thème ne la connaît : il faudrait livrer une feuille de style au site). Si le thème n'a pas cette classe, la signature reste un paragraphe ordinaire.
Alternative écartée : remettre la signature dans `text`. Elle cesserait d'être un champ de fin lisible à part, et sa traduction (fonction traduite, nom translittéré, glossaire) ne se distinguerait plus du texte.
- **Interface** : une règle d'assemblage `endFields` (`{ "text": "signature", "text_old": "signature_old" }`) dit quel champ gardé avec le bloc se lit à la fin de quel texte. L'onglet des ordres le montre sous le texte lu et sous le texte en orthographe d'origine ; la carte d'une traduction montre la sortie qui traduit ce champ ; l'aperçu de publication montre la ligne du gabarit. Alternative écartée : nommer « signature » dans le code de l'interface, qui ne connaît aucun champ de profil.

### D9. Interface : lecture mise en forme, saisie en Markdown brut
Les champs concernés sont ceux que le profil déclare : avec `markup: "markdown"`, le texte assemblé, les textes supplémentaires et les textes des transformations. Un profil sans `markup` garde exactement son affichage.
Les nœuds sont créés un à un et leur texte posé tel quel : jamais de HTML inséré, la politique de sécurité de la page et ses tests statiques ne bougent pas. Dans le texte lu d'un bloc, les repères de page sont posés à leur place, y compris au milieu d'un paragraphe.
À la relecture d'une page, chaque champ en Markdown a une bascule à deux boutons (« Aperçu », « Modifier », `aria-pressed`). L'aperçu est l'état par défaut. La zone de saisie reste dans la page dans les deux états et porte seule la valeur : enregistrer depuis l'aperçu envoie ce qui a été saisi, la marque « modifié » reste visible, une erreur de validation repasse en saisie. L'état vaut pour le champ le temps de l'écran ; rien n'est mémorisé. La logique d'état est une fonction pure (`lib/preview-toggle.js`).
Alternative écartée : un aperçu permanent à côté de la saisie. Il double la hauteur de chaque champ sur des pages longues, et l'utilisateur a demandé une bascule.

### 7. Correction manuelle : des colonnes sur la ligne du résultat, lues à sa place

Une correction est rangée sur la ligne `block_transforms` du résultat qu'elle corrige, dans quatre colonnes ajoutées (version 12 de la base) : `manual` et `manual_outputs` (le texte principal et les sorties, à l'image de `result` et `result_outputs`), `manual_sha256` (empreinte de la source à l'enregistrement) et `manual_at`. Les colonnes du résultat du modèle ne sont jamais réécrites par une correction : la retirer suffit à y revenir.

Alternative écartée : une table dédiée. Il faudrait y recopier l'identité du bloc (`block_key`) et la tenir en phase avec la ligne du résultat à chaque suppression de page, de document ou de résultat ; sur la même ligne, la correction suit d'elle-même tout ce qui arrive déjà au résultat, et un bloc dont l'identité change n'en hérite pas, sans une ligne de code de plus. Le prix : une seule correction par résultat, sans historique.

La lecture se fait en un seul endroit, là où la ligne devient le résultat rendu (`toBlockTransform`) : quand une correction existe, `text`, `outputs`, l'empreinte et la péremption sont les siens, et `manual: { at }` le dit. Affichage, exports, gabarit et empreinte de l'article lisent tous ce résultat : aucun n'a de cas particulier, et une correction faite après publication change l'empreinte de l'article, donc le rend « à republier ».

Péremption : la règle d'empreinte existante, appliquée à `manual_sha256`. Une correction périmée bloque la publication comme un résultat périmé ; elle n'est pas effacée. La réenregistrer la rattache à l'empreinte courante : c'est l'acte par lequel l'utilisateur la déclare à jour. Les sorties attendues sont celles que le bloc demande à cet instant : un titre apparu depuis devient un champ à remplir.

Validation : `checkOutputs`, extraite de la lecture de la réponse du modèle et partagée avec elle (clés exactement celles demandées, textes non vides), puis, pour une sortie tirée d'un champ du bloc (titre, signature), une ligne de 300 caractères au plus — la borne et la mise sur une ligne que le gabarit applique de toute façon. Le refus porte un motif et le nom de la sortie, que l'écran place sous le champ.

Relance : `request` rend « manual » tant que `replaceManual` n'est pas donné (409 `manual_correction` côté service) ; avec lui, la correction reste lue pendant le calcul et n'est effacée qu'à l'écriture du nouveau résultat — un calcul qui échoue ou qu'on annule ne coûte donc rien. La relance de lot n'a pas ce paramètre : elle saute les corrections périmées ou en erreur et les nomme (`manual`) dans sa réponse.

Rien n'est transmis : l'enregistrement est une écriture locale, sous les mêmes contrôles que les autres (hôte, origine, `Sec-Fetch-Site`, corps borné à 1 Mio).

À l'écran, la saisie non enregistrée vit dans un brouillon par carte, hors de l'arbre affiché : l'onglet se redessine en entier à chaque rafraîchissement, et le brouillon y est reposé (avec le curseur). Quitter l'écran ou l'onglet avec un brouillon modifié suit la règle de la relecture (`canLeave`, même confirmation).

## Risks / Trade-offs

- [« Supprimer le résultat » d'une transformation retirée efface la ligne, correction comprise] → une correction ne se saisit que sur une transformation déclarée ; le cas demande de retirer la transformation du profil après avoir corrigé, et la suppression est déjà confirmée.
- [Une correction réenregistrée sans relecture après un changement de source est déclarée à jour à tort] → c'est un geste explicite, précédé de la mention « périmée » ; le bouton n'est actif sans modification que dans ce cas.

- [Un ordre dont ni la date, ni le lieu, ni la signature n'ont été lus absorbe les textes sans en-tête qui le suivent] → il est signalé dès qu'un en-tête arrive ; corriger un champ de fin à la relecture le clôt.
- [Un ordre daté sous son en-tête, dont le segment d'ouverture n'annonce pas de suite alors qu'il continue] → il est clos dès son ouverture, et ses pages suivantes ne s'y rattachent que déclarées « suite » ; cocher « continue à la page suivante » à la relecture le rouvre.
- [Une signature au milieu d'un ordre (annexe signée, puis suite)] → la suite déclarée se rattache toujours ; une suite non déclarée ouvrirait un bloc sans en-tête, visible à l'écran.
- [Les pages lues avant la version 1.4.0 ont rangé leurs intertitres dans `title`] → leurs segments rejoignent leur ordre, mais les intertitres ne sont pas dans le texte, et un conflit de titre est signalé ; relire ou relancer ces pages les y remet. Aucune relance n'est faite par ce changement.
- [Le modèle balise mal (marque non fermée, titre de trop)] → rendu en texte littéral ; l'aperçu de la relecture le montre avant publication.
- [Un texte déjà publié qui contenait une paire d'astérisques est désormais rendu en italique] → l'article est vu comme modifié à la publication suivante.
- [Une page lue avant la version 1.5.0 est signée mais n'a pas `signature_old`] → l'article russe porte la signature moderne et pas l'ancienne, sans blocage ; relire la page (le champ est proposé vide) la complète.
- [Le thème du site n'a pas la classe d'alignement] → la signature est un paragraphe ordinaire, aligné comme le texte.
- [Le site retire `<details>` pour un compte Éditeur] → non vérifiable ici ; voir Open Questions.
- [Trente pages dans une seule traduction] → voir Open Questions.

## Migration Plan

Une migration de base, version 12 : quatre colonnes ajoutées à `block_transforms` si elles manquent, sans réécrire aucune ligne ; idempotente, rejouée sans effet sur une base à jour dont le numéro de version aurait été perdu. Au premier affichage, les blocs se recomposent. Les articles déjà en ligne gardent l'ancienne forme jusqu'à leur prochaine publication ; l'utilisateur les reprend à la main.

## Open Questions

- À vérifier sur le même brouillon : la classe `has-text-align-right` est-elle gardée et rendue par le thème ?
- À vérifier sur un brouillon réel : le site garde-t-il `<details>` et `<summary>` dans un article envoyé par un compte Éditeur (filtrage du contenu), et le thème les affiche-t-il correctement ?
- Traduction des ordres très longs : faut-il la découper aux titres de niveau 2 pour tenir dans un appel et ne refaire qu'une section après correction ? Non traité ici ; une langue reste aujourd'hui traduite d'un seul appel.
- La bascule de la relecture vaut par champ et par segment ; faut-il qu'un choix vaille pour tous les segments de la page ?
