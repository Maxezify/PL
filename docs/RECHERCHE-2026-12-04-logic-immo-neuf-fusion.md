# v0.8.4 — Logic-Immo Neuf à la place de Leboncoin, fiches du même bien fusionnées

Date : 4 décembre 2026. Version : 0.8.4.

## 1. Ce qui change pour l'utilisatrice

| Avant (0.8.3) | Maintenant (0.8.4) |
|---|---|
| Onglet Rechercher : carte « Leboncoin » (rayon 1 km autour des gares), bouton Leboncoin sur chaque gare et dans la fiche de gare | Leboncoin retiré de l'onglet. À la place : **Logic-Immo Neuf**, commune par commune |
| Un même programme vu sur SeLoger Neuf puis sur un autre portail donnait deux fiches | Les fiches du même bien sont **réunies** : lots, prix, sources et notes regroupés sur une seule fiche |
| Badge « Baisse de prix » quand un autre portail affichait un lot moins cher | Une baisse se mesure **portail par portail** : seulement quand un même portail baisse son prix |

## 2. Logic-Immo Neuf dans l'onglet Rechercher

### Format des liens

Le lien suit exactement le format relevé sur le site :

```
https://neuf.logic-immo.com/recherche?localites=<identifiant>&tdb=appartement-maison&budget=0-<plafond>&order=selection
```

- `localites` : identifiant Logic-Immo de la commune (`<nombre>_<niveau>`, par exemple `35401_2` pour Villiers-sur-Marne, `348_99` pour Saint-Maur-des-Fossés).
- `budget=0-<plafond>` : le plafond de la formule choisie (le plus haut plafond neuf éligible pour « Tout le neuf » ou « Tous »), arrondi à l'euro. Aucune formule neuve éligible : la carte Logic-Immo Neuf n'est pas affichée et les boutons de gare sont désactivés, comme ceux des autres portails.
- Un identifiant absent ou mal formé ne produit **aucun lien**, plutôt qu'une recherche sur toute la France ou un paramètre injecté.

### Identifiants des 39 communes

Ils viennent de la liste que tu as relevée sur le site, rangée dans le référentiel des gares (`crates/geo/src/stations.rs`, `LOGIC_IMMO_LOCALITIES`) :

- **Val-de-Marne (25)** : Alfortville 436_2 · Boissy-Saint-Léger 3940_2 · Bry-sur-Marne 5068_2 · Champigny-sur-Marne 6493_2 · Charenton-le-Pont 6686_2 · Chevilly-Larue 7387_2 · Choisy-le-Roi 7497_2 · Créteil 8802_2 · Fontenay-sous-Bois 11413_2 · Gentilly 12229_2 · Ivry-sur-Seine 14052_2 · Joinville-le-Pont 14203_2 · L'Haÿ-les-Roses 17982_2 · Le Kremlin-Bicêtre 16866_2 · Le Perreux-sur-Marne 17058_2 · Maisons-Alfort 19093_2 · Nogent-sur-Marne 22616_2 · Saint-Mandé 28901_2 · Saint-Maur-des-Fossés 348_99 · Sucy-en-Brie 32342_2 · Thiais 32775_2 · Villejuif 35046_2 · Villiers-sur-Marne 35401_2 · Vincennes 35460_2 · Vitry-sur-Seine 35588_2.
- **Seine-Saint-Denis (7)** : Les Lilas 17679_2 · Montreuil 21595_2 · Neuilly-Plaisance 22392_2 · Noisy-le-Grand 22653_2 · Noisy-le-Sec 22655_2 · Romainville 26175_2 · Rosny-sous-Bois 26316_2.
- **Seine-et-Marne (7)** : Bussy-Saint-Georges 5251_2 · Champs-sur-Marne 6531_2 · Chessy 7350_2 · Lognes 18356_2 · Noisiel 22651_2 · Serris 31751_2 · Torcy 33052_2.

Chaque gare reçoit les communes de sa recherche SeLoger : les **63 gares** en ont au moins une, et **12** en couvrent plusieurs (par exemple Villiers – Champigny – Bry : Villiers-sur-Marne, Champigny-sur-Marne, Bry-sur-Marne). Un test vérifie que chaque commune de banlieue des recherches a son identifiant, et réciproquement.

### Où les liens apparaissent

- **Carte « Logic-Immo Neuf »** (formules neuves, « Tout le neuf » et « Tous ») : un bouton par commune des gares choisies, sans doublon, dans l'ordre des gares. Le lien complet s'affiche au survol.
- **Carte de chaque gare** : bouton Logic-Immo Neuf sur la première commune de la gare. Le nombre d'autres communes s'affiche (« Noisy-le-Grand +1 ») et l'infobulle les nomme.
- **Fiche de gare** (onglet Gares) : un bouton par commune de la gare.
- Mode « Ancien primo » : ni carte Logic-Immo Neuf ni bouton sur les cartes de gare (portail du neuf uniquement). La fiche de gare garde ses boutons neufs au plafond « Tout le neuf », comme SeLoger Neuf.

### Comme SeLoger Neuf : ce qui est déjà fait

- L'extension reconnaît les fiches programme `neuf.logic-immo.com/programme-immobilier-<commune>-<code postal>-<identifiant>`, avec un identifiant numérique ou un UUID (les deux formes relevées sur le site). Elle range la fiche sous le portail « Logic-Immo Neuf » et retire du lien ce qui suit `?` et `#`. Le serveur fait de même.
- Une fiche capturée sur Logic-Immo Neuf est classée dans le neuf, puis contrôlée comme une fiche SeLoger Neuf : formule (VEFA, TVA 5,5 %, BRS), plafond de **sa** formule, lots T2.
- Un programme déjà vu sur SeLoger Neuf est réuni avec sa fiche (§ 3).

### Pas encore fait (en attente de tes relevés)

La **collecte assistée** (l'extension qui parcourt les pages de résultats) n'est **pas** activée sur Logic-Immo Neuf. Les boutons ouvrent le site dans ton navigateur, même en mode collecte, et la carte le dit. Pour l'activer sans deviner, il me faut :

1. un lien Logic-Immo avec **deux communes** (comment le site réunit plusieurs localités) ;
2. les paramètres des filtres **« Appartement »** et **« 2 pièces »** ;
3. le **HTML enregistré** d'une page de résultats et d'une fiche programme (cartes, blocs sponsorisés ou « à proximité », nombre de programmes annoncé, lots T2, livraison, mentions BRS ou TVA 5,5 %, nom du programme).

Le site renvoie une page anti-robot (DataDome) à tout accès automatisé : l'application ne la contourne pas et n'interroge jamais Logic-Immo par elle-même. Les tests n'utilisent que des pages locales.

### Leboncoin

- Retiré de l'onglet Rechercher : carte, boutons de gare et de fiche de gare, constructeur de liens, mention dans « Collecter une recherche existante ».
- Conservé pour ne rien casser : les annonces Leboncoin déjà enregistrées gardent leur source, et l'extension lit toujours une annonce Leboncoin ouverte ou un lien collé.

## 3. Fusion des fiches du même bien

### Quand deux fiches sont réunies

À l'import d'une annonce, le serveur cherche une fiche existante dans cet ordre :

1. **même lien**, y compris les liens déjà réunis sur une fiche ;
2. **doublon strict** : même bien republié. Soit même numéro DPE ; soit même code postal, même type, même nombre de pièces, surface à 0,5 m² près, prix à 4 % près, sans étage ni adresse contradictoires. Nouveau en 0.8.4 : un écart d'année de construction de plus d'un an, une classe GES différente ou des charges de copropriété écartées de plus de 20 % l'excluent aussi ;
3. **même programme neuf** : même catégorie (neuf, pas ancien), même type de bien, même code postal, pas d'adresse contradictoire, années de livraison à un an au plus, puis :
   - noms de programme identiques une fois nettoyés (articles, « programme », « résidence », « neuf », « T2 », codes postaux et noms de communes ignorés ; « II » ou « tranche 2 » sont gardés, deux phases d'un programme restent distinctes) ;
   - ou un nom contenu dans l'autre, à condition que l'adresse concorde et qu'aucun mot de phase (« II », « tranche 2 ») ne les distingue ;
   - ou, sans nom des deux côtés, deux portails différents avec la même adresse et le même numéro de rue.

« Le Trianon » et « LE TRIANON » sont réunis. « Horizon » reste à part. « Côte Parc » classé BRS d'un côté et VEFA de l'autre reste en deux fiches tant que la formule diffère. Une fois la formule corrigée, « Nettoyer / Reclassifier » les réunit.

### Ce que la fiche réunie garde

- **Lots** : réunis par portail ; un lot publié sur les deux portails (même prix, même surface à 0,05 m² près) n'est compté qu'une fois ; 60 lots au plus, du moins cher au plus cher. Chaque ligne dit sur quel portail le lot a été vu.
- **Prix affiché** : le lot T2 le moins cher, tous portails confondus. Le titre « Programme — T2 S m² · Commune » est reconstruit.
- **Sources** : l'en-tête liste chaque annonce (« SeLoger Neuf ↗ · Logic-Immo Neuf ↗ ») avec la pastille « 2 portails réunis ».
- **Historique de prix** : les deux historiques réunis. Une **baisse de prix** n'est signalée que si un même portail baisse son prix, ou si un même lot (même référence, ou même surface et même étage) baisse sur un même portail.
- **Statut et notes** : la fiche la plus ancienne est gardée. Elle prend le statut le plus avancé (Visité > Favori > À appeler > Écarté > Nouveau). Elle reçoit les notes de l'autre fiche sous « — Fiche fusionnée (portail, lien) — », et un statut perdu ou remplacé y est consigné.
- Informations complétées : nom du programme, meilleure position géographique, date d'ajout la plus ancienne.

### Fiches déjà enregistrées

« Nettoyer / Reclassifier » réunit aussi les doublons déjà présents dans la base, en une seule opération (suppression et mise à jour dans la même transaction). Le message indique « N fiche(s) en double fusionnée(s) ». Un second passage n'en fusionne aucune.

## 4. Vérifications

- **Tests Rust** (`cargo test --workspace`) : tous verts, dont les nouveaux tests :
  - identifiants Logic-Immo (format, sans doublon, couverture des communes) ;
  - liens canoniques Logic-Immo Neuf ;
  - même programme sur deux portails ;
  - lots réunis par portail ;
  - baisse de prix par portail ;
  - fusion rétroactive dans la fiche la plus ancienne.
- **Tests JS** (`node --test scripts/tests/*.test.mjs extension/tests/*.test.mjs`) : **97/97**, dont :
  - le lien Logic-Immo comparé caractère par caractère à l'exemple relevé sur le site ;
  - les identifiants malformés refusés ;
  - les communes sans doublon ;
  - plus aucune trace des liens Leboncoin dans l'onglet ;
  - la reconnaissance des fiches programme numériques et UUID par l'extension, et le rejet des pages de recherche, des pages commune et du domaine `www.logic-immo.com` ;
  - le nom de programme et les lots T2 d'une fiche SeLoger Neuf (navigateur, page locale).
- `cargo clippy --workspace --all-targets -- -D warnings` et `cargo fmt --check` : propres.
- **Navigateur** (serveur local, ouvertures interceptées, aucun site externe contacté) :
  - Recherche en clair, sombre et 1024 px ;
  - aucun bouton de portail qui déborde, à 1440, 1280, 1024 et 820 px, pour 3 préréglages × 4 formules ;
  - aucune erreur console ;
  - liens ouverts conformes : Champs-sur-Marne 6531_2, Noisy-le-Grand 22653_2 et Villiers-sur-Marne 35401_2, au plafond BRS.
- **Fusion de bout en bout** (annonces fictives) :
  - LE TRIANON SeLoger Neuf + Logic-Immo Neuf : une seule fiche, 3 lots, 2 sources, 162 000 € affiché, pas de fausse baisse ;
  - Horizon reste à part ;
  - Côte Parc réuni par « Nettoyer / Reclassifier » ;
  - second passage : 0 fusion.
