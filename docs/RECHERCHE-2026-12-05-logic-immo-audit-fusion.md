# v0.8.6 — Logic-Immo Neuf : fusion réparée et audit de la collecte

Date : 5 décembre 2026. Version : 0.8.6. Fait suite à [v0.8.5](RECHERCHE-2026-12-04-tout-et-logic-immo-10-communes.md).

## 1. Pourquoi « Programme Sylva » et « Sylva — T2 38,85 m² » n'étaient pas fusionnées

Constat : deux cartes pour le même programme.

| Carte | Prix | Surface | Lieu |
|---|---|---|---|
| Logic-Immo Neuf, « Programme Sylva » | 157 000 € | 29 m² | « Saint Jacques De La… » |
| SeLoger Neuf, « Sylva — T2 38.85 m² · Bussy-Saint-Georges » | 188 700 € | 38,9 m² | Bussy-Saint-Georges |

Cinq causes, toutes corrigées :

1. **Le lieu venait du promoteur.**
   - L'extension lisait le code postal dans les données structurées de la page (35136 Saint-Jacques-de-la-Lande) ou dans le bloc « A propos de … » du promoteur (siège à Neuilly-sur-Seine pour Villas Sohana).
   - Le lieu réel n'est sûr que dans l'URL du programme : `/programme-immobilier-<commune>-<code postal>-<identifiant>`.
2. **Le nom n'était pas lu.** Le titre « Programme Sylva » ne donnait aucun nom de programme. La fusion ne pouvait donc pas reconnaître « Sylva ».
3. **Codes postaux différents.** Deux fiches de codes postaux différents ne sont jamais rapprochées.
4. **Le prix était celui du studio.**
   - 157 000 € / 29 m² est le prix « à partir de » du programme, qui est celui d'un studio, pas d'un T2.
   - Une fusion aurait aussi pu remplacer le prix du T2 par ce prix plus bas.
5. **La fusion ne comparait pas les surfaces.** Une capture sans lots pouvait faire « baisser » le prix d'un autre appartement.

## 2. Corrections

### Extension 0.8.6 (fiche programme Logic-Immo Neuf)

- **Lieu :**
  - lu dans l'URL, puis verrouillé ;
  - aucune adresse ni coordonnée de la page n'est reprise ;
  - les données structurées ne servent que si leur code postal est celui de l'URL et qu'elles ne décrivent pas une organisation.
- **Blocs du promoteur retirés** avant toute lecture (textes relevés sur tes captures) :
  - « ESPACE 2 PROMOTION / Découvrir ce promoteur » ;
  - « A propos de Espace 2 promotion … Voir la fiche du promoteur » ;
  - « Poser ma question au promoteur » ;
  - « Proposé par … ».
  - « À propos de ce programme » reste : c'est la description du programme.
- **Cartes d'autres programmes retirées.** Les cartes sponsorisées, « proches » ou du même promoteur affichées sur la fiche sont retirées, sans jamais toucher au contenu de la fiche elle-même.
- **Lots T2 seulement :**
  - lignes de lots, vignettes « T2 - 45 m² » et typologies « 2 pièces de 38 à 45 m² à partir de … » (marquées approximatives) ;
  - jamais « Du studio au 4 pièces · À partir de 157 000 € », ni « Du 2 pièces au 4 pièces », ni une surface de jardin.
  - **Liste de lots repliée dans un accordéon :** le contenu masqué est relu, et cette lecture n'est gardée que si elle donne des lots exacts.
  - **Aucun lot T2 lisible : aucune capture.**
- **Nom :**
  - « Programme Sylva » donne « Sylva » ;
  - « Programme immobilier neuf Villas Sohana à Noisy-le-Grand » donne « Villas Sohana » ;
  - « Programme neuf à Villiers-sur-Marne » ne donne aucun nom.
- **Titre :** « Sylva — T2 38.85 m² · Bussy-Saint-Georges », au prix du lot T2 le moins cher.

### Serveur

- **Le lieu d'une fiche Logic-Immo Neuf vient de son URL :**
  - à chaque capture ;
  - et dans « Nettoyer / Reclassifier » pour les fiches déjà enregistrées : code postal, commune et géolocalisation sont recalculés, et l'adresse du promoteur est effacée.
- **Capture Logic-Immo refusée (HTTP 422, message clair)** dans deux cas :
  - l'extension est plus ancienne que la 0.8.6, ou sa version est inconnue ;
  - la capture ne contient aucun lot T2.
- **Nom de programme** lu dans « Programme X » (titres Logic-Immo), y compris pour les fiches existantes.
- **Prix toujours cohérent :**
  - la carte affiche le lot T2 le moins cher dès qu'il y a des lots ;
  - une capture sans lots ne fait jamais « baisser » le prix d'un autre appartement (surface à 1 m² ou 3 % près) ;
  - l'ancien prix « à partir de » d'une fiche Logic-Immo sans lots n'entre ni dans les lots ni dans l'historique de prix.
- **Programme sans lieu :**
  - une capture neuve sans code postal n'est **jamais** enregistrée comme nouvelle fiche ;
  - elle complète la fiche du même programme si **une seule** porte ce nom (même type, autre portail, livraison à un an près) ;
  - sinon, elle est refusée en expliquant pourquoi.

## 3. Audit de la collecte sur les pages de résultats Logic-Immo Neuf

Chaque règle repose sur tes captures d'écran. Les mises en page testées sont des reconstitutions, pas le HTML réel du site (voir § 5).

| Élément de la page | Traitement |
|---|---|
| Bandeau « ⓘ **Sponsorisé** - Proche de BUSSY SAINT GEORGES » (ex. VILLA HARMONIA, Roissy-en-Brie) | Carte ignorée : bandeau dans la carte, en un ou plusieurs morceaux de texte, ou juste avant la carte dans la liste |
| « 7 programmes » / « Programme immobilier » | Nombre relevé : jamais plus de fiches collectées que ce nombre, toutes pages confondues |
| « Aucun résultat, découvrez les programmes proches de votre recherche » (ex. Les Jardins d'Olga) | Tout ce qui suit est ignoré : sur une ligne, coupé par un retour à la ligne, ou en titre puis sous-titre |
| « Aucun résultat » masqué (menu de saisie de ville, modèle de page vide) | Ignoré : seul un titre affiché compte |
| Carte « Du 3 pièces au 5 pièces » | Ignorée sans ouvrir la fiche (aucun T2) |
| Page suivante | Aucun paramètre deviné. Seul un vrai lien « page suivante » est suivi. Si des programmes annoncés n'ont pas été atteints, la fin de collecte le dit (« le portail annonçait 7 programmes, 2 non atteints ») |

**Contrôle serveur, en plus de l'extension.** Pendant une collecte Logic-Immo, chaque programme doit se trouver dans une commune du lien de recherche. Le programme sponsorisé de Roissy-en-Brie dans une recherche Bussy-Saint-Georges + Torcy est donc refusé par le serveur même si l'extension le laissait passer.

**Collecte réactivée dans l'interface :**

- **Boutons Logic-Immo Neuf** (carte, cartes de gare, fiche de gare) : ils suivent le mode choisi, ⚡ collecte assistée ou ↗ ouverture.
- **Lien collé dans « Collecter une recherche existante » :**
  - accepté s'il s'agit d'une page `neuf.logic-immo.com/recherche` avec 1 à 10 communes ;
  - ramené à `nbRooms=2` ;
  - le serveur vérifie que chaque commune est connue.

### Bug trouvé pendant l'audit (depuis la v0.8.3)

**Symptôme :** une collecte SeLoger Ancien ou Bien'ici écartait **toutes** ses cartes.

**Cause :** quand une page n'affiche pas de « N programmes », la limite au nombre annoncé lisait `null` comme 0, car `Number(null)` vaut 0 en JavaScript.

**Correction :** sans nombre annoncé, rien n'est limité. La règle est maintenant une fonction testée (`capCardsToAnnouncedCount`).

## 4. Vérifications

- **Tests JS : 112/112.**
  - Lots T2 (8 mises en page), lieu par URL, blocs du promoteur (textes de tes captures), nom « Programme X ».
  - Bandeau sponsorisé, titres « Aucun résultat », limite au nombre annoncé.
  - Navigateur (Chromium, pages servies localement) :
    - page de résultats « 7 programmes » avec 2 cartes sponsorisées et un « Aucun résultat » masqué ;
    - 3 variantes de la page « Aucun résultat » ;
    - fiche Sylva avec lots affichés, puis repliés ;
    - fiche sans lot T2.
  - Lien Logic-Immo collé (accepté, ramené à 2 pièces, refusé si invalide).
- **Tests Rust : tous verts** (serveur 48, calcul 10).
  - Fusion Sylva dans les deux ordres ;
  - lieu de l'URL contre le code postal du promoteur ;
  - refus de l'extension 0.8.5 et des captures sans lot T2 ;
  - programme sponsorisé hors des communes de la collecte ;
  - fusion par nom seul ;
  - prix jamais baissé par un autre appartement.
- **clippy `-D warnings` et `cargo fmt --check` : propres.**
- **Bout en bout, sur une même base :**
  1. Le serveur **v0.8.5** enregistre les fiches comme l'ancienne extension les envoyait. Il reproduit ton constat : 3 cartes, dont Sylva à 35136 et 157 000 €, et Villas Sohana à Neuilly-sur-Seine avec l'adresse du promoteur, géolocalisée « exacte ».
  2. Le serveur **v0.8.6** rouvre la base. « Nettoyer / Reclassifier » donne 2 cartes :
     - Sylva à Bussy-Saint-Georges (77600), 188 700 €, avec ses deux sources SeLoger Neuf et Logic-Immo Neuf ;
     - Villas Sohana à Noisy-le-Grand (93160), sans adresse.
  3. Nouvelles captures sur cette base :
     - extension 0.8.5 : refusée ;
     - capture sans lot T2 : refusée ;
     - capture avec lots et l'ancien code postal du promoteur : rattachée à Noisy-le-Grand, 2 lots ;
     - fiche SeLoger Neuf sans lieu au nom connu : rattachée (3 lots, 2 sources) ;
     - fiche SeLoger Neuf sans lieu au nom inconnu : refusée.
- **Interface :**
  - clair, sombre et 1024 px, sans débordement ni erreur console ;
  - collectes interceptées : aucun site externe contacté.

## 5. Limites

- **Pas de HTML réel.** Le site Logic-Immo Neuf bloque l'accès automatisé (protection anti-robots), qui n'a pas été contournée. Les règles reposent sur tes captures d'écran. Pour les confirmer, il faut le HTML enregistré (Ctrl+S, « Page web complète ») de trois pages :
  - une page de résultats avec une carte sponsorisée ;
  - une page « Aucun résultat » ;
  - une fiche programme avec sa liste de lots.
- **Anciennes fiches Logic-Immo :**
  - « Nettoyer / Reclassifier » corrige leur lieu et leur nom, et les fusionne.
  - Leur prix (« à partir de ») reste celui de l'ancienne capture tant que la fiche n'est pas recapturée avec l'extension 0.8.6. Il n'est jamais repris comme lot ni comme baisse de prix.
