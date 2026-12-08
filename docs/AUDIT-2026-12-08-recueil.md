# Audit du recueil d’informations (v0.10.1, 08/12/2026)

Cet audit relit tout le recueil d’informations de la feuille de route (v0.10.0), de bout en bout :
- **couverture** : la bonne information, à la bonne étape, qui remplace le bon champ ;
- **règles de droit** et calculs de dates des notes ;
- **moteur** : validation, application au profil et au simulateur, API, sauvegarde ;
- **interface** : saisie, verrous, import, clavier, accessibilité, impression.

Chaque défaut corrigé est couvert par un test écrit avant la correction et vu en échec.

## 1. Méthode

- **Inventaire** des 54 informations : étape, groupe, champ remplacé, notes, ordre des verrous, pour chaque piste (ancien, neuf, BRS), avec et sans courtier, avec et sans Action Logement.
- **Relecture des règles** sur les textes et les pages officielles (voir les sources en fin de document). Légifrance refuse les accès automatisés (contrôle anti-robot) : ce refus n’a pas été contourné. Les articles ont été relus via les pages officielles qui les citent (service-public.fr, ANIL, DGCCRF, Banque de France, impots.gouv.fr) et via les textes déjà vérifiés lors des audits précédents.
- **Sondes navigateur** (Chromium réel, serveur local isolé, aucun trafic externe) :
  - correction d’une date au clavier ;
  - import d’une sauvegarde ;
  - parcours au clavier ;
  - accessibilité ;
  - impression.
- **Sondes API** : enregistrement de la feuille de route, du profil, du simulateur et de l’import.
- **Fuzz** : 763 saisies comparées entre l’interface (`parseFact`) et le serveur (`validate_fact_value`). Aucun écart, avant comme après les corrections.

## 2. Constats et corrections

| # | Constat | Gravité | Correction |
|---|---|---|---|
| C1 | Une délégation d’assurance **acceptée par écrit** n’entrait pas dans les budgets : mensualité, endettement et TAEG gardaient l’assurance groupe. | Haute | Taux délégué + date d’acceptation : le taux remplace l’assurance groupe partout (verrou « Assurance groupe CNP »). Sans acceptation, il reste une comparaison. |
| C2 | Le **montant accordé** par Action Logement était ignoré : les budgets gardaient l’estimation du barème (30 000 €). | Haute | Le montant accordé remplace l’estimation dans les pistes neuf et BRS (nouveau champ `action_logement_granted_eur`, verrouillé). |
| C3 / C14 | Un **TAEG** noté (accord de principe, offre) n’était jamais comparé au **seuil d’usure**. | Moyenne | Note sous chaque TAEG : au-dessus ou sous le seuil des barèmes, selon la durée (moins de 10 ans, 10 à moins de 20 ans, 20 ans et plus), avec la marge. |
| C4 | « 245.000 » était lu **245 €** et « 245,500 » **245,50 €**, alors qu’en français le point sépare les milliers. | Haute | Montants : « 245.000 » vaut 245 000 €. Trois chiffres ou plus après la virgule sont refusés comme ambigus, avec un message clair. Les taux gardent leurs trois décimales. |
| C5 | Montants à 0 acceptés (prix, offre…). | — | Revu, conservé : 0 a un sens pour plusieurs informations (frais de dossier, dépôt). Les écarts sont signalés par les notes. |
| C6 | Aucun **délai de rétractation** n’était calculé après l’avant-contrat. | Moyenne | Nouvelle information « Notification de l’avant-contrat ». Note : fin du délai de 10 jours, reportée au premier jour ouvrable si elle tombe un samedi, un dimanche ou un jour férié (Pâques, Ascension et Pentecôte calculés). |
| C7 | Date limite de la condition de prêt appliquée au **contrat de réservation**. | — | Vérifié : la condition de prêt et son minimum d’un mois s’appliquent aussi à la vente en l’état futur d’achèvement. Conservé. |
| C8 | La demande Action Logement n’était pas contrôlée contre le délai de **30 jours ouvrés** avant l’acte. | Moyenne | Note : date limite calculée en jours ouvrés (fériés exclus), depuis la date d’acte notée, sinon depuis la signature visée. |
| C9 | **Import** d’une sauvegarde : le profil et le simulateur étaient enregistrés sans les valeurs reçues, contrairement à une saisie dans la feuille de route. | Moyenne | L’import enregistre le profil et le simulateur effectifs. |
| C10 | Caducité de l’offre 4 mois après l’acceptation : la note omettait « sauf délai plus long convenu ». | Basse | Ajouté dans la note et l’alerte. |
| C11 | Après un **avenant de prolongation**, la date limite de la condition ne se corrigeait qu’à l’étape de l’avant-contrat. | Basse | Le champ est aussi à l’étape « Contrôler l’offre de prêt ligne par ligne ». |
| C12 | **Navigateur** : effacer un segment d’une date (Retour arrière) **effaçait l’information enregistrée**. La date retapée ensuite pouvait se perdre. | Haute | Une date ou un mois à moitié saisi n’est jamais envoyé. Un message « Date incomplète » s’affiche et la valeur enregistrée est conservée. |
| C13 | Le **taux obtenu après négociation** (étape « Faire s’aligner… ») n’avait aucun champ : l’onglet Crédit gardait le taux indicatif. | Moyenne | Nouvelle information. Priorité : offre de votre banque de référence > taux négocié > taux indicatif. Note : écart avec le taux indicatif et avec l’objectif du comparateur. |
| C15 | **API** : une réservation réelle (mai 2027) était **refusée** parce que l’acte **supposé** du simulateur (avril 2027) la précédait. Une hypothèse bloquait une réponse reçue. | Haute | Une hypothèse contredite par une date reçue s’efface, puis se recalcule par défaut. Les trois contrôles de dates sont couverts : réservation/acte, réservation/livraison, acte/livraison. |
| C15 bis | Défaut de la première version de la correction C15, attrapé par un test existant : sans aucune date reçue, des hypothèses incohérentes étaient **corrigées en silence** au lieu d’être refusées. | Haute (jamais publié) | Le rapprochement n’agit que si une date reçue est en cause, et seulement à l’enregistrement de la feuille de route, à l’import et à l’affichage. Dans le simulateur, une saisie qui contredit une date reçue est refusée (400). |
| C16 | Champs de taux de l’onglet Crédit au pas de 0,01 : une valeur reçue à 3 décimales rendait le formulaire invalide. | Basse | Pas de 0,001 pour le taux nominal, l’assurance groupe et la délégation. |
| C17 | **Navigateur** : après restauration d’une sauvegarde, la mention « Reçu » du taux affichait l’ancienne valeur (3,45 % au lieu de 3,10 %). | Moyenne | Mentions et liens d’étape calculés sur les données à jour. |
| C18 | Test Action Logement « Non éligible » + montant accordé : le montant était annoncé « retenu dans les budgets », alors que le moteur ne le comptait pas. | Basse | Plus de verrou dans ce cas. Avertissement « corrigez l’une des deux informations » (étape masquée : lisible dans l’onglet Crédit). Même avertissement si la case « Salarié privé » est décochée. |

## 3. Règles vérifiées

| Règle | Application | Source |
|---|---|---|
| Rétractation de 10 jours après l’avant-contrat (compromis, promesse, contrat de réservation), à compter du lendemain de la première présentation de la lettre ou de la remise en main propre | Note sous « Notification de l’avant-contrat » | CCH, art. L271-1 ; service-public.fr F2965 et F2963 |
| Délai qui expire un samedi, un dimanche ou un jour férié : prorogé au premier jour ouvrable suivant | Report de la fin de rétractation | Code de procédure civile, art. 642 ; règle reprise par service-public.fr (citée par MAIF) |
| 11 jours fériés nationaux, dont lundi de Pâques, Ascension (Pâques + 39) et lundi de Pentecôte (Pâques + 50) | Calendrier des jours ouvrés | Code du travail, art. L3133-1 |
| Prêt usuraire : TAEG au-dessus du seuil publié pour la catégorie de prêt | Note sous les TAEG | Code de la consommation, art. L314-6 ; seuils trimestriels de la Banque de France (barèmes de l’application) |
| Offre de prêt caduque si la vente n’est pas conclue dans les 4 mois de l’acceptation, sauf délai plus long convenu | Note sous « Envoi de votre acceptation » | Code de la consommation, art. L313-36 ; service-public.fr F16123 |
| Dossier Action Logement complet au moins 30 jours ouvrés avant la signature chez le notaire | Note sous « Dépôt de la demande en ligne » | Action Logement (prêt accession), repris par France Travail et Selectra |
| Délégation acceptée après l’émission de l’offre : offre modifiée dans les 10 jours ouvrés | Note existante, relue | Code de la consommation, art. L313-31 |
| Condition suspensive de prêt d’au moins un mois, y compris en VEFA | Note existante, relue | Code de la consommation, art. L313-41 ; service-public.fr F2963 |

Les dates calculées ont été vérifiées à la main sur des cas limites. Exemples :
- notification le 28 avril 2027 : 10 jours mènent au samedi 8 mai (férié), donc fin le lundi 10 mai ;
- notification le 5 mai 2027 : le samedi 15 mai, puis le lundi de Pentecôte 17 mai, donnent une fin le mardi 18 mai ;
- 30 jours ouvrés avant le jeudi 1er juillet 2027 : 20 mai 2027.

## 4. Vérification de bout en bout (après corrections)

- **Budgets** (API, mêmes données) :
  - délégation non acceptée : aucun changement ;
  - délégation acceptée (0,10 % au lieu de 0,34 %) : +5 490 € de prix maximal dans l’ancien ;
  - taux négocié de 2,90 % en plus : +6 240 € ;
  - montant Action Logement accordé de 12 000 € : repris dans les trois pistes neuves.
- **Navigateur** :
  - les points C12, C15 et C17 ne se reproduisent plus ;
  - « 245.000 » est enregistré 245 000 € ; « 245,500 » est refusé avec le message ;
  - les mentions « Reçu » de l’onglet Crédit sont justes, délégation acceptée comprise ;
  - aucune erreur dans la console.
- **Accessibilité** (axe-core, WCAG 2.2 AA) : aucune violation, en thème clair et sombre. La feuille de route a été vérifiée avec les nouvelles notes et le message de date incomplète affichés.
- **Impression** : 28 pages. Les nouvelles notes (rétractation, taux négocié) sont imprimées.

## 5. Tests ajoutés

- **Rust** :
  - délégation acceptée partout ;
  - priorité du taux négocié ;
  - montant Action Logement accordé, y compris le cas « Non éligible » ;
  - rapprochement des dates du simulateur (trois contrôles) et refus sans date reçue ;
  - ordre complet des verrous, identique à celui de l’interface ;
  - côté serveur : import qui écrit les valeurs reçues, réservation tardive acceptée, saisie contradictoire refusée dans le simulateur.
- **Node** (`scripts/tests/collected.test.mjs`) :
  - séparateur de milliers ;
  - verrous et notes de relais ;
  - seuil d’usure selon la durée ;
  - rétractation avec report (week-end, 8 mai, Pentecôte) ;
  - jours fériés et jours ouvrés ;
  - délai Action Logement ;
  - caducité « sauf délai plus long » ;
  - date limite modifiable à l’étape de l’offre ;
  - ordre complet des verrous, en miroir du test Rust ;
  - catalogue identique au serveur (54 informations).

## Sources

- [CCH, art. L271-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037667917)
- [promesse et compromis de vente (F2965)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2965)
- [contrat de réservation (F2963)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2963)
- [crédit immobilier (F16123)](https://www.service-public.gouv.fr/particuliers/vosdroits/F16123)
- [MAIF, délai de rétractation (report au premier jour ouvrable)](https://www.maif.fr/habitation/guide-achat-immobilier/delai-retractation)
- [Pretto, délai de rétractation (art. 642 du Code de procédure civile)](https://www.pretto.fr/compromis-vente/a-quoi-engage-compromis-vente/delai-de-retractation/)
- [art. L313-31](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000045271953)
- [art. L313-41](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032433227)
- [Banque de France, seuils d’usure du 4e trimestre 2026](https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-2026-q4)
- [Action Logement, prêt accession](https://www.actionlogement.fr/le-pret-accession)
- [France Travail, prêt accession Action Logement (30 jours ouvrés)](https://mes-aides.francetravail.fr/logement/acheter-un-logement/action-logement/pret-accession)
- [Selectra, prêt accession Action Logement](https://selectra.info/finance/actualites/marche/pret-accession-action-logement-1-pourcent)
- [ANIL, prêt accession Action Logement](https://www.anil.org/votre-besoin/acheter/financement/prets-reglementes/pret-accession-action-logement/)
- [DGCCRF, crédit immobilier](https://www.economie.gouv.fr/dgccrf/les-fiches-pratiques-et-les-faq/credit-immobilier-lisez-attentivement-les-documents-remis)
