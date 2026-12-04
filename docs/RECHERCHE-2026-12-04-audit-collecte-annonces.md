# Audit de la recherche et de la collecte d'annonces (v0.8.3)

*4 décembre 2026. Onglet « Rechercher », collecte assistée (extension Chrome + serveur), onglet « Annonces & Score ».*

## Synthèse

- Une collecte « BRS uniquement » pouvait capturer des programmes neufs non BRS. **Cinq causes** ont été trouvées, et chacune est corrigée (section 1). Le serveur refait maintenant le contrôle lui-même : même une extension défaillante ne peut plus enregistrer un bien hors formule ou au-delà du plafond de la collecte.
- La collecte ignore le bloc « N programmes à proximité » et les annonces **sponsorisées**. Elle s'arrête au nombre de programmes annoncé par le portail (« 4 programmes · 10 lots »).
- L'onglet Annonces classe chaque bien **BRS / hors BRS**, puis par formule. Chaque bien y est comparé au **plafond de sa formule** (section 2).
- Pour un programme neuf, **chaque lot T2** est capturé et affiché : prix, surface, prix au m², position face au plafond, et plan de financement LBP propre au lot (section 3).
- L'audit a relevé **8 autres défauts**, tous corrigés (section 4). Les vérifications faites sont listées en section 5, et les limites connues en section 6.

## 1. Collecte « BRS uniquement » : pourquoi des programmes non BRS étaient capturés

| # | Cause | Effet observé | Correction v0.8.3 |
|---|---|---|---|
| 1 | La **capture passive** s'exécutait dans les onglets de la fenêtre de collecte. C'est la capture automatique de toute fiche visitée. | Chaque fiche ouverte par la collecte était aussi capturée **sans filtre** de formule ni de prix, en parallèle de la capture filtrée. | L'extension n'exécute plus la capture passive dans la fenêtre de collecte. Elle attend d'avoir vérifié l'onglet avant toute capture. Le service de l'extension refuse aussi toute capture passive venant de cette fenêtre. |
| 2 | Le bloc **« 20 programmes à proximité »** (« Ces programmes se trouvent à proximité de votre recherche ») était lu comme des résultats. | Des programmes hors de la recherche, d'autres communes et d'autres formules, étaient collectés. | Tout ce qui suit ce titre est écarté. C'est aussi vrai pour « Annonces similaires », « à proximité de votre recherche », « en dehors de votre zone » et « Vous aimerez aussi ». Une carte qui parle de « logements à proximité de la gare » ne déclenche pas la coupure : le titre doit être seul et hors d'une carte d'annonce. |
| 3 | Les cartes **« Sponsorisé »** (ex. « VARIATIONS, 140 000 €, Proposé par IMMOBILIERE 3F ») étaient collectées. | Des programmes publicitaires sans rapport avec la recherche étaient capturés. | Les cartes marquées « Sponsorisé », « Annonce sponsorisée » ou « Publicité » sont écartées. Les marqueurs techniques des pages (`data-testid`, classes « sponsor ») sont aussi reconnus. |
| 4 | Une **extension restée en ancienne version** ne connaissait pas les nouveaux types de collecte. | Le filtre de formule pouvait ne pas s'appliquer. | Le serveur refuse de lancer une collecte avec une extension antérieure à 0.8.3 (erreur 426). Le message explique comment la recharger. |
| 5 | **Aucun contrôle côté serveur** : le serveur faisait confiance au classement de l'extension. | Un bien mal classé ou trop cher par une extension défaillante était enregistré. | Chaque fiche porte l'identifiant de sa collecte. Le serveur la reclasse avec ses propres règles (redevance BRS, mentions TVA 5,5 %…), puis la refuse si sa formule n'est pas celle de la collecte (422) ou si son prix dépasse le plafond de sa formule (422). Une fiche d'une collecte inconnue est refusée (409). Le message de refus est affiché dans le suivi de la collecte. |

**Nombre de programmes annoncé.** La page de résultats SeLoger Neuf annonce « N programmes · M lots ». La collecte ne retient pas plus de N programmes distincts sur l'ensemble des pages. Ce compte vient du texte de la page ou, à défaut, des données de la page. Quand une page ne contient plus que des cartes hors recherche, la collecte s'arrête et l'indique : « Fin des résultats de votre recherche ».

**Ce qui n'a pas changé.** La signature de page qui sert à détecter la pagination reste calculée avant tout filtrage. Ce choix évite de prendre deux pages différentes pour la même page.

## 2. Classement des annonces capturées par formule (onglet « Annonces & Score »)

- Des **pastilles de formule** filtrent la liste : Toutes formules · **BRS** · **Hors BRS** · Neuf VEFA · Neuf TVA 5,5 % · Ancien. La case **« Sous mon plafond uniquement »** ne garde que les biens dont au moins une offre passe sous le plafond de leur formule.
- Une **synthèse par formule** affiche quatre cartes : BRS, VEFA + PTZ, TVA 5,5 % et Ancien. Un clic sur une carte filtre la liste. Chaque carte donne :
  - le plafond de la formule ;
  - le nombre de biens sous le plafond sur le total ;
  - le nombre de biens sous l'enveloppe ;
  - le nombre de biens finançables d'après le plan LBP complet ;
  - le nombre de lots T2 sous le plafond ;
  - l'offre la moins chère.

  Une ligne de synthèse donne ensuite BRS et Hors BRS.
- **Règle** : un bien est toujours comparé au plafond de **sa** formule. Ce plafond est l'enveloppe LBP + la marge de négociation choisie dans l'onglet Rechercher. Un BRS est comparé au plafond BRS, jamais au plafond VEFA. Une formule non éligible avec le profil n'a aucun bien « sous le plafond ».
- **Niveaux affichés sur chaque annonce** : « Sous l'enveloppe », « Après négo. » (au-delà de l'enveloppe mais sous le plafond), « Au-delà », « Formule non éligible ».
- Les biens marqués **« Écartées »** ne comptent pas dans la synthèse.

Exemple sur des annonces de démonstration fictives (profil par défaut, +5 %) :

| Formule | Plafond | Sous le plafond |
|---|---|---|
| BRS | 211 768 € | 2 / 3 |
| VEFA + PTZ | 226 781 € | 1 / 1 |
| TVA 5,5 % | 226 598 € | 1 / 1 |
| Ancien | 180 270 € | 0 / 1 |

## 3. Plusieurs lots T2 d'un même programme

- Sur SeLoger Neuf, l'extension lit les **lots T2 du programme** dans les données de la fiche : référence, étage, prix, surface. Elle les envoie avec l'annonce.
- Le serveur **nettoie** les lots :
  - il retire les prix hors 30 000 € – 5 000 000 € et les surfaces hors 9 – 250 m² ;
  - il retire les doublons ;
  - il les trie par prix ;
  - il en garde 60 au maximum.

  Un lot sans prix exploitable est ignoré, sans bloquer l'annonce.
- **Chaque lot reçoit son plan LBP**, calculé avec la formule et le profil de l'annonce, à son propre prix : mensualité crédit + assurance, taux d'endettement, verdict « Finançable » / « Non finançable ». Les charges de copropriété, la taxe foncière et la redevance BRS de l'annonce sont **rapportées à la surface** de chaque lot.
- Le **tableau des lots** de la fiche affiche :
  - le lot, sa surface et son étage ;
  - le prix et le prix au m² ;
  - la position face au plafond de la formule ;
  - le plan LBP.

  Le lot affiché comme prix de l'annonce, le moins cher, est repéré « annonce ».
- **Un programme compte « sous le plafond » dès qu'un de ses lots l'est.** La synthèse compte aussi le nombre de lots sous le plafond.

## 4. Autres constats de l'audit

| # | Constat | Gravité | Correction |
|---|---|---|---|
| A1 | La CI ne lançait que 5 des 10 fichiers de tests JavaScript : plafonds par formule, simulateur VEFA, classement des annonces et lecture des pages n'étaient **pas testés** à chaque publication. | Élevée | La CI lance tous les fichiers `extension/tests/*.test.mjs` et `scripts/tests/*.test.mjs`. |
| A2 | Les tests de l'interface utilisent une copie figée des enveloppes du moteur. Rien ne garantissait qu'elle restait juste. | Moyenne | Un test Rust compare cette copie aux enveloppes réellement calculées pour le profil par défaut, au centime près. |
| A3 | Un **type de collecte inconnu** (ex. faute de frappe) était silencieusement élargi à « toutes les formules ». | Moyenne | Le serveur refuse ce type (400) et liste les valeurs acceptées. |
| A4 | Une URL de collecte avec **identifiants** (`https://user:mdp@www.selogerneuf.com/…`) était acceptée. Une page GitHub ou d'information officielle pouvait servir de point de départ à une collecte. | Moyenne | Les URL avec identifiants ou port explicite sont refusées partout. La collecte n'accepte que les 44 domaines de portails immobiliers, qui sont exactement ceux où l'extension lit les pages (vérifié). |
| A5 | Le bandeau de l'onglet Rechercher affichait « Extension Web Chrome **v0.3.2** » et ne décrivait aucun filtre. | Faible | Le texte est réécrit sans numéro de version figé. Il décrit les filtres : résultats de la recherche seulement, hors « à proximité » et sponsorisés, plafond par formule, contrôle par l'application. |
| A6 | Dans l'onglet Rechercher, le badge « Zone TVA 5,5 % / BRS » était masqué pour les gares de Paris, alors que les données repèrent un secteur à **Maison Blanche (13e)**. Les onglets Carte et Gares l'affichaient. | Faible | Le badge suit maintenant la donnée de la gare partout. |
| A7 | Les gares ajoutées en v0.8.0 (**M14** Sud, **RER C / RER D**) et la ligne **M15 Est** n'avaient pas de préréglage. On ne pouvait les choisir que via « Personnalisée ». | Faible | Nouveaux préréglages « Métro 14 (Sud, Orly) » (6 gares), « RER C / RER D » (4 gares) et « GPE M15 Est » (4 gares). Un test vérifie que chaque préréglage a sa sélection. |
| A8 | Un commentaire annonçait un arrêt à 50 pages. En réalité, sans limite choisie, l'extension s'arrête à 200 pages ; une limite explicite est bornée à 50. | Documentation | Commentaire corrigé. Le comportement est inchangé. |

**Contrôlé sans défaut :**

- Liens de portail : le prix maximum de chaque lien suit la règle de la v0.8.2. Une recherche où aucune formule n'est finançable n'ouvre rien.
- Bornes des plafonds de collecte : 0 – 20 000 000 €. Les clés inconnues sont refusées.
- Refus des URL `http://`, `javascript:`, d'hôtes piégés (`www.selogerneuf.com.evil.example`) et de domaines hors liste.

## 5. Vérifications effectuées

- **Tests automatiques** :
  - 117 tests Rust, dont 7 nouveaux sur les contrôles de collecte, les lots et leur financement, la version d'extension, les URL et la copie des enveloppes ;
  - 91 tests JavaScript, dont 15 nouveaux. Parmi eux, 3 tests navigateur portent sur des pages de résultats reconstituées localement, sans jamais contacter le vrai portail.

  `cargo clippy` ne signale aucun avertissement et `rustfmt` est conforme.
- **Fuzz** des plafonds et du classement : 20 000 tirages aléatoires. Ils couvrent des enveloppes manquantes, nulles ou négatives, des modes et marges invalides, des annonces aux prix vides et des lots aberrants. **Aucune violation** des invariants :
  - un plafond est toujours supérieur ou égal à l'enveloppe ;
  - une formule non éligible a un plafond de 0 ;
  - les niveaux de chaque annonce sont cohérents avec son prix ;
  - les ensembles BRS et hors BRS sont disjoints et couvrent tout ;
  - les compteurs de la synthèse sont cohérents.
- **API**, entrées invalides envoyées au serveur local :
  - type de collecte inconnu : 400 ;
  - plafond négatif ou démesuré : 400 ;
  - clé de plafond inconnue : 422 ;
  - URL `javascript:`, hors portail, en `http://`, hôte piégé ou avec identifiants : 400 ;
  - JSON invalide : 400 ;
  - fiche d'une collecte inconnue : 409 ;
  - 63 lots dont 2 aberrants : 60 lots gardés, aberrants retirés, plan LBP sur chaque lot.
- **Interface**, dans Chromium à 1 280 et 1 024 px, en thèmes clair et sombre :
  - la synthèse, les filtres et le tableau des lots s'affichent sans débordement ;
  - la console ne montre aucune erreur JavaScript ;
  - les préréglages M14, RER C / RER D et M15 Est sélectionnent les bonnes gares.

## 6. Limites connues

- **« Ouverture manuelle simple »** : les fiches que vous ouvrez vous-même sont capturées sans filtre de formule ni de prix. C'est voulu, car vous naviguez librement. Les pastilles de l'onglet Annonces permettent ensuite de trier.
- **« Collecter les T2 de ce lien »** (lien collé) : le filtre de formule s'applique, mais le prix maximum est celui du lien collé. Il n'y a pas de plafond par formule.
- **Classement BRS** : un programme est classé BRS si sa fiche le dit (« bail réel solidaire », « BRS », « redevance », organisme foncier solidaire). Une fiche muette sur ce point ne peut pas être reconnue comme BRS. Le bloc « à proximité » est retiré avant le classement, pour qu'il ne crée pas de faux BRS.
- **Lots** : ils ne sont lus que sur SeLoger Neuf, le seul portail qui les publie dans ses données. Ailleurs, une annonce porte un seul prix. Le report des charges au prorata de la surface est une approximation : seul le promoteur ou le syndic donne les montants exacts.
- **Tests navigateur** : ils sont ignorés sur la CI, faute de Chromium sur la machine de build. Les fonctions qu'ils couvrent sont aussi testées sans navigateur.
- Les biens **déjà capturés à tort** avant cette version restent dans la liste. Le filtre « Hors BRS » les isole, et ils peuvent être marqués « Écartées ».

## Action requise après la mise à jour

Rechargez l'extension : `chrome://extensions` → Maxence-Immo → bouton ↻. Sans cela, le serveur refuse de lancer une collecte et affiche ce même conseil.

- Si l'extension est chargée depuis le **dossier géré** par l'application (onglet « Extension Web Chrome »), l'application y copie la 0.8.3 à son démarrage : le bouton ↻ suffit.
- Si elle a été chargée depuis un `.zip` décompressé ailleurs, décompressez d'abord la nouvelle archive au même endroit, puis cliquez sur ↻.
