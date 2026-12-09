# Coordonnées, barèmes personnels et feuille de route pédagogique (v0.11.0, 09/12/2026)

Cette version répond à trois demandes :

1. **Coordonnées.** L’adresse e-mail et le numéro de téléphone sont saisis une seule fois dans l’onglet « Crédit & Dossier LBP ». Les courriers types les reprennent ensuite automatiquement.
2. **Feuille de route pédagogique.** Elle explique désormais chaque chapitre et chaque étape longuement et simplement, pour quelqu’un qui découvre l’achat immobilier et le crédit, sans rien perdre en rigueur.
3. **Barèmes.** Ce qui, dans l’onglet « Barèmes réglementaires 2026 », relevait en réalité de votre dossier personnel a été déplacé ou complété dans la feuille de route et dans l’onglet Crédit.

Chaque changement est couvert par des tests écrits avant le code, et vus en échec.

## 1. Coordonnées dans « 1. Informations de base »

La rubrique 1 de l’onglet Crédit s’appelle désormais **« 1. Informations de base »**. Elle contient le nom, le téléphone et l’adresse e-mail. Un court texte explique à quoi ils servent : ils restent sur l’ordinateur et ne sont envoyés à personne.

### Validation (identique dans l’interface et sur le serveur)

**Téléphone :**
- numéro français : 10 chiffres commençant par 0, ou +33 suivi de 9 chiffres ;
- numéro étranger : « + » puis 8 à 15 chiffres (norme E.164) ;
- les numéros français sont remis en forme par paires (« 01 99 00 00 00 », « +33 6 39 98 00 00 ») ;
- limite : 30 caractères.

**E-mail :**
- forme `nom@domaine.extension` ;
- 254 caractères au plus, partie locale de 64 caractères au plus ;
- caractères de contrôle et marques de sens d’écriture refusés.

**Application :**
- la remise en forme s’applique à l’enregistrement du profil et à l’import d’une sauvegarde ;
- un profil enregistré avant cette version, qui n’a pas encore ces champs, reste valide (champs vides).

### Courriers

Les 25 courriers types se signent avec le nom, le téléphone et l’e-mail.

- **Champ vide :** le repère entre crochets reste (« [Téléphone] », « [Adresse e-mail] ») et compte dans les passages à compléter.
- **Courrier déjà modifié et enregistré :** ses repères de signature encore entre crochets sont complétés, sans autre changement au texte.

## 2. Feuille de route pédagogique

### Ce qui a été ajouté

- **« En clair » dans chacune des 44 étapes possibles**, avant tout le reste :
  - entre 3 et 4 paragraphes ;
  - de 780 à 1 550 caractères environ par étape ;
  - les mots du métier expliqués au passage : apport, taux d’endettement, reste à vivre, condition suspensive, quotité, TAEG, intérêts intercalaires…
- **« Ce chapitre en clair » pour chacun des 10 chapitres possibles**, avant l’introduction existante.
- **La « Prochaine action »**, en haut de page, reprend le premier paragraphe « En clair » de l’étape.
- **Un guide « Comment lire cette feuille de route »**, repliable, en tête de page. Il explique :
  - les chapitres, les étapes et les étiquettes ;
  - la pastille de date et ses couleurs ;
  - les courriers, les informations reçues et les chiffres ;
  - le lexique et le rythme ;
  - les limites de l’outil.
- **Un lexique de 63 mots**, repliable, en bas de page, rangé par ordre alphabétique. Ses définitions sont simples et complètes, et ses règles chiffrées sont les mêmes que dans les étapes :
  - 35 % d’endettement ;
  - 10 jours de rétractation ;
  - acceptation de l’offre de prêt au 11e jour ;
  - indemnités de remboursement anticipé plafonnées à 6 mois d’intérêts et 3 % du capital ;
  - seuil de 200 000 € de la loi Lemoine ;
  - revenu fiscal de référence N-2 pour le PTZ ;
  - appels de fonds 35 / 70 / 95 %.
- **Chaque règle d’or est expliquée.** La règle d’origine est conservée mot pour mot, puis suivie de son « pourquoi ».

Le guide et le lexique restent ouverts d’un affichage à l’autre s’ils ont été ouverts (cocher une étape n’a plus pour effet de les refermer). Le bouton « Imprimer » ajoute le lexique au document imprimé ; le guide, propre à l’écran, n’est pas imprimé.

### Ton et rigueur

- **Ton :**
  - le vouvoiement de l’application ;
  - des phrases complètes et des exemples concrets ;
  - des mots rassurants (« c’est normal », « personne ne les connaît au départ », « posez toutes vos questions ») ;
  - aucun accord de genre supposé (« rien ne vous oblige », « sans co-emprunteur »).
- **Aucune règle nouvelle, aucun chiffre personnel.**
  - Les montants restent dans les actions de l’étape, calculés depuis le profil.
  - Les règles reprises (délais, plafonds, articles) sont celles des textes détaillés de l’étape, déjà vérifiés lors des audits précédents ([feuille de route](AUDIT-2026-12-08-feuille-de-route.md), [demandes écrites](AUDIT-2026-12-08-demandes-ecrites.md), [courtier](AUDIT-2026-12-08-courtier.md), [enveloppes](AUDIT-2026-12-08-enveloppes-apport.md), [recueil](AUDIT-2026-12-08-recueil.md)).
- **Votre banque de référence est nommée.** Les explications reprennent le nom de la banque choisie dans le comparateur. Aucune ne cite « La Banque Postale » en dur, hormis le nom de l’onglet « Crédit & Dossier LBP ».
- **Formulations resserrées à la relecture**, pour rester exactes :
  - l’offre de prêt tombe si la vente n’est pas signée dans les 4 mois **qui suivent son acceptation** ;
  - au début du prêt, la part d’intérêts est **plus élevée qu’à la fin** (et non « la plus grande », faux à taux bas) ;
  - la garantie financière d’achèvement **doit figurer dans l’acte de vente** (on demande dès la réservation qui la délivre) ;
  - en achat sur plan, l’acte transfère les droits **au fur et à mesure de la construction** ;
  - durée HCSF : 27 ans « dans certains cas, **notamment** pour le neuf ».

### Typographie

Le texte affiché garde désormais une espace insécable à l’intérieur des guillemets et avant « : ; ? ! ». Avant ce correctif, un guillemet pouvait rester seul en fin de ligne (« les « ↵ frais de notaire »). Les notes et courriers saisis par vous ne sont pas modifiés.

## 3. Barèmes : ce qui relevait de votre dossier

| Constat dans l’onglet Barèmes | Correction |
|---|---|
| La garantie (Crédit Logement ou hypothèque) ne pouvait être ajustée qu’en modifiant les taux du barème, donc pour tout le monde et pour tous les calculs. | Nouvelle information « Frais de garantie écrits », à noter dans la feuille de route : à l’accord de principe, puis à l’offre de prêt de votre banque de référence, qui l’emporte. Elle remplace l’estimation dans toutes les enveloppes, verrouille le champ de l’onglet Crédit (rubrique 4, avec la case « J’ai le montant écrit de la garantie ») et garde la part restituée estimée, sans jamais dépasser le montant écrit. L’offre d’une autre banque n’est pas appliquée : elle est seulement notée. |
| Les plafonds de ressources (PTZ, BRS / PSLA, TVA 5,5 %, Action Logement) n’étaient lisibles que pour un ménage type, dans les barèmes. | L’onglet Crédit (rubrique 3) affiche les plafonds **de votre foyer** : nombre de personnes et catégorie, comparaison avec votre revenu fiscal de référence (mise à jour pendant la saisie), marge ou dépassement en euros, prix maximal pour rester sous le plafond du PTZ (plafond × 9). Les mêmes lignes apparaissent dans les étapes « Mettre le profil à jour », « Vérifier votre droit au prêt Action Logement » et « Se positionner sur les programmes neufs ». |
| Les explications des barèmes (garantie, frais de dossier, courtier) laissaient croire que vos montants personnels se règlent là. | Une introduction sépare les règles générales (barèmes) de vos montants personnels (feuille de route et onglet Crédit). Les paragraphes renvoient à l’étape et à la rubrique où noter le montant écrit. Des aides ont été ajoutées pour le taux d’usure, les plafonds BRS et le maximum Action Logement. |

Le recueil compte désormais 56 informations (54 auparavant), dans le même ordre côté interface et côté serveur.

## 4. Vérifications

- **Tests JavaScript** (205) :
  - au moins 3 paragraphes « En clair » d’au moins 750 caractères pour chaque étape, et au moins 2 paragraphes d’au moins 450 caractères pour chaque chapitre, sur 48 profils (4 pistes × 3 verdicts bancaires × avec ou sans courtier × avec ou sans Action Logement) ;
  - aucune valeur indéfinie ;
  - la banque de référence nommée ;
  - un lexique d’au moins 45 mots, trié, avec ses règles chiffrées ;
  - le rendu du guide, des explications et du lexique, et leur ouverture conservée ;
  - les règles d’or expliquées ;
  - la typographie.
- **Tests Rust** : format (espace de travail et `src-tauri`), clippy sans avertissement et `cargo test --workspace --locked`, tous verts. Ils couvrent la garantie écrite (accord, offre de la banque de référence, offre d’une autre banque, effacement), les plafonds du foyer et les coordonnées.
- **Navigateur réel** (Chromium, serveur local isolé, aucun trafic externe) :
  - les 39 étapes et les 9 chapitres affichés ont chacun leur explication ;
  - les 63 mots du lexique sont présents ;
  - le guide et le lexique restent ouverts après avoir coché une étape ;
  - à l’impression, toutes les étapes sont dépliées, le lexique est inclus et le guide est masqué ;
  - sur téléphone (375 px), aucun défilement horizontal ;
  - aucune erreur dans la console.
- **Accessibilité** : axe-core WCAG 2.2 AA, aucun défaut dans les neuf onglets, thèmes clair et sombre.

## 5. Limites

- La feuille de route guide et s’appuie sur les textes officiels, mais elle ne remplace pas un professionnel : le guide le rappelle. En cas de doute sur un contrat, c’est le notaire qui conseille, et c’est l’offre de prêt écrite qui fait foi.
- Le lexique simplifie volontairement. Le détail de chaque règle reste dans la rubrique « Pour comprendre » de l’étape concernée.
