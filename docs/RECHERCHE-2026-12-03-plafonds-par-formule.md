# Recherche : un plafond de prix par formule (v0.8.2)

*3 décembre 2026. Onglet « Rechercher », inspecteur de gare (onglet « Carte »), collecte assistée (serveur + extension).*

## Le défaut corrigé (v0.8.1 et avant)

| Choix dans la recherche | Plafond utilisé en v0.8.1 | Problème |
|---|---|---|
| « Neuf VEFA + PTZ » | enveloppe VEFA | la collecte gardait aussi les programmes TVA 5,5 % et BRS |
| « TVA 5,5 % / BRS » | `max(TVA 5,5 %, BRS)` | le BRS prenait le plafond TVA 5,5 %, plus haut que le sien |
| « TVA 5,5 % / BRS », foyer non éligible | plafond **VEFA** (repli silencieux) | recherche lancée pour des formules interdites au foyer |
| « Tous » | `max(ancien, VEFA)` | les liens SeLoger **Ancien** prenaient le plafond VEFA |

Sur le profil de démonstration (+5 % de négociation), « TVA 5,5 % / BRS » affichait 226 598 € (le plafond TVA 5,5 %). Le plafond BRS est de 211 768 €.

## La règle appliquée maintenant (`ui/search.js`)

- **Plafond d'une formule** : son enveloppe LBP (`max_purchase_price`, calculée par le moteur Rust) × (1 + marge de négociation), arrondie à l'euro. Avec 0 %, c'est exactement l'enveloppe.
- **Formule non éligible** (plafond de ressources dépassé, prêt au-delà du taux d'usure, capacité nulle) :
  - son plafond vaut 0 ;
  - la pastille est marquée « non éligible » ;
  - la recherche sur cette seule formule est bloquée et son motif est affiché ;
  - aucun lien n'est généré ;
  - on ne reprend jamais le plafond d'une autre formule.
- **RFR N-2 non renseigné** : la formule reste utilisable mais elle est signalée « À confirmer ». Le moteur la juge éligible et donne le motif.
- **Pastilles** : Tous · Ancien primo · **Tout le neuf** · Neuf VEFA + PTZ · Neuf TVA 5,5 % · BRS. Chaque formule neuve a sa pastille, et « Tout le neuf » les réunit.
- **Groupes (« Tout le neuf », « Tous »)** : seules les formules éligibles sont gardées, et les exclues sont listées avec leur motif. Un lien de portail n'accepte qu'un seul prix maximum : il prend le plus haut plafond éligible. Puis la collecte compare chaque bien au plafond de **sa** formule.
- **Prix maximum de chaque lien** :
  - SeLoger Ancien : toujours le plafond Ancien ;
  - SeLoger Neuf : le plus haut plafond neuf éligible de la recherche ;
  - Leboncoin et Bien'ici (portails mixtes) : le plus haut plafond éligible de la recherche.
- **Bandeau « Plafond de prix par formule »** : les quatre formules côte à côte. Pour chacune :
  - l'enveloppe et le plafond de recherche ;
  - le PTZ (et sa tranche) ou « sans PTZ » ;
  - les frais de notaire ;
  - la redevance BRS ;
  - le plafond réglementaire de prix HT/m² pour la TVA 5,5 % et le BRS.

  Un clic sur une formule lance la recherche avec cette seule formule.

### Pourquoi les plafonds diffèrent (profil de démonstration, +5 %)

| Formule | Enveloppe LBP | Plafond de recherche | Ce qui le fait varier |
|---|---|---|---|
| Ancien primo-accédant | 171 686 € | 180 270 € | frais de notaire ≈ 13 464 €, pas de PTZ |
| Neuf VEFA + PTZ (TVA 20 %) | 215 982 € | 226 781 € | PTZ 60 000 € (tranche 3), frais réduits ≈ 5 250 € |
| Neuf TVA 5,5 % | 215 808 € | 226 598 € | même PTZ ; à prix TTC égal, la part HT est plus élevée qu'à 20 %, donc les taxes de l'acte aussi (≈ 5 424 €) |
| BRS | 201 684 € | 211 768 € | redevance foncière ≈ 76 €/mois comptée dans l'effort mensuel, qui réduit le prêt possible |

Avec un RFR N-2 de 90 000 € (1 personne, plafond de ressources 38 844 €) :

- la TVA 5,5 % et le BRS deviennent « non éligible » ;
- leurs recherches sont bloquées ;
- « Tout le neuf » ne garde que la VEFA, à 204 158 € ;
- la collecte reçoit `{ neuf_vefa: 204158, neuf_tva55: 0, neuf_brs: 0 }`.

## Collecte assistée

- **`POST /api/crawl/start`** accepte :
  - `buy_type` : `neuf_vefa`, `neuf_tva55`, `neuf_brs`, `neuf` (tout le neuf), `ancien` ou `all`. `brs_tva` reste compris pour une ancienne extension ;
  - `price_caps` : `{ ancien_primo, neuf_vefa, neuf_tva55, neuf_brs }`. Chaque montant doit être fini, compris entre 0 et 20 M€, et il est arrondi à l'euro. Une clé inconnue est refusée (400).
- **Extension 0.8.2** :
  - `matchesBuyTypeFilter` ne garde que la formule demandée ;
  - `crawlPriceCapReason` écarte un bien dont le prix dépasse le plafond de sa formule, ou dont la formule a un plafond 0. Le motif apparaît dans la collecte, par exemple « Filtré (220 000 € au-delà du plafond BRS (211 768 €)) » ;
  - un bien au prix inconnu est gardé : l'application l'évaluera.
- **Lien collé par l'utilisateur** : seul le type de la formule choisie est appliqué, sans plafond de prix. Le lien garde son propre prix maximum.

## Gares

`StationOpportunity` gagne quatre champs :

- `buyable_m2_vefa` : VEFA seule, à TVA 20 % ;
- `buyable_m2_tva55` : seulement aux gares repérées ANRU / QPV et pour un foyer éligible ;
- `accessible_vefa` ;
- `accessible_tva55`.

Ces champs servent à :

- **« Top 6 adaptées au budget »** : choisir les gares d'après la formule sélectionnée. En TVA 5,5 % et en BRS, la liste est complétée d'abord par les gares repérées.
- **L'inspecteur de gare** :
  - il affiche « Achetable (Neuf VEFA + PTZ) » et « Achetable (Neuf TVA 5,5 %) » séparément. Avant, « Neuf + PTZ » montrait la meilleure formule, TVA 5,5 % comprise ;
  - ses points forts suivent la même séparation ;
  - ses boutons de portail prennent les plafonds de la formule choisie.

`buyable_m2_neuf` (meilleure formule neuve) et le score sont inchangés.

## Limites connues

- **SeLoger Neuf, Leboncoin et Bien'ici n'ont pas de filtre TVA 5,5 % ou BRS.** Le tri par formule se fait pendant la collecte, d'après les badges et le texte de chaque fiche. Un programme qui n'affiche pas sa TVA réduite est classé VEFA.
- **Le serveur peut reclasser un bien après la collecte**, par exemple quand une redevance BRS est trouvée dans la description. Le filtre de prix de l'extension a alors utilisé l'ancienne formule. L'onglet « Annonces » évalue toujours chaque bien avec l'enveloppe de sa formule finale.
- **En « Ouverture manuelle », aucun tri par formule ni par plafond n'est appliqué** : le portail montre tout ce qui est sous le prix maximum du lien.
- **Le plafond réglementaire de prix HT/m² (TVA 5,5 %, BRS) est affiché, pas filtré.** Il dépend de la surface utile et de la zone (A ou A bis) de chaque bien. Le moteur le signale fiche par fiche.
- **Une extension 0.8.1 ou antérieure ignore `price_caps` et les nouveaux types.** Elle collecte alors tout le neuf (ou tout) sans contrôle de prix. Il faut mettre l'extension à jour depuis l'onglet « Extension Web Chrome ».
- **Les surfaces achetables par gare restent des estimations** : prix DVF de l'ancien, neuf ≈ ancien × 1,30, TVA 5,5 % au même prix HT, BRS ≈ ancien × 0,72.

## Vérifications

- `node --test scripts/tests/search.test.mjs` (9 tests) : plafonds par formule, régression v0.8.1, blocage sans repli, usure, RFR à confirmer, groupes, entrées invalides, plafonds de collecte, et cohérence des pastilles HTML avec les types du serveur, les clés `CrawlPriceCaps` et le filtre de l'extension.
- `node --test extension/tests/crawl.test.mjs` : filtre par formule et plafond de prix de chaque bien.
- `cargo test` (serveur) :
  - `crawl_buy_type_keeps_each_new_build_formula_apart` ;
  - `crawl_price_caps_are_validated_and_rounded` ;
  - `station_surfaces_are_computed_formula_by_formula`, qui recalcule les surfaces à la main et teste un foyer au-dessus des plafonds de ressources.
- **Playwright** : profil éligible et profil RFR 90 000 €, six modes, inspecteur, thème sombre, largeurs 1024 et 1280 px (aucun débordement). Corps des requêtes de collecte interceptés et vérifiés.
