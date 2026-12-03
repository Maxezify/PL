# Audit Maxence-Immo v0.8.0 — 03/12/2026 : achat sur plan (VEFA) et gares RER C / RER D

Cinquième passe, après l'audit de la v0.7.0 (`AUDIT-2026-12-02-banques.md`). Le simulateur a ensuite été contre-audité en v0.8.1 (`AUDIT-2026-12-03-vefa-contre-audit.md`) : les règles du tableau ci-dessous ont été précisées en conséquence. Demande :

- un simulateur d'achat sur plan, qui montre mois par mois ce qui est payé jusqu'aux clés ;
- des explications détaillées, notamment la réponse à la question « si l'acte est signé début 2027 pour une livraison au 3e trimestre 2028, faut-il commencer à rembourser le crédit, et l'apport peut-il aider ? » ;
- l'ajout des gares RER C Ivry-sur-Seine, Vitry-sur-Seine et Choisy-le-Roi, et de la gare RER D Créteil Pompadour.

**Règle suivie.** Chaque règle affichée vient d'une source officielle consultée le 03/12/2026 (service-public.fr, ANIL, Île-de-France Mobilités, Géoplateforme IGN, DVF). Ce qui n'a pas pu être vérifié est signalé comme tel, ici et dans l'application. Les liens sont cliquables dans l'application, et le serveur n'ouvre que les domaines autorisés.

## Méthode

| Contrôle | Portée | Résultat |
|---|---|---|
| Tests Rust | 104 tests (13 nouveaux : 11 pour le moteur VEFA, 1 pour l'API `/api/vefa`, 1 pour le classement des 4 gares ; le test du catalogue vérifie aussi leurs lignes) | tous verts |
| Tests JavaScript | 57 tests (11 nouveaux pour l'interface VEFA, sur une réponse réelle de l'API) + 6 tests de l'extension | tous verts |
| Calculs refaits à la main | intérêts, assurance, répartition de l'apport, coût d'un mois de retard (voir plus bas) | identiques au centime |
| Parcours navigateur (Playwright) | 9 onglets avec annonces réelles ; simulateur complet (échéancier saisi, erreurs de saisie, info-bulles du graphique) ; carte filtrée RER C · RER D ; thème sombre ; largeurs 1024 et 1280 px | 0 erreur JavaScript, 0 « undefined » ou « NaN », 0 identifiant en double, 0 débordement |
| Couleurs du graphique | palette à 5 séries passée au validateur (daltonisme, contraste) en clair et en sombre | conforme ; le tableau mois par mois sert de lecture alternative |
| Analyse statique | `cargo clippy --workspace --all-targets -- -D warnings` et `cargo fmt --check` | 0 avertissement |

## La réponse à la question posée

**Non, vous ne remboursez pas le crédit pendant le chantier.** Le remboursement du capital (l'amortissement) commence après la livraison, une fois tous les fonds versés. Pendant le chantier, la banque verse au promoteur, à chaque appel de fonds, la part correspondante des prêts. Vous payez seulement :

- les **intérêts intercalaires** sur les sommes déjà versées (pas sur tout le prêt) ;
- l'**assurance emprunteur** ;
- et, en pratique, votre **loyer actuel**, puisque vous n'habitez pas encore le logement.

**Oui, l'apport aide.** Payer les premiers appels de fonds avec l'apport retarde le premier déblocage du prêt, donc les premiers intérêts.

Simulation avec le profil par défaut : prix 215 000 € (le maximum de l'enveloppe neuf + PTZ), réservation en décembre 2026, acte en mars 2027, livraison en septembre 2028, échéancier type.

| Poste | Montant |
|---|---|
| Dépôt de garantie à la réservation (5 %, sur un compte à votre nom) | 10 750 € |
| Frais de notaire, de garantie et de dossier à l'acte, payés par l'apport | 7 729 € |
| Premier déblocage des prêts | juillet 2027 (fondations à 35 % ; l'apport en paie 20 521 €) |
| Intérêts intercalaires | de 68 € par mois en juillet 2027 à 283 € par mois en septembre 2028 ; 2 488 € au total |
| Assurance pendant le chantier | 52 € par mois sur 15 mois ; 781 € au total |
| Loyers de l'acte jusqu'aux clés | 18 × 968 € = 17 424 € |
| **Coût de l'attente jusqu'aux clés** | **20 693 €** |
| Première mensualité | octobre 2028 : 843 € (assurance comprise), plus 272 € de charges |
| Mois le plus lourd | octobre 2028, le mois du préavis : 968 € de loyer + 843 € de crédit + 272 € de charges = 2 083 € |

Les leviers, chiffrés pour ce cas :

| Levier | Effet |
|---|---|
| Apport d'abord, au lieu de tout faire payer par les prêts | 427 € d'économie |
| PTZ (0 %) et prêt Action Logement (1 %) débloqués avant le prêt principal | 872 € d'économie |
| Différé total (intérêts ajoutés au capital) au lieu de partiel | 1 142 € de surcoût |
| Chaque mois de retard de livraison | 1 237 € de plus (un loyer, plus un mois d'intérêts et d'assurance) |

## Le simulateur d'achat sur plan

Il se trouve dans l'onglet « Crédit & Dossier LBP » : bouton « Achat sur plan (VEFA) », ou lien depuis les étapes « réservation » de la feuille de route. Il reprend le montage de l'onglet : mêmes prêts, mêmes taux, mêmes frais, même mensualité.

### Ce que vous réglez

- **Le logement** : prix (vide = maximum de votre enveloppe), TVA à 5,5 %.
- **Le calendrier** : mois de réservation, d'acte et de livraison ; avancement du chantier à l'acte ; retard simulé.
- **Le dépôt de garantie**, et l'**échéancier de votre contrat** si vous l'avez. Jusqu'à 15 appels ; chaque appel est contrôlé : ordre, plafond de 95 % avant le dernier appel, total de 100 %.
- **Le prêt pendant le chantier** :
  - l'ordre de paiement : apport d'abord, prêts aidés d'abord, ou prêts d'abord ;
  - le différé : partiel ou total ;
  - l'assurance : sur le capital emprunté ou sur le capital débloqué ;
  - la durée maximale de préfinancement de votre offre de prêt.
- **Votre location** : le loyer, et le nombre de mois de préavis après les clés.

### Ce qui est affiché

- **Le montage** : prix, frais, apport, prêts et taux.
- **Quatre chiffres clés** :
  - le coût de l'attente ;
  - le mois le plus lourd, avec son mois et sa composition ;
  - la dépense mensuelle après les clés ;
  - la durée du préfinancement.
- **Les alertes** :
  - un dépôt de garantie au-dessus du plafond légal ;
  - un dépôt supérieur à l'apport ;
  - un préfinancement plus long que ce que l'offre autorise, avec une estimation du prélèvement ;
  - des mois de chantier plus chers qu'après les clés ;
  - la double charge pendant le préavis ;
  - un montage non finançable.
- **Les quatre leviers chiffrés** du tableau ci-dessus.
- **Un graphique en barres empilées** : loyer, intérêts, assurance, mensualité et charges, avec des repères « Acte » et « Clés » et une info-bulle au survol ou au clavier. Il est accompagné d'un tableau mois par mois qui liste chaque événement.
- **Neuf chapitres d'explications**, illustrés avec vos chiffres :
  - le principe des appels de fonds ;
  - le dépôt de garantie ;
  - les intérêts intercalaires ;
  - le différé partiel ou total ;
  - le rôle de l'apport ;
  - le loyer et le préavis ;
  - les retards et la clause pénale ;
  - la livraison et les réserves ;
  - les limites du calcul.

  Chaque chapitre cite ses sources.

### Règles appliquées, avec leur source

| Règle | Source |
|---|---|
| Appels de fonds plafonnés en cumul : 35 % aux fondations, 70 % hors d'eau, 95 % à l'achèvement, solde à la livraison | CCH art. R261-14, cité par service-public.fr F39743 et ANIL « Acheter sur plan » |
| Solde de 5 % consignable en cas de réserves de conformité à la livraison | service-public.fr F2956, ANIL |
| Dépôt de garantie : 5 % au plus si l'acte est signé dans l'année, 2 % entre 1 et 2 ans, aucun au-delà ; sur un compte spécial au nom de l'acheteur | CCH art. R261-28 et R261-29, cités par service-public.fr F2963 |
| Rétractation de 10 jours à compter du lendemain de la première présentation de la lettre recommandée qui notifie le contrat de réservation (ou de sa remise en main propre) ; projet d'acte notifié au moins un mois avant la signature (point de départ précisé par le contre-audit v0.8.1) | service-public.fr F2963 et F2961 |
| Intérêts intercalaires dus dès le premier déblocage, jusqu'au début du remboursement | service-public.fr F2956, ANIL « Contrat de crédit immobilier » |
| Pénalités de retard seulement si le contrat prévoit une clause pénale | service-public.fr F2956 |
| Défauts apparents : à signaler dans le mois qui suit la prise de possession, action en justice dans l'année qui suit, soit 13 mois après la prise de possession, ou 1 an après la réception des travaux si elle est plus tardive (seconde branche ajoutée par le contre-audit v0.8.1) | service-public.fr F2956 et F2958, ANIL |
| Préavis du locataire d'un logement vide : 1 mois en zone tendue, à préciser dans la lettre de congé (sinon 3 mois) | service-public.fr F1168 |
| Taxe foncière : exonération de 2 ans à partir du 1er janvier qui suit l'achèvement, que la commune peut réduire ; déclaration H2 dans les 90 jours, à faire par l'acheteur en VEFA ; déclarée en retard, exonération limitée à la période restant à courir après le 31 décembre de l'année qui suit la déclaration (ajouté par le contre-audit v0.8.1) | service-public.fr F59 et R1253, BOFiP BOI-IF-TFB-10-60-20 |

### Calculs vérifiés à la main

**Cas 1.** Prix 240 000 €, acte avril 2027, livraison septembre 2028 :

- intérêts d'un mois avec 34 001 € débloqués sur le prêt principal à 3,30 % et 7 844 € sur Action Logement à 1 % : 34 001 × 3,3 % / 12 + 7 844 × 1 % / 12 = **100,04 €** ;
- assurance sur 220 034 € empruntés à 0,34 % par an : **62,34 €** par mois ;
- apport de 39 000 € : 12 500 € de dépôt + 9 034 € de frais + 17 466 € au premier appel.

**Cas 2.** Cas de la question, 215 000 € :

- premier mois : 22 435,64 € débloqués sur le prêt principal à 3,30 % et 7 181,03 € sur Action Logement à 1 % → **67,68 €** d'intérêts ;
- assurance : 183 728,74 € empruntés à 0,34 % par an → **52,06 €** par mois.

Dans les deux cas, toutes les sommes sont conservées : l'apport et les prêts paient exactement le prix et les frais. Un test le vérifie pour chacun des trois ordres de paiement.

### Hypothèses, affichées dans l'application

- **Calcul au mois** : un déblocage porte intérêt dès le début de son mois. La banque calcule au jour près, donc les montants affichés sont légèrement prudents.
- **Échéancier type** quand le contrat n'est pas saisi : les paliers légaux et un palier hors d'air à 80 %, répartis sur la durée du chantier. Il faut le remplacer par celui du contrat de réservation.
- **Frais à l'acte** : les frais de notaire, de garantie et de dossier sont payés par l'apport d'abord, quel que soit l'ordre choisi.
- **Coût de l'attente** : il compte les loyers de l'acte au mois qui précède la livraison. Le mois de préavis existe aussi dans un achat dans l'ancien, il n'y figure donc pas.

## Feuille de route

Les étapes « choix du programme » et « contrat de réservation » ont maintenant un bouton qui ouvre le simulateur. Elles expliquent aussi :

- les intérêts intercalaires ;
- l'intérêt de payer avec l'apport d'abord ;
- la prudence face au différé total ;
- la durée de préfinancement à faire écrire dans l'offre de prêt ;
- la clause pénale à rechercher dans le contrat ;
- la prise en charge des intérêts intercalaires par le promoteur, à demander comme geste commercial.

L'étape « livraison et réserves » précise :

- le délai d'un mois pour signaler les défauts apparents ;
- le délai de 13 mois pour agir en justice ;
- la consignation des 5 %.

## Gares RER C et RER D

| Gare | Ligne | Temps vers Paris | Trains vers Paris de 7 h à 9 h | T2 DVF 2024-2025 (médiane, quartiles, ventes, rayon) | Point de vigilance |
|---|---|---|---|---|---|
| Ivry-sur-Seine | RER C | 10 min (Saint-Michel Notre-Dame) | 7 à 8 par heure | 5 000 €/m² (4 481 – 5 738), 173 ventes, 1 km | zone inondable par une crue de 7,58 m à Austerlitz (entre celles de 2016 et de 1910) à moins de 100 m ; quartiers prioritaires Gagarine (160 m) et Ivry Port (200 m) : TVA à 5,5 % possible |
| Vitry-sur-Seine | RER C | 13 min (Saint-Michel Notre-Dame) | 7 à 8 par heure | 4 222 €/m² (3 765 – 4 904), 107 ventes, 1 km | zones inondables à moins de 100 m ; aucun quartier prioritaire à moins de 1 km |
| Choisy-le-Roi | RER C (+ bus TVM, tram T9 à 400 m) | 17 min (Saint-Michel Notre-Dame) | 12 par heure | 3 548 €/m² (2 803 – 4 009), 136 ventes, 1 km | bords de Seine inondables à moins de 200 m ; aucun quartier prioritaire à moins de 1 km |
| Créteil Pompadour | RER D (+ bus TVM) | 17 min (Châtelet – Les Halles) ; certains trains s'arrêtent à Gare de Lyon (12 min) | environ 14 par heure | 3 744 €/m² (3 494 – 4 384), 41 ventes, 1,5 km | zones inondables à moins de 100 m ; aucun quartier prioritaire à moins de 1 km |

Sources et méthode :

- **Positions** : jeu IDFM `emplacement-des-gares-idf`.
- **Temps** : médiane des trains directs d'un mardi, départs de 7 h à 9 h 30, dans les horaires GTFS d'IDFM.
- **Prix** : ventes réelles DVF géolocalisées 2024-2025, avec le script `scripts/dvf/station_medians.py`, reproductible.
- **Inondation** : zones d'inondation potentielle Vigicrues (Géoplateforme).
- **Quartiers prioritaires** : périmètres 2015 de la Géoplateforme.

Les 4 gares apparaissent sur la carte (filtre « RER C · RER D », cases à cocher, couleurs officielles IDFM), dans le classement et dans la recherche d'annonces (identifiants SeLoger et Bien'ici). La carte compte maintenant **63 gares**. Le ratio de prix neuf / ancien, calculé sur les gares ayant au moins 5 ventes en VEFA, passe de 29 à 30 gares : 1,348, ou 1,364 hors accession sociale.

## Défauts trouvés et corrigés

### V1 · Moyenne — Temps de trajet surestimés à Les Ardoines et Le Vert de Maisons

**Constat.** En mesurant les gares voisines sur les horaires officiels, deux temps déjà présents se sont révélés faux :

- Les Ardoines (RER C) : 20 min affichées, 16 min mesurées ;
- Le Vert de Maisons (RER D) : 17 min affichées, 13 min mesurées.

**Correction.** Les deux temps sont remplacés par la mesure GTFS. Le score ne change pas : les deux gares restaient sous le seuil de 20 minutes.

### V2 · Moyenne — « Futur GPE » promis à des gares sans projet

**Constat.** Le classement affichait « Déjà desservie + futur GPE » pour toute gare déjà desservie. Ivry, Vitry, Choisy-le-Roi et Créteil Pompadour n'ont aucun projet Grand Paris Express.

**Correction.** Ces gares affichent maintenant « Desservie aujourd'hui (ligne) · N min de Paris centre ». La mention GPE est réservée aux gares concernées.

### V3 · Faible — Codes postaux absents de l'extension

**Constat.** 94200 (Ivry-sur-Seine) et 94600 (Choisy-le-Roi) manquaient dans la table de l'extension. Une annonce sans nom de commune lisible n'y était donc pas rattachée.

**Correction.** Les deux codes ont été ajoutés.

### V4 · Faible — Délai des défauts apparents mal formulé

**Constat.** La première rédaction disait « un mois », alors que service-public.fr et l'ANIL formulent ce délai différemment.

**Correction.** Après relecture des deux sources, le texte distingue deux délais :

- signaler le défaut dans le mois qui suit la prise de possession ;
- agir en justice dans l'année qui suit, soit 13 mois au plus tard.

### V5 · Faible — « Mois le plus lourd » ambigu

**Constat.** La carte indiquait 2 083 € (le mois du préavis), tandis que l'alerte parlait du « mois le plus lourd » du chantier (1 575 €).

**Correction.** La carte donne maintenant le mois et sa composition, par exemple « Octobre 2028 : loyer 968 € + crédit 843 € + charges 272 € ». L'alerte parle des « dépenses mensuelles pendant le chantier ».

### V6 · Faible — Mise en page du formulaire

**Constat.** À la relecture des captures :

- les champs de mois étaient trop étroits ;
- les libellés des appels de fonds étaient écrasés ;
- les chiffres clés tombaient en 3 + 1 ;
- la liste de l'avancement du chantier était tronquée.

**Correction.**

- La mise en page a été reprise : 2 colonnes, puis 1 en dessous de 1 100 px, et des cartes d'appels de fonds.
- Le clavier garde sa position après chaque enregistrement automatique.

## Ce qui n'a pas pu être vérifié

- **Légifrance** refuse les accès automatisés. Les articles du Code de la construction et de l'habitation et du Code civil sont cités d'après service-public.fr et l'ANIL, qui les reprennent.
- **Pratiques de La Banque Postale pendant le chantier** : aucune page officielle ne les détaille. Trois points sont donc à demander par écrit avant de signer l'offre :
  - la durée maximale de préfinancement ;
  - la possibilité d'un différé total ;
  - l'assiette de l'assurance pendant le chantier (capital emprunté ou débloqué).

  Le simulateur les rend tous réglables. Les valeurs par défaut sont prudentes : 24 mois, différé partiel, assurance sur tout le capital.
- **Quartiers prioritaires** : la Géoplateforme ne publie que les périmètres 2015. Pour Ivry, la TVA à 5,5 % est signalée comme « possible », à vérifier sur le périmètre 2024 et sur l'éligibilité du programme.
- **Saint-Maur – Créteil** : la mesure GTFS donne 19,5 min, contre 18 min enregistrées. L'écart est faible et cette gare relève de la méthode d'estimation des autres gares RER A ; la valeur n'a pas été modifiée.

## Sources officielles consultées le 03/12/2026

- service-public.fr :
  - [VEFA (F39743)](https://www.service-public.gouv.fr/particuliers/vosdroits/F39743)
  - [contrat de réservation (F2963)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2963)
  - [acte de vente (F2961)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2961)
  - [livraison (F2956)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2956)
  - [garanties après réception (F2958)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2958)
  - [préavis du locataire (F1168)](https://www.service-public.gouv.fr/particuliers/vosdroits/F1168)
  - [taxe foncière (F59)](https://www.service-public.gouv.fr/particuliers/vosdroits/F59)
- ANIL :
  - [acheter sur plan](https://www.anil.org/votre-besoin/acheter/types-dachat/achat-sur-plan/)
  - [contrat de crédit immobilier](https://www.anil.org/votre-besoin/acheter/financement/contrat-de-credit-immobilier/)
- Île-de-France Mobilités (open data) : `emplacement-des-gares-idf`, horaires GTFS du réseau IDFM.
- Géoplateforme IGN : zones d'inondation potentielle Vigicrues, quartiers prioritaires (périmètres 2015).
- Demandes de valeurs foncières (DVF) géolocalisées 2024-2025.
