## Context

Un travail a aujourd'hui une seule extraction. L'évaluation est une commande qui écrit un rapport. Les JSONL de l'extension contiennent l'image et la fiche relue.

## Goals / Non-Goals

Goals : décider sur des mesures quel montage et quelle consigne utiliser ; ne pas enfermer les données.
Non-Goals : statistiques avancées.

## Decisions

### D1. Plusieurs essais par page
Une page garde tous ses essais (cible : fournisseur et modèle, ou lecteur, interprète et image ; état, erreurs, proposition, version du profil, durée, date, préparation d'image et contexte utilisés). Relancer n'efface rien.
- Un travail reste l'identité stable d'une page : son identifiant ne change pas, et il désigne son essai retenu. État, cible, erreurs et proposition d'un travail sont ceux de l'essai retenu.
- Les relectures sont rattachées à la page, pas à un essai : elles servent de référence à tous les essais.
- Essai retenu : un essai qui se termine avec succès le devient, sauf si la page est déjà relue à partir d'un essai terminé ; alors il ne change que sur demande (« Retenir »). Enregistrer une relecture depuis un autre essai le retient d'abord.
- Un essai se supprime par le même chemin que la suppression d'une page (proposition immuable hors de ce chemin) ; le dernier essai d'une page ne se supprime pas ; si l'essai supprimé était retenu, le plus récent essai terminé le devient.
- La file traite les essais en attente dans l'ordre de création, un à la fois. Le contexte de la page précédente reste celui de cette page : sa relecture, sinon son essai retenu.
- Migration : chaque travail existant devient le premier essai, retenu, de sa page, sous le même identifiant ; les propositions ne sont pas recopiées (leur colonne de rattachement est renommée), les relectures sont recopiées à l'identique vers une table rattachée au travail ; une transaction, vérifiée avant validation, après une copie complète de la base.
Alternative écartée : soumettre à nouveau la page, qui crée des documents en double (c'est ce que les essais manuels ont fait).

### D2. Comparaison
Tableau par champ et par personne, une colonne par essai terminé, plus la dernière relecture si elle existe. Les états sont ceux de l'évaluation, calculés par le même code : identique, même valeur écrite autrement, différent, manquant, en trop, vide des deux côtés. Seule différence : ici, un écart d'accents compte comme un écart de forme ; l'évaluation, dont les mesures doivent rester comparables, continue de le compter comme un désaccord. Sans relecture, les valeurs sont côte à côte, sans état. Chaque état porte un signe, lisible sans la couleur.

### D3. Évaluation dans l'interface
Une évaluation est un travail de fond sur un échantillon de pages relues de la base, avec un montage et une version de profil. Son rapport, sans valeurs, est conservé et comparable aux précédents. La commande `eval` reste.

### D4. Import des pages relues
Un JSONL de l'extension devient un document dont chaque page porte une relecture et aucune extraction. L'empreinte de l'image évite les doublons (les jeux actuels en contiennent).

### D5. Export
JSONL au format de l'extension, et CSV à une ligne par personne. Filtrable par document, profil et période. L'export contient des données personnelles : il est demandé explicitement, jamais automatique.

### D6. Champs à risque
Pour chaque champ, part des relectures où la proposition a été corrigée ou vidée, par montage. Au-delà d'un seuil, le champ porte une marque discrète dans le formulaire.

### D7. Sauvegarde
Une archive de la base et des images, créée à la demande, et une restauration au démarrage sur un dossier vide. Les clés chiffrées y restent chiffrées.

## Risks / Trade-offs

- [Une évaluation occupe la file pendant des heures sur processeur] → elle passe après les travaux soumis et peut être suspendue.
- [Import volumineux] → traité par lots, comme la soumission d'un dossier.
