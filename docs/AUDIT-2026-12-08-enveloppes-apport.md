# Audit Maxence-Immo v0.8.10 — 08/12/2026 : enveloppes d'achat et montants des aides

Demande : « Es-tu 100 % sûr concernant les enveloppes d'achat, et éligibilité des montants apportés ? Fais une investigation complète là-dessus. Je veux que ce soit les bons montants proposés. Soit rigoureux. »

**Périmètre.** Les quatre enveloppes de la vue d'ensemble : ancien (primo-accédant), neuf VEFA + PTZ, neuf TVA 5,5 %, BRS. Pour chacune :

- le prix maximal ;
- l'éligibilité ;
- le PTZ (montant, tranche, différé) ;
- le prêt Action Logement ;
- l'apport mobilisé ;
- les frais (notaire, garantie, dossier) ;
- la mensualité et le plafond mensuel.

Le même moteur (`build_montage`) sert au plan de financement d'une annonce, contrôlé aussi.

**Règle suivie.** Un chiffre n'est gardé que si une source officielle le donne. Quand la source officielle n'a pas pu être lue, cela est écrit et le chiffre retenu est celui qui ne surestime pas votre budget.

## Réponse courte

- **Votre profil par défaut** (1 personne, RFR 34 000 €, 3 200 €/mois, 39 000 € d'apport) : les quatre montants étaient **justes et ne changent pas**. Un programme écrit séparément, à partir des seules règles officielles, retrouve chaque prix maximal à moins de 0,60 € près.
- **Cinq défauts** ont été trouvés dans des situations qui ne sont pas la vôtre, et tous sont corrigés :
  - plafonds Action Logement 2025 au lieu de 2026 ;
  - PTZ surestimé pour 6 personnes et plus ;
  - apport inférieur aux frais d'achat non signalé ;
  - « jeune ménage » et « parent isolé » non gérés ;
  - badge d'inéligibilité trompeur.

## Méthode

| Contrôle | Portée | Résultat |
|---|---|---|
| Lecture du code | Calcul des enveloppes et du plan d'une annonce. Fonctions relues : `compute_envelope_inner`, `build_montage`, allocation (apport, puis PTZ ≤ moitié de l'emprunt, puis Action Logement, puis prêt principal), mensualité lissée, `monthly_caps` (HCSF, reste à vivre, charges de propriétaire), `compute_ptz_2026`, `compute_action_logement_max`, plafonds de ressources par formule, frais de notaire, garantie, frais de dossier | 5 défauts (ci-dessous) |
| Relecture des sources | Pages officielles téléchargées et lues en entier : Banque de France, ANIL (PTZ, PSLA/BRS/TVA 5,5 %, Action Logement, analyse juridique PTZ), service-public.fr (PTZ, plafonds du logement intermédiaire 2026, tarifs 2026-2028) | voir « Règles confirmées » |
| Recalcul indépendant | Programme Python écrit à part, sans reprendre le code Rust. Il refait tout : PTZ, Action Logement, notaire, garantie, dossier, mensualité lissée, recherche du prix maximal. 12 profils × 4 enveloppes = 48 enveloppes, 7 valeurs comparées par enveloppe | **écart maximal 0,92 € sur un prix maximal** (arrondis au centime de la recherche) ; éligibilités et tranches PTZ identiques partout |
| Avant / après | Ancienne version (v0.8.9) et version corrigée lancées côte à côte, avec les mêmes 15 profils | seuls les cas visés par les corrections bougent (tableau plus bas) |
| Tests Rust | 148 tests, dont 5 nouveaux. Chaque nouveau test a d'abord été vu en échec | tous verts |
| Tests JavaScript et navigateur | 142 tests, dont 1 nouveau : composition du foyer, badge et raison d'inéligibilité, refus d'un parent isolé seul | tous verts |
| Analyse statique | `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | 0 avertissement |

## Votre profil par défaut, recalculé indépendamment

| Enveloppe | Prix maximal (application) | Recalcul indépendant | PTZ | Action Logement | Mensualité = plafond |
|---|---|---|---|---|---|
| Ancien primo | 171 685,75 € | 171 686,30 € | — (non ouvert à l'ancien en zone A) | — (pas pour l'ancien) | 773 € |
| Neuf VEFA + PTZ | 215 981,71 € | 215 982,28 € | 60 000 € (tranche 3) | 30 000 € | 848 € |
| Neuf TVA 5,5 % | 215 807,85 € | 215 808,42 € | 60 000 € (tranche 3) | 30 000 € | 848 € |
| BRS | 201 683,63 € | 201 683,53 € | 60 000 € (tranche 3) | 30 000 € | 772 € |

**Plafond mensuel.**

- 35 % de 3 200 € donne 1 120 € de mensualité de crédit au maximum. L'application retire ensuite vos charges de propriétaire : 347 €/mois dans l'ancien, 272 €/mois dans le neuf (copropriété et entretien plus faibles).
- Le BRS retire en plus la redevance foncière, qui compte dans le taux d'endettement.

**PTZ.**

- Le revenu retenu est le plus élevé de deux montants : le RFR (34 000 €) et le coût de l'opération divisé par 9 (24 000 € environ). C'est donc 34 000 €.
- Pour 1 personne, il n'est pas divisé (coefficient 1). 34 000 € tombe dans la tranche 3 (jusqu'à 37 000 €).
- Montant : 40 % de 150 000 € = 60 000 €. Remboursement : 2 ans de différé, puis 13 ans.

**Frais.** Notaire, garantie et frais de dossier sont identiques au centime près entre l'application et le recalcul.

## Défauts trouvés et corrigés

### E1 · Élevée — Prêt Action Logement : plafonds de ressources 2025 au lieu de 2026

**Constat.**

- Le prêt Action Logement est attribué en priorité sous les plafonds du logement intermédiaire (PLI), zone A.
- L'application utilisait ceux de 2025 : 43 953 € pour une personne seule, 65 691 € pour un couple.
- Les plafonds 2026 sont plus hauts : 44 344 € et 66 276 €.

**Impact.**

- Une personne seule avec un RFR entre 43 954 € et 44 344 € (un couple entre 65 692 € et 66 276 €) perdait les 30 000 € d'Action Logement.
- Son prix maximal était **sous-estimé d'environ 6 900 €** dans chacune des trois enveloppes neuves.
- Mesuré, 1 personne avec un RFR de 44 000 € : VEFA 199 593 € → 206 494 € ; TVA 5,5 % 199 432 € → 206 328 € ; BRS 185 308 € → 192 202 €.

**Correction.**

- Plafonds 2026 de la zone A, pour 1 à 6 personnes : 44 344, 66 276, 79 666, 95 427, 112 968, 127 122 €, puis 14 164 € par personne en plus.
- Ils sont mis à jour dans les barèmes par défaut et dans `data/baremes-officiels.json`. Ce fichier est relu au démarrage de l'application une fois la version publiée ; vos éventuelles modifications manuelles sont conservées.

**Précision.** Un RFR au-dessus du plafond n'exclut pas d'office : Action Logement peut accorder jusqu'à 20 % de ses prêts au-dessus. Le message le dit désormais et conseille de faire quand même la demande. Le montant n'est pas compté, par prudence.

Test : `action_logement_uses_2026_intermediate_housing_caps`.

### E2 · Élevée — PTZ : tranche surestimée pour un foyer de 6 personnes et plus

**Constat.** Le revenu retenu pour le PTZ est divisé par un coefficient familial, et le résultat fixe la tranche, donc le montant et le différé. La loi utilise deux barèmes différents :

| Rôle du coefficient | Valeur maximale |
|---|---|
| Éligibilité (49 000 € × coefficient, en zone A) | 3,3 pour 8 personnes et plus |
| Tranche | 2,4, dès 5 personnes (« 5 et plus ») |

L'application utilisait 2,7, 3,0 ou 3,3 aussi pour la tranche.

**Impact.** Le revenu par part était trop bas, donc la tranche trop favorable : PTZ et différé surestimés.

| Profil | Tranche | PTZ | Prix maximal VEFA |
|---|---|---|---|
| 6 personnes, RFR 64 000 € | 1 → 2 | 180 000 € → 144 000 € | 586 665 € → 564 370 € (−22 295 €) |
| 7 personnes, RFR 80 000 € | 2 → 3 (différé de 8 ans → 2 ans) | inchangé | 629 470 € → 614 087 € (−15 383 €) |

Ces cas n'étaient atteignables que par l'API ou une sauvegarde importée : l'interface s'arrêtait à « 5 personnes et + ». Un foyer de 6 personnes devait donc se déclarer à 5. Ses plafonds d'éligibilité étaient alors **trop bas** : PTZ 117 600 € au lieu de 132 300 €, BRS 108 107 € au lieu de 121 650 €.

**Correction.**

- Le coefficient de tranche est plafonné à 2,4. Celui d'éligibilité va jusqu'à 3,3.
- L'interface propose désormais de 1 à « 8 personnes et plus ».

Test : `ptz_tranche_uses_family_coefficient_capped_at_five_persons`.

### E3 · Moyenne — Apport inférieur aux frais d'achat : aucun avertissement

**Constat.**

- Quand l'apport ne couvre pas les frais (notaire, garantie, frais de dossier), le montage fait prêter le reste par la banque : le prêt dépasse alors le prix du bien.
- Aucune loi ne l'interdit, mais la plupart des banques demandent un apport au moins égal à ces frais.
- L'application affichait ce prix sans rien dire.
- Exemple : 10 000 € d'épargne, dont 6 000 € de précaution, laissent 4 000 € d'apport. Dans l'ancien, les frais sont de 14 208 € et l'enveloppe était de 138 934 € sans réserve.

**Correction.** Une note dans l'enveloppe et dans le plan d'une annonce donne :

- les frais détaillés et la part prêtée par la banque ;
- dans l'enveloppe, le prix maximal si la banque exige que l'apport couvre les frais. Il est cherché au centime, et le test vérifie qu'un euro de plus ne passe plus ;
- avec un apport nul, le conseil de constituer d'abord l'apport. Une première version affichait « votre prix maximal descend à 0 € » : défaut trouvé lors de la vérification finale, avant toute publication, et corrigé.

Le prix maximal affiché reste celui du montage sans cette exigence, que certaines banques n'imposent pas.

Test : `down_payment_below_fees_is_flagged_with_the_price_when_fees_are_covered`.

### E4 · Moyenne — « Jeune ménage » et « parent isolé » non pris en compte

**Constat.**

- Pour le PSLA, le BRS et la TVA 5,5 %, un jeune ménage passe au plafond de ressources de la catégorie au-dessus. Un jeune ménage est un couple sans personne à charge dont la somme des âges ne dépasse pas 55 ans.
- Une personne seule avec une personne à charge passe aussi à la catégorie au-dessus.
- Pour le logement intermédiaire (Action Logement), seul le parent isolé change de ligne. Un jeune ménage reste sur la ligne « couple ».
- L'application ne connaissait que le nombre d'occupants.

**Impact.** Mesuré, 2 personnes avec un RFR de 70 000 € :

- en jeune ménage, le BRS et la TVA 5,5 % passent de « non éligible » à « éligible » ;
- en parent isolé, ces deux formules deviennent aussi éligibles, et Action Logement est retenu (+30 000 €, prix maximal +6 900 € environ).

**Correction.**

- Nouveau champ « Composition du foyer » dans le profil : standard, jeune ménage, parent isolé.
- Un jeune ménage doit compter exactement 2 occupants, un parent isolé au moins 2. Sinon le profil est refusé avec un message clair.
- Le PTZ n'est pas concerné : il ne compte que les occupants.

Tests : `young_couple_and_single_parent_use_the_next_household_category` et `household_composition_defaults_to_standard_and_matches_household_size`. Les anciens profils et sauvegardes se chargent avec « standard ».

### E5 · Faible — Badge « Plafond RFR » affiché pour toute inéligibilité

**Constat.** Une enveloppe non finançable (taux d'usure dépassé, capacité nulle) affichait « Plafond RFR », et la raison n'était visible nulle part.

**Correction.** Le badge dit « Plafond RFR » seulement quand la raison est le revenu, sinon « Non finançable ». La raison est affichée sous le prix.

Test navigateur.

## Avant / après sur 15 profils

| Profil | Changement |
|---|---|
| Défaut, durée 20 ans, âge 40 ans, non primo-accédant, RFR 39 000 € | aucun |
| 1 pers. RFR 44 000 € ; 2 pers. RFR 66 000 € | +30 000 € Action Logement, prix +6 894 à +6 902 € (E1) |
| 1 pers. RFR 50 000 € | aucun montant ; message Action Logement mis à jour (plafond 2026, exception de 20 %) |
| 6 pers. RFR 64 000 € | PTZ 180 000 → 144 000 €, prix −22 277 à −22 295 € (E2) ; alerte apport dans l'ancien (E3) |
| 7 pers. RFR 80 000 € | tranche 2 → 3, prix −15 371 à −15 383 € (E2) ; alerte apport dans l'ancien (E3) |
| 6 pers. RFR 125 000 € | aucun montant ; alerte apport dans l'ancien (E3) |
| Apport 4 000 € ; apport 0 € | alerte apport dans les 4 enveloppes (E3) |
| Jeune ménage / parent isolé, 2 pers., RFR 70 000 € | BRS et TVA 5,5 % éligibles ; parent isolé : +30 000 € Action Logement (E4) |

## Règles confirmées sur les sources

| Règle | Valeur appliquée | Source |
|---|---|---|
| Taux d'usure T4 2026 | < 10 ans 4,09 % ; 10 à 20 ans 4,68 % ; 20 ans et plus 5,40 % | [Banque de France](https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-2026-q4) |
| PTZ : éligibilité zone A | RFR ≤ 49 000 € × coefficient : 1 ; 1,5 ; 1,8 ; 2,1 ; 2,4 ; 2,7 ; 3,0 ; 3,3 (8 personnes et plus) | [ANIL PTZ](https://www.anil.org/votre-besoin/acheter/financement/prets-reglementes/ptz/), [service-public.fr](https://www.service-public.gouv.fr/particuliers/vosdroits/F34966/2_1) |
| PTZ : revenu retenu | le plus élevé de : RFR N-2, ou coût total de l'opération ÷ 9 (« revenu plancher ») | [ANIL PTZ](https://www.anil.org/votre-besoin/acheter/financement/prets-reglementes/ptz/) |
| PTZ : tranches zone A | revenu ÷ coefficient (1 à 2,4, « 5 et plus ») : ≤ 25 000 / 31 000 / 37 000 / 49 000 € | ANIL PTZ |
| PTZ : quotité (logement collectif neuf, BRS, TVA réduite) | 50 / 40 / 40 / 20 % | ANIL PTZ |
| PTZ : plafond d'opération zone A | 150 000 / 225 000 / 270 000 / 315 000 / 360 000 € (5 et plus) | ANIL PTZ |
| PTZ : différé puis remboursement | 10 + 15 ans ; 8 + 12 ; 2 + 13 ; 0 + 10 | ANIL PTZ |
| PTZ : limite du différé | le différé ne dépasse pas la durée du prêt principal le plus long. L'astérisque de la règle porte sur « Période de différé » ; c'est toujours respecté ici (prêt de 10 à 25 ans, différé de 10 ans au plus) | [ANIL, analyse juridique PTZ](https://www.anil.org/aj-offres-pret-ptz-2023/) |
| PTZ : montant | au plus égal aux autres prêts de plus de 2 ans, donc au plus la moitié de l'emprunt total | ANIL PTZ |
| PTZ : ancien | non ouvert à l'ancien sans travaux en zone A | ANIL PTZ |
| Plafonds PSLA / BRS / TVA 5,5 % 2026, zone A et A bis | 38 844 / 58 057 / 76 105 / 90 863 / 108 107 / 121 650 € puis +13 557 €. Catégories : jeune ménage et personne seule avec une personne à charge à la ligne « 3 personnes ». Plafonds de la TVA 5,5 % alignés sur le PSLA depuis le 21/02/2026 | [ANIL, PSLA et zones ANRU 2026](https://www.anil.org/aj-accession-sociale-psla-zones-anru-plafonds-2026/) |
| Action Logement | 30 000 € au plus, 1 % hors assurance, 25 ans au plus, 40 % du coût de l'opération au plus (sauf BRS) ; attribution prioritaire sous plafond, 20 % des prêts possibles au-dessus | [ANIL, prêt accession Action Logement](https://www.anil.org/votre-besoin/acheter/financement/prets-reglementes/pret-accession-action-logement/) |
| Plafonds du logement intermédiaire 2026, zone A | 44 344 / 66 276 / 79 666 / 95 427 / 112 968 / 127 122 € puis +14 164 € | [service-public.fr, tableau « bail conclu en 2026 »](https://www.service-public.gouv.fr/particuliers/vosdroits/F31151) |
| Tarif des notaires | émoluments de vente 3,870 / 1,596 / 1,064 / 0,799 % HT par tranche (6 500, 17 000, 60 000 €), TVA 20 %, applicable du 01/03/2026 au 29/02/2028 | arrêté du 25/02/2026 ([service-public.fr](https://entreprendre.service-public.gouv.fr/actualites/A18834)). Taux reconduits selon [Tantiem](https://www.tantiem.com/blog/frais-de-notaire), [Miramo](https://www.miramo.fr/blog/frais-de-notaire-2026), [Moinsdimpots](https://www.moinsdimpots.fr/frais-de-notaire-2026-calcul-dmto/) ; voir les limites |
| Droits de mutation (ancien) | primo-accédant 5,80665 % (exonéré de la hausse 2025) ; sinon 6,3185 % | [cpim.fr](https://www.cpim.fr/droits-mutation-immobilier-2026/), [mesfraisnotaire](https://www.mesfraisnotaire.fr/actualites/hausse-dmto-janvier-2027-pas-automatique) (audit v0.8.8) |
| Neuf | taxe de publicité foncière 0,715 % du prix HT ; contribution de sécurité immobilière 0,10 % (15 € au minimum) | audits précédents |
| Endettement | 35 % assurance comprise, 25 ans | [HCSF](https://www.economie.gouv.fr/hcsf/mesures/mesure-relative-loctroi-de-credits-immobiliers), maintenu le 15/09/2026 (audit v0.8.8) |
| Apport et frais | aucune loi n'impose d'apport ; en pratique les banques demandent de couvrir les frais | [Boursorama](https://www.boursorama.com/immobilier/actualites/quel-apport-pour-obtenir-un-pret-immobilier-en-2026-fe00d118bdd2b436c03d1eca3f84a388), [Pretto](https://www.pretto.fr/tendance-marche-immobilier/marche-immobilier-2026/baisse-apport-credit-immobilier-2026/) |

## Points prudents, estimés ou non modélisés (inchangés)

Ces choix ne surestiment pas votre budget, ou sont des estimations à remplacer par votre offre de prêt.

1. **Action Logement en zone A bis.** Paris et quelques communes limitrophes sont en A bis, où le plafond est plus haut dès 3 personnes (86 878 € au lieu de 79 666 €). L'application retient la zone A, plus basse. Aucun effet pour 1 ou 2 personnes.
2. **Exception de 20 % d'Action Logement.** Le prêt n'est pas compté au-dessus du plafond, même s'il reste possible.
3. **Handicap.** Le passage à la catégorie au-dessus pour une personne en situation de handicap n'est pas géré : l'application peut alors sous-estimer l'éligibilité au BRS et à la TVA 5,5 %. Ne déclarez pas une personne de plus pour compenser, car le PTZ, qui compte les occupants, serait surestimé. Signalez-le au vendeur ou à la banque.
4. **Droits de mutation primo-accédant.** L'exonération de la hausse 2025 suppose que **tous** les acheteurs soient primo-accédants. L'application l'applique d'après votre case « primo-accédant ».
5. **Remise de 20 % des émoluments du notaire.** Elle est possible au-delà de 100 000 €, mais n'est pas comptée.
6. **Frais d'agence payés par l'acheteur.** Ils ne sont pas retirés de la base des droits de mutation (léger surcoût).
7. **Tarif des notaires 2026-2028.** Le texte officiel n'a pas pu être lu (Légifrance refuse les robots). Trois sources concordent sur des taux reconduits à l'identique. Une seule parle d'une baisse d'environ 2 %, soit environ 60 € de moins sur 200 000 €. Si elle avait raison, l'application compterait quelques dizaines d'euros de frais en trop.
8. **Garantie et frais de dossier.** Les montants Crédit Logement et La Banque Postale sont des estimations publiques, modifiables dans *Sauvegarde & Barèmes*. Les débours du notaire (1 200 €) sont aussi une estimation.
9. **Redevance BRS.** Elle est comptée dans les 35 % d'endettement. Certaines banques la comptent à part, ce qui donnerait un peu plus de budget.
10. **Choix internes, plus stricts que la loi.** Le reste à vivre (950 € plus 400 € par personne) et les 35 % appliqués charges de propriétaire comprises.
11. **PTZ d'une maison individuelle neuve.** Il a une quotité plus basse. Les recherches portent sur des appartements, donc ce cas n'est pas modélisé.
12. **Taux d'usure du 1er trimestre 2027.** Pas encore publié par la Banque de France. Il sera repris par la mise à jour automatique des barèmes à sa publication.

## Ce qu'il faut confirmer avec la banque

- Le montant de la garantie et des frais de dossier de votre offre (à reporter dans *Sauvegarde & Barèmes*).
- Que votre banque accepte un apport inférieur aux frais, si l'application vous le signale.
- L'accord d'Action Logement, accordé sur dossier et sous réserve des fonds disponibles.
