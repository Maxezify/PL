# v0.8.5 — Sélection « Tout » et Logic-Immo Neuf à 10 communes par lien

Date : 4 décembre 2026. Version : 0.8.5. Fait suite à [v0.8.4](RECHERCHE-2026-12-04-logic-immo-neuf-fusion.md).

## 1. Sélection « Tout » des gares

Dans l'onglet Rechercher, à l'étape « Gares », un bouton **Tout (63 gares)** s'ajoute aux préréglages. Il prend toutes les gares du référentiel, quel que soit le budget, dans l'ordre du classement. Le nombre affiché suit le référentiel.

Avec « Tout » :

| Portail | Ce que donne « Tout » |
|---|---|
| SeLoger Ancien | un lien, 43 lieux (39 communes et 4 arrondissements de Paris) |
| SeLoger Neuf | un lien « Toutes les communes (43) » et les 6 premières communes à l'unité |
| Logic-Immo Neuf | **4 liens** de 10, 10, 10 et 9 communes (39 communes), et chaque commune à l'unité dans une liste repliée |
| Bien'ici | un bouton par gare (63 cartes de gare) |

Deux corrections d'affichage vont avec :

- **SeLoger Neuf :** le titre et le bouton « Toutes les communes » comptaient les gares distinctes. Ils comptent maintenant les **lieux distincts** du lien, comme SeLoger Ancien : 43 avec « Tout ».
- **Carte SeLoger Ancien :** les 12 premières gares sont nommées, puis une pastille « + N gares » nomme les autres au survol.

**SeLoger :** aucune source consultée ne donne le nombre maximal de lieux d'une recherche SeLoger ou SeLoger Neuf. Le lien « Tout » réunit les 43 lieux. À l'ouverture, vérifie sur SeLoger que les 43 lieux apparaissent bien. Si SeLoger en coupe, le maximum relevé permettra de découper le lien comme pour Logic-Immo.

## 2. Logic-Immo Neuf : 10 communes par lien, filtre 2 pièces

Format relevé sur le site (exemple fourni) :

```
https://neuf.logic-immo.com/recherche?localites=33052_2,22653_2,14203_2,17982_2,16866_2,17058_2,19093_2,22616_2,28901_2,32342_2&tdb=appartement-maison&budget=0-190000&nbRooms=2&order=selection
```

- `localites` : **jusqu'à 10** identifiants séparés par des virgules ;
- `nbRooms=2` : filtre **2 pièces**, ajouté à tous les liens Logic-Immo de l'application ;
- `budget=0-<plafond>` : plafond de la formule choisie, absent si aucune formule neuve n'est éligible ;
- ordre des paramètres identique à l'exemple. Le test compare le lien produit à l'exemple, caractère par caractère.

Règles du constructeur (`ui/search.js`) :

- 1 à 10 identifiants valides (`<nombre>_<niveau>`), doublons retirés ;
- au-delà de 10 : **aucun lien**, pour ne jamais perdre une commune sans le dire ;
- un identifiant malformé : aucun lien ;
- les communes sont découpées en lots de 10 dans l'ordre des gares, si bien que le lien 1 couvre les gares les mieux classées.

### Dans l'onglet

- **Carte Logic-Immo Neuf :**
  - 10 communes ou moins : un bouton « Toutes les communes (N) » ;
  - au-delà : « Lien 1 · 10 communes », « Lien 2 · 10 communes »…, avec sous les boutons la liste des communes de chaque lien.
  - Chaque commune reste disponible à l'unité. La liste est repliée au-delà de 10 communes.
- **Carte de gare** et **fiche de gare** : un seul lien avec toutes les communes de la gare (3 au plus, par exemple Villiers-sur-Marne, Champigny-sur-Marne, Bry-sur-Marne).
- **Pastille « Paris 12e, 13e, 19e, 20e non inclus »** quand des gares parisiennes sont choisies. Les arrondissements de Paris n'ont pas d'identifiant Logic-Immo dans l'application : seules les communes voisines de ces gares sont cherchées (Le Kremlin-Bicêtre pour Maison Blanche, Saint-Mandé pour Porte de Vincennes, Montreuil pour Porte de Montreuil, Les Lilas pour Porte des Lilas).

### Collecte assistée : refusée proprement

En v0.8.4, le serveur acceptait de lancer une collecte sur une recherche Logic-Immo Neuf collée dans « Collecter une recherche existante ». Or l'extension ne sait pas encore lire ces pages de résultats : blocs sponsorisés, nombre de programmes annoncé et pagination ne sont pas relevés. La collecte aurait pu ramener des données peu fiables.

Désormais :

- **l'interface** refuse le lien collé avec un message clair, et n'envoie aucune demande de collecte ;
- **le serveur** refuse aussi toute collecte sur `neuf.logic-immo.com` (HTTP 400, même message) ;
- l'ouverture dans le navigateur et la capture d'un programme fiche par fiche restent possibles.

Pour activer la collecte assistée, il faut encore le HTML enregistré d'une page de résultats et d'une fiche programme Logic-Immo Neuf.

## 3. Vérifications

- **Tests JS** : 98/98, dont :
  - le lien comparé à l'exemple de 10 localités ;
  - 11 localités refusées ;
  - les identifiants malformés, doublons et tableaux mélangés ;
  - le découpage de 39 communes en 10 + 10 + 10 + 9 ;
  - le préréglage « Tout » ;
  - le refus du lien Logic-Immo collé.
- **Tests Rust** : tous verts, dont la recherche Logic-Immo ouverte mais pas collectée. `cargo clippy -D warnings` et `cargo fmt --check` sont propres.
- **Serveur local :** une collecte Logic-Immo est refusée (HTTP 400, message attendu) ; un domaine imitant Logic-Immo est refusé à l'ouverture.
- **Navigateur** (ouvertures interceptées, aucun site externe contacté) :
  - « Tout » affiche 63 gares, 43 lieux SeLoger, 39 communes Logic-Immo sur 4 liens ;
  - modes Tous, Ancien, Tout le neuf et BRS ;
  - clair, sombre, 1280, 1024 et 820 px : aucun débordement, aucune erreur console ;
  - liens ouverts conformes : lien 2 (10 communes), Noisy-le-Grand seule, gare Noisy – Champs (2 communes), fiche de gare Villiers – Champigny – Bry (3 communes).
