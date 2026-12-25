# Mesures des modèles

Mesures du 25/12/2026 sur un Mac Intel, modèles Ollama sur processeur seul. Aucune valeur extraite
n'est reproduite ici.

## Conclusion

**`qwen3-vl:32b-instruct` n'est pas acceptable sur Mac Intel : à réserver à Apple Silicon.** Le
résultat est encourageant, et un ajustement de la consigne le rapprocherait sûrement encore de la
relecture, mais 25 minutes par page, à un demi-jeton par seconde, c'est trop.

**`qwen3.5:9b` en lecture directe est acceptable sur Mac Intel.** Constat du relecteur sur deux
pages OFPRA le 25/12/2026 : peu d'erreurs, environ 5 minutes par page (311 et 323 s). C'est un modèle
généraliste doté de la vision, utilisé seul, sans double passe. Constat à l'usage, pas encore une
mesure sur un échantillon relu.

Le service peut rester sur une machine et viser un Ollama sur une autre avec `VISION_OLLAMA_URL` (les
images y sont alors envoyées).

## Une page relue, sept montages

La même page pour tous, comparée champ par champ à sa relecture, sur 15 champs (les commentaires,
texte libre, diffèrent toujours). « Justes » compte aussi les champs laissés vides à raison.
« Ajoutés » : remplis alors que la relecture est vide.

| Montage | Durée | Justes | Différents | Manquants | Ajoutés | Langue rendue |
| --- | --- | --- | --- | --- | --- | --- |
| `qwen3-vl:32b-instruct` | 25 min | 11 | 2 | 0 | 2 | Français |
| `qwen3-vl:4b-instruct` | 6 min | 9 | 4 | 0 | 2 | Russe |
| `apple-vision+qwen3.5:9b` | 3 min 16 | 9 | 2 | 2 | 2 | Français |
| `screen-ai+qwen3.5:9b` | 2 min 48 | 8 | 3 | 2 | 2 | Français |
| `apple-vision+ministral-3:8b` | 4 min 11 | 8 | 5 | 0 | 2 | Français |
| `apple-vision+bonsai-2:9b` | 5 min 11 | 7 | 6 | 1 | 1 | Russe |
| `qwen3-vl:4b-instruct+bonsai-2:9b` | (3 min 35) | 7 | 6 | 1 | 1 | Russe |

La relecture dit « Français ». Cette page est manuscrite : le tableau mesure donc la lecture de l'écriture à la main, pas celle du tapuscrit.

**Limites.** Une page, un passage par montage, avec l'échantillonnage par défaut des modèles
(température 1 pour `bonsai-2` et `qwen3-vl`) : un écart d'un ou deux champs peut venir du hasard.
Les durées du 4B et d'Apple Vision avec Bonsai ont été prises pendant qu'une autre mesure tournait.
Celle de la double passe entre parenthèses n'est pas comparable : elle a réutilisé le cache des
travaux précédents (même image, même consigne).

**À vérifier sur la page.** Cinq montages sur six remplissent le lieu de naissance, vide dans la
relecture : c'est peut-être un oubli de relecture.

## Lecture ou interprétation ?

La transcription d'Apple Vision est conservée avec chaque résultat. Sur cette page, les dates
fausses manquaient déjà dans le texte lu. Le père, entier dans le texte, est perdu par `bonsai-2`
et par `qwen3.5`. Avec la même lecture, `bonsai-2` (7) fait moins bien que `qwen3.5` (9), de même
architecture et moins compressé : rien n'indique un manque de français, ses commentaires sont en
français.

## Où passe le temps

| Modèle | Lecture de la demande | Écriture de la réponse |
| --- | --- | --- |
| `qwen3-vl:32b-instruct` (consigne et image) | 3420 jetons à 3,9 par seconde | 294 jetons à 0,53 par seconde |
| `qwen3-vl:4b-instruct` (consigne et image) | 3420 jetons à 13 par seconde | 243 jetons à 2,7 par seconde |
| `ministral-3:8b` (consigne et transcription) | 2608 jetons à 20 par seconde | 315 jetons à 3,1 par seconde |
| `qwen3.5:9b` (consigne et transcription) | 2038 jetons à 20 par seconde | 242 jetons à 3,1 par seconde |
| `bonsai-2:9b` (consigne et transcription) | 2038 jetons à 9,6 par seconde | 268 jetons à 3,1 par seconde |

En double passe, la consigne précède la transcription : tant que l'interprète reste chargé, il la
réutilise d'une page à l'autre (1028 jetons à relire au lieu de 2038 observés). Mémoire occupée :
29 Go pour le 32B, 8 Go pour le 4B, 4 Go pour `bonsai-2`. Aucun de ces montages n'utilise le
raisonnement (`think`).

## Apple Vision, lecture seule

Part des mots des valeurs relues retrouvés dans le texte lu. C'est un plancher : la relecture
normalise les dates, traduit des valeurs et transcrit les noms cyrilliques en français.

| Pages relues | Nombre | Mots retrouvés | Années retrouvées |
| --- | --- | --- | --- |
| français | 41 | 46 % | |
| russe | 20 | 23 % | 12 sur 29 |
| allemand | 11 | 34 % | 18 sur 21 |
| serbe | 2 | 26 % | 1 sur 3 |
| italien | 1 | 87 % | 2 sur 2 |

Durée médiane : 4 s par page. Le cyrillique est détecté sur 19 des 20 pages russes.

Sur une image de synthèse imprimée et nette, en part de caractères justes : français, russe et
italien 100 %, allemand 97 %, serbe latin 95 % (`đ` lu `d`), serbe cyrillique 84 % (les lettres
propres au serbe sont fausses : Apple Vision ne prend pas cette langue en charge). La liste de
langues et la détection automatique n'y changent rien.

### Filtre `documentEnhancer`

Sur les mêmes 41 pages françaises, passer l'image par `CIDocumentEnhancer` avant la lecture ne
change rien : 46 % sans filtre, 45 % avec la force 1, 46 % avec la force 3 (avec la force 1,
12 pages mieux lues et 12 moins bien). Les images essayées sont des exports de 1500 px ; l'essai
n'a pas été fait sur des numérisations en pleine taille.

## Screen AI de Chrome, lecture seule

Essai avec un prototype hors dépôt qui appelle la bibliothèque d'OCR que Chrome télécharge
(composant « Screen AI » 153.8), sur les mêmes pages qu'Apple Vision. Même mesure : part des mots
des valeurs relues retrouvés dans le texte lu.

| Pages relues | Nombre | Apple Vision | Screen AI |
| --- | --- | --- | --- |
| français | 41 | 46 % | 49 % |
| russe | 20 | 23 % | 23 % |
| allemand | 11 | 34 % | 31 % |
| serbe | 2 | 26 % | 19 % |
| italien | 1 | 87 % | 87 % |

Sur les pages françaises, Screen AI lit mieux les noms (52 % contre 45 %), les adresses (60 % contre
55 %) et la nationalité (78 % contre 68 %), moins bien les noms des parents (27 % et 35 % contre 38 %
et 42 %). Durée médiane : 0,7 s par page, contre 4 s.

Sur l'image de synthèse multilingue, Screen AI lit les neuf lignes sans faute de lettre, serbe
cyrillique et latin compris, là où Apple Vision échoue sur le serbe. Sur les deux pages serbes
réelles, ce n'est pas confirmé : l'échantillon est trop petit.

Sur la page manuscrite de référence (une seule page), Apple Vision retrouve 12 des 18 mots des
valeurs relues, Screen AI 8 : nom et date de naissance à égalité, Screen AI en retrait sur la
nationalité, les parents et l'adresse. La part de manuscrit des autres pages mesurées n'est pas
connue.

Sur 40 documents français de deux pages (deux lignes consécutives de même nom dans les jeux relus) :

| | Page 1, mots | Page 1, noms | Page 2, mots | Page 2, noms |
| --- | --- | --- | --- | --- |
| Apple Vision | 40 % | 38 % | 53 % | 60 % |
| Screen AI | 41 % | 42 % | 59 % | 71 % |

Contrôle visuel d'un fichier de 21 pages : 12 sont manuscrites ou des formulaires remplis à la main,
9 tapuscrites. Dans ses trois documents de deux pages nets, l'ordre est formulaire rempli à la main
puis certificat tapuscrit ; un quatrième a deux pages manuscrites. Si cet ordre vaut pour l'ensemble,
la colonne « page 1 » mesure surtout le manuscrit et « page 2 » le tapuscrit : les deux lecteurs sont
à égalité sur le manuscrit (40 et 41 %), Screen AI devant sur le tapuscrit (59 % contre 53 %, 71 %
contre 60 % sur les noms). Ce contrôle porte sur un seul fichier.

Dans les jeux relus, chaque ligne est une vue avec sa propre indexation (une indexation par visuel) :
la fiche de référence décrit bien la page mesurée. L'ordre des lignes est celui des enregistrements
par le relecteur, pas celui des pages du dossier, et rien ne relie deux pages d'un même document.

Les deux lecteurs sont donc proches sur ces pages ; Screen AI est six fois plus rapide et ne dépend
pas de macOS. La bibliothèque et ses modèles appartiennent à Google et ne sont pas distribués avec
ce projet.

## Gemini : le modèle compte plus que le schéma

Une même page (allemand et anglais), dont la relecture donne la nationalité « Apatride », rejouée
par le service le 25/12/2026 :

| Modèle | Schéma imposé | Essais | Nationalité rendue |
| --- | --- | --- | --- |
| `gemini-2.5-flash-lite` | oui | 4 | « Russe » 3 fois, « Allemande » 1 fois |
| `gemini-2.5-flash-lite` | non | 5 | « Russe » 5 fois |
| `gemini-2.5-flash` | oui | 2 | « Apatride » 2 fois |
| `gemini-3-flash-preview` | oui | 2 | « Apatride » 2 fois |

Les deux modèles plus grands donnent aussi la bonne situation familiale (vide) et les deux langues,
en 2 à 11 secondes. Imposer ou non le schéma JSON ne change rien ici ; le réglage `freeOutput` d'un
profil permet de ne pas l'imposer à un fournisseur, mais rien ne le justifie pour l'instant. Une
seule page : à confirmer sur d'autres.

