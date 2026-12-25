## Context

Le noyau envoie l'image d'origine au modèle. Sur le Mac Intel, la lecture de la demande (image et consigne) prend la plus grande part du temps. Le service doit tourner aussi sur un NAS, sans macOS.

Cas de référence, dans les données locales (non publiées) : 277 captures d'écran de 3840 × 2160 d'une visionneuse web. La page n'y occupe qu'environ 40 % des pixels. Autour d'elle : le fond clair de la visionneuse, ses boutons, un fond de numérisation noir, et en bas le début de la page suivante. Trois cadres sont emboîtés : la capture, la numérisation, la page.

## Goals / Non-Goals

Goals : moins de pixels inutiles, des pages droites, sans jamais perdre l'original.
Non-Goals : retouche d'image.

## Decisions

### D1. La préparation est une donnée, pas une image
Pour chaque page sont enregistrés une rotation (0, 90, 180, 270) et un rectangle de recadrage. L'image préparée est calculée à la demande et gardée en cache ; l'original, identifié par son empreinte, ne change pas. L'identité d'un document reste celle de l'original.
Alternative écartée : remplacer l'image, irréversible.

### D2. Traitement côté serveur avec `sharp`
Fonctionne sur macOS et dans un conteneur Linux, avec des binaires fournis.
Alternatives écartées : traiter dans le navigateur (les soumissions par la ligne de commande n'en profiteraient pas) ; Apple Vision (macOS seulement, gardé comme détecteur facultatif).

### D3. Détection proposée, jamais imposée
La détection des bords cherche le rectangle de la page sur le fond. Le résultat est une proposition affichée sur l'image, que l'utilisateur ajuste ou refuse. En traitement de masse, le recadrage automatique est un réglage du profil, désactivé par défaut, avec une marge de sécurité ; une détection peu sûre laisse la page entière.
Sur macOS, la détection de document d'Apple Vision peut être utilisée quand le programme est compilé.

### D6. Un seul cadre : la page
La détection vise la feuille, pas le bloc de texte : une mention en marge ou un numéro de page ne doivent pas être perdus. Quand plusieurs rectangles sont candidats (page suivante visible, panneau de la visionneuse), le plus grand rectangle de papier entier est retenu. Un cadre validé sur une page peut être appliqué à toutes les pages d'un document, utile pour une série de captures identiques.

### D7. Recadrer avant l'envoi
L'outil de cadre et de rotation est d'abord dans l'écran de soumission, parce que le gain de temps se joue à la lecture par le modèle : un clic sur une vignette ouvre la page avec le cadre proposé. « Appliquer à tout le dossier » et « détecter pour chaque page » traitent une série. La préparation part avec la page à la soumission ; le service garde l'original et prépare l'image avant de l'envoyer au modèle. Le même outil reste disponible dans l'écran de relecture.

### D4. Une préparation modifiée ne relance rien d'elle-même
Changer la rotation ou le cadre après une extraction marque l'essai comme fait sur une autre préparation ; relancer est un choix de l'utilisateur.

### D5. Mesurer le gain avant de généraliser
Tâche de vérification : sur des pages relues, comparer durée et accord avec et sans recadrage. Le gain n'est pas acquis : les images d'essai faisaient déjà 1500 px.

## Risks / Trade-offs

- [Un recadrage trop serré coupe une mention en marge] → marge de sécurité, automatique désactivé par défaut, original conservé.
- [Dépendance native] → `sharp` est chargé seulement si une préparation est demandée ; sans lui, les images partent telles quelles.
