# Maxence-Immo

Application de bureau Windows native (Rust + Tauri v2) et extension Web Chrome (Manifest V3 — compatible Chrome, Helium, Edge, Brave) conçues pour optimiser votre premier achat immobilier en **Est parisien** (**1 chambre**, **≤ 10 min à pied réels** du **RER A** ou du **Grand Paris Express**) avec accompagnement complet pour votre financement **La Banque Postale**.

## Fonctionnalités clés

- **Simulateur La Banque Postale (Primo-accédant, montants au centime en `Decimal`, invariants vérifiés par tests)** :
  - Calcul parallèle de **4 enveloppes d'achat** : *Ancien (DMTO primo 5,81 %)*, *Neuf VEFA + PTZ 2026 lissé*, *Neuf TVA 5,5 % (ANRU / GPE)*, *Bail Réel Solidaire (BRS)*.
  - Solveur de **lissage multi-prêts** (Prêt Habitat LBP + PTZ à différé 0–10 ans + Action Logement 30 k€ à 1 %).
  - Garantie **Crédit Logement Initio (< 37 ans)** vs Classic, comparaison **CNP vs délégation Loi Lemoine**, calcul du **TAEG légal** face aux **taux d'usure T4 2026**.
  - **Dossier Emprunteur LBP imprimable / PDF** + **Checklist interactive des 11 pièces justificatives**.
- **Faut-il changer de banque ?** (onglet « Comparer les banques ») :
  - Saisie de l'offre de La Banque Postale (préremplie) et des offres concurrentes écrites : taux, assurance (capital initial ou restant dû), garantie et restitution, frais de dossier, courtier, surcoût de compte et domiciliation, prêt complémentaire (prêts « jeunes » à 0 %), indemnités de remboursement anticipé.
  - Calcul au centime à besoin égal : mensualité, TAEG et usure, endettement de 35 %, coût total et coût en cas de revente à l'horizon choisi.
  - Verdict rester / négocier / changer, et taux exact à obtenir de La Banque Postale pour égaler la meilleure offre ; repères de marché sourcés.
- **Feuille de route personnelle** (onglet dédié) :
  - 7 phases et une trentaine d'étapes datées, de la préparation du dossier bancaire à la première année après l'achat, chiffrées avec votre profil (apport, enveloppes, gain d'un 0,1 point de taux, économie d'assurance) et vos gares prioritaires.
  - Piste recommandée (ancien, neuf + PTZ, BRS) + piste parallèle, dates clés (fin du PTZ, taux d'usure, M15 Sud), règles d'or et « coups audacieux » avec leurs risques.
  - Étapes cochables, notes, date cible modifiable ; avancement enregistré localement et inclus dans la sauvegarde `.json`.
- **Carte stratégique Est & Sud parisien (59 gares)** :
  - RER A Est + métros M1, M8, M9, M11 + **Métro 14 Sud** (Maison Blanche → Thiais – Orly) et **Villejuif – Louis Aragon** (M7) + Grand Paris Express (**M15 Sud automne 2027**, **M15 Est ~2031**), mettant en avant les **3 pôles d'interconnexion** (*Val de Fontenay*, *Saint-Maur – Créteil*, *Noisy-Champs*).
  - Prix médians, quartiles et volumes de ventes de T2 **calculés sur les ventes réelles DVF 2024-2025** à 1 km de chaque gare (`scripts/dvf/station_medians.py`, reproductible).
  - Fond de carte officiel **Plan IGN v2** (sans clé API) + **Satellite IGN** + **OpenStreetMap**, avec **isochrones piétons réels IGN BD TOPO®** mis en cache localement.
- **Extension Web Chrome (Interrupteur ON/OFF)** :
  - Lorsqu'elle est sur **ON**, capture automatiquement les annonces consultées sur les portails reconnus (SeLoger, Bien'ici, Leboncoin, PAP, Orpi, Laforêt, Century 21, Notaires, promoteurs neufs & BRS), affiche un bandeau de score discret sur la page et pousse l'annonce en direct dans la fenêtre Windows. Sur un autre site, la capture se fait à la demande depuis le popup (l'extension n'est plus injectée dans tous les sites visités).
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

# Tests de la collecte de l'extension Chrome (liens, pagination, filtre T2, fiches SeLoger Neuf)
node --test extension/tests/crawl.test.mjs

# Lancer le serveur local en mode standalone (http://127.0.0.1:8787)
cargo run -p maxence-immo-server
```

## Audit & fiabilité du moteur financier

Le rapport d'audit du 30/11/2026 et le suivi des corrections (v0.4.0) sont dans [`docs/AUDIT-2026-11-30.md`](docs/AUDIT-2026-11-30.md).
Les frais de garantie Crédit Logement sont des **estimations** paramétrables dans l'onglet *Sauvegarde & Barèmes* : remplacez-les par les montants de votre offre de prêt.

## Signature des mises à jour

Procédure pas à pas (génération de la paire de clés Ed25519, secret GitHub `UPDATE_SIGNING_KEY`, clé publique `keys/update-signing-public.pem`) : [`docs/SIGNATURE-MISES-A-JOUR.md`](docs/SIGNATURE-MISES-A-JOUR.md).
