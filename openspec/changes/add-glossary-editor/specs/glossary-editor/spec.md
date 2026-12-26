## ADDED Requirements

### Requirement: Glossaire effectif
Le glossaire appliqué aux traductions d'un profil SHALL être la fusion du glossaire de son fichier et des entrées locales de l'utilisateur, et toute lecture du glossaire (choix des termes joints à une consigne, empreinte de péremption, termes montrés avec une traduction) MUST passer par cette fusion. Le service MUST NOT écrire le fichier du profil.

#### Scenario: Entrée locale de même terme
- **WHEN** une entrée locale porte le même terme source qu'une entrée du fichier, casse et forme Unicode ignorées
- **THEN** l'entrée locale la remplace en entier, à la place de l'entrée du fichier

#### Scenario: Entrée locale nouvelle
- **WHEN** une entrée locale porte un terme absent du fichier
- **THEN** elle s'ajoute à la suite des entrées du fichier

#### Scenario: Entrée désactivée
- **WHEN** l'utilisateur désactive une entrée
- **THEN** elle n'est plus jointe à aucune consigne et reste listée comme désactivée

#### Scenario: Retour à la valeur du profil
- **WHEN** l'utilisateur supprime l'entrée locale qui remplaçait une entrée du fichier
- **THEN** l'entrée du fichier s'applique de nouveau

#### Scenario: Sans entrée locale
- **WHEN** aucune entrée locale n'existe pour un profil
- **THEN** le glossaire effectif est celui du fichier et aucune traduction gardée ne change d'état

#### Scenario: Le fichier change et heurte une entrée locale
- **WHEN** une nouvelle version du fichier porte une graphie qu'une entrée locale porte déjà
- **THEN** l'entrée locale l'emporte, la graphie est retirée de l'entrée du fichier, et le heurt est signalé à l'écran

### Requirement: Variantes de graphie
Une entrée du glossaire SHALL pouvoir porter plusieurs graphies de son terme source, dans le fichier du profil comme dans une entrée locale ; elle est reconnue quand l'une d'elles figure dans le texte, et la ligne jointe à la consigne MUST citer la graphie rencontrée. Une graphie MUST NOT appartenir à deux entrées.

#### Scenario: Variante rencontrée
- **WHEN** un texte contient une variante d'une entrée et non son terme principal
- **THEN** la consigne reçoit l'équivalent de l'entrée, sur une ligne qui cite la variante

#### Scenario: Fusion de doublons
- **WHEN** deux entrées voisines de mêmes équivalents sont réunies en une entrée à variantes
- **THEN** les lignes jointes aux consignes sont les mêmes, dans le même ordre, et aucune traduction ne périme

#### Scenario: Graphie déjà prise
- **WHEN** une entrée est enregistrée avec un terme ou une variante qu'une autre entrée porte déjà
- **THEN** elle est refusée, le refus désigne le champ et nomme l'autre entrée

### Requirement: Ajout et modification distincts
Une écriture SHALL dire si elle ajoute une entrée ou en modifie une, en désignant l'entrée modifiée. Un ajout MUST NOT remplacer une entrée qui porte déjà ce terme, casse ignorée, et un renommage MUST NOT écraser une autre entrée. Une entrée enregistrée SHALL être active, sauf demande contraire dans la même écriture.

#### Scenario: Ajout d'un terme existant
- **WHEN** une entrée est ajoutée avec le terme d'une entrée du profil, locale ou désactivée
- **THEN** elle est refusée (`422 invalid_glossary_entry`, champ « source », « ce terme existe déjà : modifiez l'entrée existante ») et rien n'est remplacé

#### Scenario: Modification explicite
- **WHEN** l'écriture désigne l'entrée qu'elle modifie, du profil ou locale
- **THEN** l'entrée locale remplace celle du fichier ou la précédente ; si l'entrée désignée n'existe pas, la réponse est « introuvable »

#### Scenario: Renommage vers un terme pris
- **WHEN** une entrée locale est renommée vers le terme d'une autre entrée
- **THEN** l'écriture est refusée de la même façon et aucune des deux entrées n'est supprimée

#### Scenario: Désactivation orpheline
- **WHEN** une entrée du profil a été désactivée, que le fichier ne porte plus ce terme, et qu'une entrée locale est ajoutée à ce terme
- **THEN** l'entrée ajoutée est active

#### Scenario: Entrée désactivée modifiée
- **WHEN** l'utilisateur modifie une entrée désactivée
- **THEN** elle reste désactivée, parce que l'écran le demande dans la même écriture

### Requirement: Valeurs sûres
Les valeurs d'une entrée locale MUST respecter les règles du fichier du profil : longueur bornée, ni accolade, ni caractère de contrôle, ni séparateur de ligne ou de paragraphe Unicode, nombre d'entrées, de variantes et de langues borné. Une valeur qui ne les respecte pas MUST NOT être jointe à une consigne.

#### Scenario: Valeur refusée
- **WHEN** une entrée est envoyée avec une accolade, un saut de ligne ou un texte trop long
- **THEN** elle est refusée avec un message qui désigne le champ, et rien n'est écrit

#### Scenario: Ligne de la base altérée
- **WHEN** une ligne du glossaire local ne respecte plus ces règles
- **THEN** elle n'est pas lue et n'atteint aucune consigne

#### Scenario: Séparateur de ligne Unicode
- **WHEN** un terme, une variante, un équivalent ou une note porte U+2028 ou U+2029
- **THEN** l'entrée est refusée, comme pour un saut de ligne

### Requirement: Coût de la reconnaissance borné
Le système MUST borner le coût de la reconnaissance des termes : au plus 600 graphies par glossaire (termes et variantes) et au plus 8 mots par graphie, au fichier du profil comme aux entrées locales et au calcul du glossaire effectif, avec un cache de motifs plafonné.

#### Scenario: Trop de graphies
- **WHEN** un fichier de glossaire, ou une écriture locale, porterait le glossaire au-delà de 600 graphies, ou une graphie au-delà de 8 mots
- **THEN** le fichier est refusé au chargement, l'écriture est refusée avec un message qui dit la borne ; une modification qui n'ajoute aucune graphie reste permise

#### Scenario: Glossaire hors bornes dans la base
- **WHEN** le glossaire fusionné dépasse quand même 600 graphies
- **THEN** le glossaire effectif s'arrête à cette borne, et le service répond toujours

### Requirement: Écran du glossaire
L'interface SHALL offrir, pour chaque profil dont une transformation emploie le glossaire, un écran qui liste les entrées (terme, variantes, une colonne par langue cible, note, origine : profil, modifiée, locale ou désactivée), permet de les chercher, d'en ajouter, de les modifier, de les désactiver ou réactiver, de supprimer une entrée locale et de revenir à la valeur du profil. L'écran SHALL être atteignable depuis les réglages et depuis l'onglet des blocs d'un document.

#### Scenario: Cible vide
- **WHEN** l'utilisateur laisse vide l'équivalent d'une langue
- **THEN** aucun équivalent n'est fixé pour cette langue et le modèle traduit librement

#### Scenario: Refus désigné
- **WHEN** le service refuse une entrée
- **THEN** le message est posé sous le champ fautif et la saisie est gardée

#### Scenario: Doublon signalé avant l'envoi
- **WHEN** l'utilisateur enregistre une entrée dont le terme ou une variante est déjà porté par une autre entrée, casse ignorée
- **THEN** l'écran le dit sans rien envoyer, sous le champ en cause, et propose d'ouvrir l'entrée existante

#### Scenario: Quitter avec une saisie
- **WHEN** l'utilisateur change d'écran avec une saisie non enregistrée dans le formulaire et refuse la confirmation
- **THEN** l'écran et la saisie restent

#### Scenario: Depuis les blocs
- **WHEN** l'utilisateur lit les blocs d'un document dont le profil emploie un glossaire
- **THEN** un lien mène au glossaire du profil, qu'un terme ait été reconnu ou non

### Requirement: Conséquence annoncée
Avant d'enregistrer une modification du glossaire, l'écran SHALL dire combien de traductions à jour du profil deviendront périmées. Le système MUST NOT relancer une traduction du fait d'une modification du glossaire.

#### Scenario: Traductions touchées
- **WHEN** la modification change un terme appliqué à des traductions à jour
- **THEN** leur nombre est dit, avec celui des traductions corrigées à la main, et rien n'est écrit avant la confirmation

#### Scenario: Aucune traduction touchée
- **WHEN** la modification ne change aucune consigne d'une traduction à jour
- **THEN** elle est enregistrée et l'écran dit qu'aucune traduction n'est périmée

#### Scenario: Saisie corrigée pendant la confirmation
- **WHEN** l'utilisateur modifie un champ alors que la confirmation est demandée, ou pendant que le service calcule la conséquence
- **THEN** la demande de confirmation est refermée et rien n'est enregistré : ce qui est enregistré est toujours ce qui est affiché, après une nouvelle demande

#### Scenario: Après l'enregistrement
- **WHEN** une modification confirmée est enregistrée
- **THEN** les traductions touchées sont périmées dans la langue concernée seulement, et aucune n'est mise en file

### Requirement: Essai de reconnaissance
L'écran SHALL permettre de coller une phrase et de voir quelles entrées y sont reconnues, sous quelle graphie et dans quel passage. Le calcul MUST être fait par le service sans appel à un modèle.

#### Scenario: Terme reconnu par une variante
- **WHEN** la phrase contient une variante d'une entrée
- **THEN** l'entrée est listée avec cette variante et le passage du texte

#### Scenario: Rien de reconnu
- **WHEN** aucune graphie connue ne figure dans la phrase
- **THEN** l'écran le dit et propose d'ajouter la graphie en variante

### Requirement: Export
L'écran SHALL permettre de télécharger le glossaire effectif au format du fichier du profil.

#### Scenario: Fichier rechargeable
- **WHEN** l'export remplace le fichier du profil dans le dépôt
- **THEN** le profil se charge sans erreur et applique les mêmes équivalents

### Requirement: Routes protégées
Les routes du glossaire MUST appliquer les contrôles des autres routes : hôte local, origine autorisée, refus des requêtes venues d'un autre site, corps en JSON de taille bornée.

#### Scenario: Requête d'un autre site
- **WHEN** une écriture du glossaire arrive avec « Sec-Fetch-Site: cross-site »
- **THEN** elle est refusée et rien n'est écrit
