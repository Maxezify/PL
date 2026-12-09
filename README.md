# Maxence-Immo

Application de bureau Windows native (Rust + Tauri v2) et extension Web Chrome (Manifest V3 — compatible Chrome, Helium, Edge, Brave) conçues pour optimiser votre premier achat immobilier en **Est parisien** (**1 chambre**, **≤ 10 min à pied réels** du **RER A** ou du **Grand Paris Express**) avec accompagnement complet pour votre financement **La Banque Postale**.

## Fonctionnalités clés

- **Simulateur La Banque Postale (Primo-accédant, montants au centime en `Decimal`, invariants vérifiés par tests)** :
  - Calcul parallèle de **4 enveloppes d'achat** : *Ancien (DMTO primo 5,81 %)*, *Neuf VEFA + PTZ 2026 lissé*, *Neuf TVA 5,5 % (ANRU / GPE)*, *Bail Réel Solidaire (BRS)*.
  - Solveur de **lissage multi-prêts** (Prêt Habitat LBP + PTZ à différé 0–10 ans + Action Logement 30 k€ à 1 %).
  - Garantie **Crédit Logement Initio (< 37 ans)** vs Classic, comparaison **CNP vs délégation Loi Lemoine**, calcul du **TAEG légal** face aux **taux d'usure T4 2026**.
  - **Dossier Emprunteur LBP imprimable / PDF** + **Checklist interactive des 11 pièces justificatives**.
- **Achat sur plan (VEFA) : ce que vous paierez jusqu'aux clés** (onglet « Crédit & Dossier LBP », bouton *Achat sur plan (VEFA)*) :
  - Simulation mois par mois, de la réservation à la remise des clés et au premier mois de remboursement : dépôt de garantie (plafond 5 % / 2 % / 0 % selon le délai avant l'acte), appels de fonds plafonnés par la loi (35 % aux fondations, 70 % hors d'eau, 95 % à l'achèvement, solde à la livraison) ou échéancier saisi depuis le contrat, frais de notaire et de garantie, intérêts intercalaires des prêts au fur et à mesure des déblocages (PTZ à 0 %), assurance emprunteur (sur le capital emprunté ou débloqué), loyer actuel jusqu'aux clés et mois de préavis.
  - Comparaison chiffrée des leviers : apport versé en premier, prêts aidés (PTZ, Action Logement) débloqués en premier, différé partiel ou total, coût d'un mois de retard de livraison, durée maximale de préfinancement de la banque.
  - Graphique empilé interactif + tableau mois par mois, alertes (dépôt au-delà du plafond, préfinancement trop long, mois le plus lourd supérieur à la future mensualité, préavis) et **9 chapitres d'explications** personnalisés avec vos chiffres et sourcés (service-public.fr, ANIL).
- **Faut-il changer de banque ?** (onglet « Comparer les banques ») :
  - Saisie de l'offre de La Banque Postale (préremplie) et des offres concurrentes écrites : taux, assurance (capital initial ou restant dû), garantie et restitution, frais de dossier, courtier, surcoût de compte et domiciliation, prêt complémentaire (prêts « jeunes » à 0 %), indemnités de remboursement anticipé.
  - Calcul au centime à besoin égal : mensualité, TAEG et usure, endettement de 35 %, coût total et coût en cas de revente à l'horizon choisi.
  - Verdict rester / négocier / changer, et taux exact à obtenir de La Banque Postale pour égaler la meilleure offre ; repères de marché sourcés.
- **Feuille de route personnelle** (onglet dédié) :
  - Jusqu'à 10 chapitres et 44 étapes datées, de la préparation du dossier bancaire à la première année après l'achat, chiffrées avec votre profil (apport, enveloppes, gain d'un 0,1 point de taux, économie d'assurance) et vos gares prioritaires.
  - Écrite pour quelqu'un qui découvre l'achat : chaque chapitre et chaque étape commencent par une explication « En clair », détaillée et bienveillante ; un guide « Comment lire cette feuille de route », un lexique de 63 mots (apport, TAEG, condition suspensive, quotité, intérêts intercalaires…) et des règles d'or qui expliquent leur « pourquoi ».
  - Courriers types signés automatiquement avec le nom, le téléphone et l'e-mail saisis une fois dans l'onglet Crédit (« 1. Informations de base »).
  - Piste recommandée (ancien, neuf + PTZ, BRS) + piste parallèle, dates clés (fin du PTZ, taux d'usure, M15 Sud), règles d'or et « coups audacieux » avec leurs risques.
  - Étapes cochables, notes, date cible modifiable ; avancement enregistré localement et inclus dans la sauvegarde `.json`.
  - « Informations reçues » dans chaque étape qui attend une réponse (accord de principe, offre de prêt, notaire, courtier, lot du promoteur…) : reprises en lecture seule dans l'onglet Crédit, elles remplacent et verrouillent les hypothèses concernées et déclenchent leurs échéances légales.
- **Carte stratégique Est & Sud parisien (63 gares)** :
  - RER A Est + métros M1, M8, M9, M11 + **Métro 14 Sud** (Maison Blanche → Thiais – Orly) et **Villejuif – Louis Aragon** (M7) + **RER C** (Ivry-sur-Seine, Vitry-sur-Seine, Choisy-le-Roi) et **RER D** (Créteil Pompadour) + Grand Paris Express (**M15 Sud automne 2027**, **M15 Est ~2031**), mettant en avant les **3 pôles d'interconnexion** (*Val de Fontenay*, *Saint-Maur – Créteil*, *Noisy-Champs*).
  - Prix médians, quartiles et volumes de ventes de T2 **calculés sur les ventes réelles DVF 2024-2025** à 1 km de chaque gare (`scripts/dvf/station_medians.py`, reproductible).
  - Fond de carte officiel **Plan IGN v2** (sans clé API) + **Satellite IGN** + **OpenStreetMap**, avec **isochrones piétons réels IGN BD TOPO®** mis en cache localement.
- **Extension Web Chrome (Interrupteur ON/OFF)** :
  - Lorsqu'elle est sur **ON**, capture automatiquement les annonces consultées sur les portails reconnus (SeLoger, SeLoger Neuf, Logic-Immo Neuf, Bien'ici, Leboncoin, PAP, Orpi, Laforêt, Century 21, Notaires, promoteurs neufs & BRS), affiche un bandeau de score discret sur la page et pousse l'annonce en direct dans la fenêtre Windows. Sur un autre site, la capture se fait à la demande depuis le popup (l'extension n'est plus injectée dans tous les sites visités).
  - Résolution d'adresse à 4 niveaux (**IGN BAN** + croisement **ADEME DPE `dpe03existant`** + **Géorisques PPRI Marne/Seine**).
- **Sauvegarde portable complète (.json)** :
  - Export en 1 clic (`maxence-immo-backup-AAAA-MM-JJ.json`) + restauration transactionnelle complète après toute réinstallation Windows.

## Installation simple sur Windows

1. **Application Windows (`Maxence-Immo`)** :
   - Ouvrez l'onglet **Actions** de ce dépôt GitHub → cliquez sur le dernier workflow **Build Maxence-Immo** → téléchargez l'artefact **`Maxence-Immo-Windows-x64`**.
   - Lancez **`Maxence-Immo-Setup-x64.exe`** (ou le `.msi`). Aucun autre logiciel (ni Rust, ni base de données) n'est requis.
2. **Extension Web Chrome (ON/OFF)** :
   - Décompressez `maxence-immo-chrome-extension.zip` dans un dossier fixe (ex. `Documents\Maxence-Immo-Extension`).
   - Dans votre navigateur (Chrome / Helium / Edge / Brave), ouvrez `chrome://extensions`, activez le **Mode développeur**, cliquez sur **Charger l'extension non empaquetée** et sélectionnez ce dossier.
   - Copiez le **jeton local** affiché dans l'onglet *Extension Web Chrome* de Maxence-Immo et collez-le dans le popup de l'extension.

## Développement / Tests locaux

```bash
# Lancer tous les tests unitaires Rust (finance, géo, stockage/backup)
cargo test --workspace

# Tests de la collecte de l'extension Chrome (liens, pagination, filtre T2, fiches SeLoger Neuf, blocs « à proximité »
# et annonces sponsorisées ; les tests navigateur demandent Playwright et sont ignorés sans lui)
node --test extension/tests/*.test.mjs

# Tests de l'interface (plafonds par formule, classement des annonces, feuille de route, banques, simulateur VEFA…)
# ui.browser.test.mjs ouvre l'interface servie par le vrai moteur (CSP, annonce piégée, clavier, 13e mois) :
# il demande Playwright et `cargo build -p maxence-immo-server`, et vérifie l'accessibilité WCAG 2.2 AA
# si axe-core est disponible (AXE_CORE_PATH=<chemin>/axe-core/axe.min.js) ; sinon ces tests sont ignorés
node --test scripts/tests/*.test.mjs

# Lancer le serveur local en mode standalone (http://127.0.0.1:8787)
cargo run -p maxence-immo-server
```

## Audit & fiabilité du moteur financier

Le rapport d'audit du 30/11/2026 et le suivi des corrections (v0.4.0) sont dans [`docs/AUDIT-2026-11-30.md`](docs/AUDIT-2026-11-30.md).
Le simulateur d'achat sur plan (VEFA) et les gares RER C / RER D (v0.8.0) sont audités dans [`docs/AUDIT-2026-12-03-vefa-gares.md`](docs/AUDIT-2026-12-03-vefa-gares.md) : règles appliquées et leurs sources, calculs refaits à la main, points restant à vérifier.
Le contre-audit du simulateur VEFA (v0.8.1) est dans [`docs/AUDIT-2026-12-03-vefa-contre-audit.md`](docs/AUDIT-2026-12-03-vefa-contre-audit.md) : défauts corrigés, règles confirmées, points auparavant bloqués et ce qui reste à vérifier.
La recherche par formule (v0.8.2) est décrite dans [`docs/RECHERCHE-2026-12-03-plafonds-par-formule.md`](docs/RECHERCHE-2026-12-03-plafonds-par-formule.md) : plafond de prix propre à l'ancien, à la VEFA + PTZ, à la TVA 5,5 % et au BRS, bouton « Tout le neuf », contrôle de chaque bien pendant la collecte.
L'audit de la recherche et de la collecte (v0.8.3) est dans [`docs/RECHERCHE-2026-12-04-audit-collecte-annonces.md`](docs/RECHERCHE-2026-12-04-audit-collecte-annonces.md) : causes des captures hors formule et leurs corrections, blocs « à proximité » et annonces sponsorisées ignorés, classement BRS / hors BRS des annonces sous le plafond de chaque formule, lots T2 d'un programme.
Logic-Immo Neuf et la fusion des fiches (v0.8.4) sont décrits dans [`docs/RECHERCHE-2026-12-04-logic-immo-neuf-fusion.md`](docs/RECHERCHE-2026-12-04-logic-immo-neuf-fusion.md) : Leboncoin retiré de l'onglet Rechercher, liens Logic-Immo Neuf commune par commune (identifiants des 39 communes), fiches du même programme vu sur deux portails réunies (lots, sources, historique de prix, notes), baisse de prix mesurée portail par portail, et ce qui manque pour activer la collecte assistée sur Logic-Immo.
La sélection « Tout » des gares et Logic-Immo Neuf à 10 communes par lien (v0.8.5) sont décrits dans [`docs/RECHERCHE-2026-12-04-tout-et-logic-immo-10-communes.md`](docs/RECHERCHE-2026-12-04-tout-et-logic-immo-10-communes.md) : 63 gares en un clic, liens Logic-Immo découpés par 10 avec le filtre 2 pièces, arrondissements de Paris signalés, collecte assistée Logic-Immo refusée tant que ses pages ne sont pas lues par l'extension.
La fusion Logic-Immo réparée et l'audit de sa collecte (v0.8.6) sont décrits dans [`docs/RECHERCHE-2026-12-05-logic-immo-audit-fusion.md`](docs/RECHERCHE-2026-12-05-logic-immo-audit-fusion.md) : lieu lu dans l'URL du programme (jamais l'adresse du promoteur), lots T2 seulement, nom « Programme X », fiches sans lieu rattachées seulement à un programme existant, cartes sponsorisées et « programmes proches » ignorées, nombre de programmes annoncé respecté, collecte assistée Logic-Immo réactivée.
Les skills d'agent retenus via [vercel-labs/skills](https://github.com/vercel-labs/skills) et la correction de la collecte interrompue (v0.8.7) sont décrits dans [`docs/RECHERCHE-2026-12-05-skills-agents-collecte-interrompue.md`](docs/RECHERCHE-2026-12-05-skills-agents-collecte-interrompue.md) : cinq skills contrôlés puis installés dans `.claude/skills/` (extensions Chrome, Playwright, débogage méthodique, vérification, Rust), collecte assistée close proprement (« Collecte interrompue ») quand Chrome arrête le service worker de l'extension en cours de route.
La feuille de route remise dans l'ordre réel d'un achat et le 13e mois expliqué (v0.8.8) sont décrits dans [`docs/RECHERCHE-2026-12-07-feuille-de-route-chronologie.md`](docs/RECHERCHE-2026-12-07-feuille-de-route-chronologie.md) : budget validé par la banque avant la recherche (sans engagement), demandes de prêt, Action Logement, assurance et changement de banque après l'avant-contrat, calendrier vérifié par des tests, aide au calcul du revenu mensuel avec 13e mois, versé en une ou deux fois.
La nouvelle passe find-skills et l'audit complet du projet (v0.8.8) sont décrits dans [`docs/RECHERCHE-2026-12-07-find-skills-audit-complet.md`](docs/RECHERCHE-2026-12-07-find-skills-audit-complet.md) : quatre skills ajoutés après contrôle, neuf défauts corrigés (plantage sur le tiret long, failles `serde_json`, extension limitée aux portails reconnus, politique de sécurité du contenu, sauvegardes de plus de 2 Mo, accessibilité WCAG 2.2 AA, CI et clés de signature), PTZ après 2027 et limite HCSF de 27 ans en achat sur plan.
La prime de vacances (v0.8.9) : l'aide au calcul du revenu mensuel ajoute d'office la prime de vacances de mai, 1 % du salaire de l'année 13e mois compris, calculée sur les montants nets et affichée dans le détail du calcul (case à décocher) ; les autres primes annuelles se saisissent à part, en net avant impôt.
L'audit des enveloppes d'achat et des montants des aides (v0.8.10) est dans [`docs/AUDIT-2026-12-08-enveloppes-apport.md`](docs/AUDIT-2026-12-08-enveloppes-apport.md) : chaque règle (usure, PTZ, PSLA / BRS / TVA 5,5 %, Action Logement, frais) relue sur sa source, prix maximaux recalculés par un programme indépendant (écart maximal 0,92 €), plafonds Action Logement 2026, tranche PTZ des foyers de 6 personnes et plus, alerte quand l'apport ne couvre pas les frais d'achat, jeune ménage et parent isolé.
Les demandes écrites et le mode courtier (v0.9.0) sont décrits dans [`docs/RECHERCHE-2026-12-08-demandes-ecrites-courtier.md`](docs/RECHERCHE-2026-12-08-demandes-ecrites-courtier.md). Chaque étape de la feuille de route qui demande un écrit propose un courrier type préparé avec vos chiffres, que vous pouvez modifier, copier ou remettre à l'exemple. Le mode courtier est facultatif : ses honoraires (montant du mandat, ou estimation de 1 % entre 1 500 et 5 000 €) sont inclus dans les enveloppes, le TAEG, le contrôle d'usure et la simulation VEFA. Il ajoute un chapitre « Courtier » à la feuille de route et un guide sourcé dans les onglets Banques et Crédit : déroulement, choix du courtier, services, coût et seuil de rentabilité.
L'audit du mode courtier (v0.9.1) est dans [`docs/AUDIT-2026-12-08-courtier.md`](docs/AUDIT-2026-12-08-courtier.md) : règles relues sur Légifrance (L519-6 maintenu par la réforme du 20/11/2026, exception du conseil indépendant L519-6-1, accord écrit sur les frais avant tout travail R519-26), honoraires et TAEG recalculés par un programme indépendant sur 32 enveloppes (écart maximal 0,01 € sur les honoraires), alerte d'usure d'un petit prêt qui nomme les frais fixes et le courtier, règle d'estimation reprise des barèmes partout, mandat à 0 € correctement expliqué.
L'audit des demandes écrites (v0.9.2) est dans [`docs/AUDIT-2026-12-08-demandes-ecrites.md`](docs/AUDIT-2026-12-08-demandes-ecrites.md) : règles relues sur Légifrance (délégation d'assurance L313-30 à L313-32, réservation R261-14 à R261-31, copropriété L721-2), délai de 10 jours ouvrés cité seulement une fois l'offre émise, Action Logement sans « attestation employeur » inventée, grammaire et ponctuation contrôlées dans chaque courrier, et deux défauts de saisie corrigés : un caractère invisible collé ne bloque plus l'enregistrement, une ligne vide initiale n'est plus perdue.
L'audit de la feuille de route (v0.9.3) est dans [`docs/AUDIT-2026-12-08-feuille-de-route.md`](docs/AUDIT-2026-12-08-feuille-de-route.md) : en mode courtier, l'accord de principe de votre banque vient d'abord, puis le mandat (qui tombait le même jour) et l'étude du courtier ; durée du mandat calculée pour couvrir le calendrier jusqu'à l'offre de prêt (un mandat de 3 mois expirait avant l'avant-contrat) ; une seule attestation par offre ; aucune banque sollicitée deux fois ; 240 profils contrôlés automatiquement ; rétractation et dépôt de réservation, consignation à la livraison et lien du taux d'usure corrigés.
Le recueil des informations (v0.10.1) est décrit dans [`docs/RECUEIL-2026-12-08-informations-feuille-de-route.md`](docs/RECUEIL-2026-12-08-informations-feuille-de-route.md) : vos informations de base se saisissent dans l'onglet Crédit ; les réponses reçues (accord de principe, Action Logement, courtier, notaire, promoteur, offre de prêt) se notent dans la feuille de route, juste après le courrier type de l'étape, puis apparaissent en lecture seule dans l'onglet Crédit. Celles qui remplacent une hypothèse (taux, assurance, frais de dossier, garantie, honoraires, prix et dates du lot) verrouillent le champ concerné et recalculent les budgets ; chaque valeur déclenche ses échéances légales (offre de prêt, condition suspensive, dépôt de réservation, livraison, déclaration H2). Son audit (taux négocié, délégation acceptée, montant Action Logement accordé, rétractation reportée au jour ouvrable, seuil d'usure, séparateur de milliers, dates incomplètes) est dans [`docs/AUDIT-2026-12-08-recueil.md`](docs/AUDIT-2026-12-08-recueil.md).
Les coordonnées, la feuille de route pédagogique et les barèmes personnels (v0.11.0) sont décrits dans [`docs/PEDAGOGIE-2026-12-09-coordonnees-baremes-feuille-de-route.md`](docs/PEDAGOGIE-2026-12-09-coordonnees-baremes-feuille-de-route.md) : téléphone et e-mail saisis une fois et repris dans les 25 courriers ; explication « En clair » pour chaque chapitre et chaque étape, guide de lecture et lexique ; frais de garantie écrits notés dans la feuille de route (ils remplacent l'estimation des barèmes) et plafonds de ressources propres à votre foyer dans l'onglet Crédit.
L'audit des ajouts de la v0.11 (v0.11.1, puis deuxième passe v0.11.2) est dans [`docs/AUDIT-2026-12-09-v0.11.md`](docs/AUDIT-2026-12-09-v0.11.md) : textes longs de la feuille de route en lignes complètes sur toute la largeur (sans colonnes) ; plafonds Action Logement erronés des barèmes déjà enregistrés corrigés à l'ouverture et à l'import d'une sauvegarde ; règle DPE exacte (nouveau bail, projet de loi en cours, calcul revu en 2026 et 2027) et Éco-PTZ précisé ; en-tête du profil lisible et grilles du formulaire égales ; un courrier modifié à la main suit vos changements de téléphone ou d'e-mail ; numéro étranger écrit « 00… » accepté ; dépôt de garantie, acte authentique et consigne au courtier précisés ; tableau des plafonds annoncé sans bruit aux lecteurs d'écran ; cartes d'aide hors plafond lisibles (contraste) et tableaux défilants atteignables au clavier sur téléphone.
Les frais de garantie Crédit Logement sont des **estimations** tirées des barèmes de l'onglet *Sauvegarde & Barèmes* : dès que votre banque vous écrit le montant (accord de principe, puis offre de prêt), notez-le dans la feuille de route ; il remplace l'estimation dans tous vos calculs.

## Signature des mises à jour

Procédure pas à pas (génération de la paire de clés Ed25519, secret GitHub `UPDATE_SIGNING_KEY`, clé publique `keys/update-signing-public.pem`) : [`docs/SIGNATURE-MISES-A-JOUR.md`](docs/SIGNATURE-MISES-A-JOUR.md).
