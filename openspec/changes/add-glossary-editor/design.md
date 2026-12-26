## Context

Le glossaire d'un profil est lu de `profiles/<id>/glossary.json` au démarrage. Une transformation qui l'emploie reçoit dans sa consigne les entrées dont le terme figure dans le texte ; les lignes jointes entrent dans l'empreinte du résultat, de sorte qu'une entrée appliquée qui change périme la traduction de la langue concernée. Les profils sont livrés avec le dépôt : le service ne les écrit pas.

## Goals / Non-Goals

Goals : que l'utilisateur voie et tienne le glossaire lui-même ; qu'une graphie flottante ne demande plus de ligne dupliquée ; qu'il comprenne pourquoi un terme n'a pas été reconnu ; qu'il sache ce qu'une modification périme avant de la faire.
Non-Goals : changer la règle d'empreinte ou de reconnaissance ; relancer des traductions ; écrire dans le dépôt.

## Decisions

### D1. Deux sources, une fusion, un seul point de lecture
Le glossaire effectif est calculé à chaque lecture : le fichier du profil, puis les entrées locales (table `glossary_entries`, version 13 du schéma). Une entrée locale de même terme (casse et forme Unicode ignorées, comme pour la validation du fichier) remplace l'entrée du fichier à sa place ; les entrées seulement locales s'ajoutent à la suite, dans l'ordre de leur création. L'ordre compte : il est celui des lignes jointes à la consigne, donc de l'empreinte. Le magasin n'offre qu'une lecture (`effective`) ; le choix des termes, l'empreinte et les termes montrés la prennent tous.
Alternative écartée : copier le fichier dans la base à la première modification. Les corrections apportées ensuite au fichier (une nouvelle version du profil) n'atteindraient plus l'utilisateur, et rien ne dirait ce qu'il a changé lui-même.
Alternative écartée : écrire le fichier du profil depuis le service. Le dépôt est en lecture seule dans l'image, et un fichier modifié sur place se perd à la mise à jour. L'export sert à reporter le glossaire dans le dépôt, par une personne.

### D2. Une ligne par terme ; la désactivation est un état de cette ligne
Une ligne locale porte le terme, son contenu (variantes, cibles, note, en JSON) et un indicateur « désactivée ». Sans contenu, elle ne fait que désactiver l'entrée du fichier ; la réactiver supprime la ligne et rend l'entrée au profil. Avec contenu, désactiver puis réactiver garde la modification. Supprimer la ligne rend toujours la valeur du profil (« revenir à la valeur du profil ») ou fait disparaître une entrée seulement locale.
Alternative écartée : une table de désactivations à part. Deux tables pour un même terme pouvaient se contredire.
Le terme d'une entrée du profil ne se renomme pas : il l'identifie. Ses autres graphies sont des variantes ; une entrée seulement locale se renomme.

### D3. Variantes : une ligne par graphie rencontrée
`variants` est une liste facultative de graphies, soumise aux règles du terme. Pour chaque entrée qui a une cible, la consigne reçoit une ligne par graphie présente dans le texte, qui cite cette graphie. C'est exactement ce que produisaient deux entrées voisines de mêmes équivalents : fusionner des doublons en variantes ne change ni les lignes ni leur ordre, donc aucune empreinte.
Alternative écartée : une seule ligne par entrée, citant le terme principal. Le modèle recevrait une graphie absente du texte, et toutes les traductions où une variante figure auraient périmé à la fusion.
Une graphie n'appartient qu'à une entrée : le fichier est refusé au chargement s'il en porte une deux fois, et une écriture locale qui en ferait naître une est refusée en désignant le champ.

### D4. Le fichier change sous des entrées locales
Une nouvelle version du profil peut porter une graphie qu'une entrée locale porte déjà. La fusion ne peut pas échouer (elle sert chaque traduction) : l'entrée locale l'emporte, la graphie est retirée de l'entrée du fichier (ou l'entrée du fichier écartée si c'est son terme), et le heurt est rendu avec le glossaire pour que l'écran le dise.
Alternative écartée : refuser de démarrer. Une mise à jour du dépôt bloquerait le service pour une ligne de glossaire.

### D5. Protections des valeurs
Une valeur du glossaire est jointe à une consigne. Les entrées locales passent la même validation que le fichier (longueur, ni accolade ni caractère de contrôle, nombre de variantes, de langues et d'entrées), à l'écriture et de nouveau à chaque lecture de la base : une ligne qui ne la passerait plus n'est pas lue.

### D6. Conséquence calculée, jamais appliquée d'office
Avant une écriture, l'écran demande au service combien de traductions à jour changeraient d'empreinte avec le glossaire qui en résulterait : même calcul que la péremption, sur les documents du profil, sans rien écrire. Sans traduction touchée, l'écriture suit ; sinon le nombre est dit (et combien portent une correction manuelle) et la confirmation attendue. Supprimer une entrée locale ou revenir à la valeur du profil efface une saisie : toujours confirmé. Rien n'est mis en file.
Alternative écartée : périmer en silence, comme une modification du fichier aujourd'hui. L'utilisateur découvrirait ensuite des publications bloquées.
Alternative écartée : relancer les traductions touchées. Elles partent à un fournisseur, parfois distant et payant : la décision reste à l'utilisateur, document par document.

### D7. Routes
`GET /profiles/:id/glossary` (glossaire effectif, origine de chaque entrée, langues, heurts), `GET /profiles/:id/glossary.json` (export), `PUT` et `DELETE /profiles/:id/glossary/entries` (écriture, suppression de l'entrée locale), `POST /profiles/:id/glossary/impact` (conséquence), `POST /profiles/:id/glossary/match` (essai de reconnaissance). Elles passent par la table des routes : hôte, origine, Sec-Fetch-Site, type et taille du corps sont vérifiés comme pour les autres.

### D8. Place de l'écran
`#/reglages/glossaire/<profil>` : les réglages listent les profils dont une transformation emploie le glossaire ; l'onglet des blocs d'un document y mène par un lien dans sa barre (présent même quand aucun terme n'a été reconnu, ce qui est justement le cas à comprendre) et sous les termes appliqués de chaque traduction.
Alternative écartée : un onglet du document. Le glossaire est celui du profil, commun à tous ses documents.

## Risks / Trade-offs

- La conséquence parcourt tous les documents du profil : coût proportionnel au fonds, payé seulement à la demande.
- Le glossaire local est celui de l'installation, pas d'un compte : à revoir avec les comptes.
- Deux graphies proches peuvent être reconnues dans le même passage (« герл- » reconnaît « герль- ») : deux lignes de même équivalent sont alors jointes. C'était déjà le cas avec deux entrées ; le changer aurait périmé les traductions existantes.
