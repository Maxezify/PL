# Audit de la feuille de route (v0.9.3, 08/12/2026)

Cet audit relit toute la feuille de route : chapitres, étapes, échéances, dates clés, règles citées, liens et affichage. Il répond en particulier à une question précise : en mode courtier, le chapitre « Budget validé par la banque » arrive avant le chapitre « Courtier : choisir et mandater ». Est-ce le bon ordre, et que faut-il faire concrètement avec un courtier ?

Chaque défaut corrigé est couvert par un test écrit avant la correction et vu en échec.

## 1. Inventaire

La feuille de route a été générée et relue pour 240 combinaisons :
- 4 pistes : automatique, ancien, neuf, BRS ;
- 5 verdicts de l'onglet Banques : aucun, à compléter, rester, négocier, changer ;
- avec et sans courtier ;
- avec et sans prêt Action Logement ;
- 3 dates cibles : par défaut (7 mois), proche (avril 2027), lointaine (mars 2028).

Un contrôle automatique, désormais versé dans la suite de tests, a vérifié :
- que chaque étape obligatoire tombe dans la fenêtre de son chapitre ;
- qu'aucun identifiant n'est en double ;
- l'enchaînement des étapes qui dépendent l'une de l'autre :
  - accord de principe, puis attestation ;
  - attestation, puis offre d'achat ;
  - avant-contrat, puis demande de prêt ;
  - demande de prêt, puis mise en concurrence ;
  - décision, puis négociation ;
  - offre de prêt, puis signature ;
  - en mode courtier : questions et ORIAS, puis mandat, puis étude.

Seul défaut trouvé : en mode courtier, le rendez-vous banque et la signature du mandat tombaient le même jour (jour 21), dans les 240 combinaisons.

## 2. Mode courtier : que faut-il faire, et dans quel ordre ?

### Réponse

L'ordre des chapitres était le bon : votre banque d'abord, le courtier ensuite. Le chapitre « Budget validé par la banque » était en revanche mal articulé avec le courtier.

Ce qu'il faut faire avec un courtier :

1. **Obtenir vous-même l'accord de principe de votre banque (La Banque Postale)**. Il sert trois fois :
   - il fixe votre budget de recherche ;
   - il donne au courtier l'objectif à battre ;
   - c'est avec ses chiffres en main que vous négociez les honoraires du courtier.
2. **Pendant qu'elle étudie votre dossier, interroger 2 ou 3 courtiers par écrit et vérifier leur immatriculation ORIAS.** Une question écrite n'engage à rien.
3. **Signer le mandat ensuite, l'accord de principe en main.** Les frais et la rémunération du courtier doivent être convenus par écrit avant tout travail sur votre dossier ([CMF, art. R519-26](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039324564)). C'est donc avant de signer que ses honoraires se négocient, et il faut alors connaître ce qu'il doit battre.
4. **Faire faire l'étude du courtier**, qui recoupe le budget de la banque.
5. **Joindre une seule attestation par offre d'achat** : celle de la banque. Celle du courtier ne sert qu'en recours, si la banque ne réédite pas la sienne au montant de chaque offre.
6. **Garder votre banque pour vous.** Le courtier sollicite les autres banques. Dites-lui par écrit lesquelles vous gardez, pour qu'aucune ne reçoive votre dossier deux fois.
7. **À l'avant-contrat** :
   - vérifier que le mandat court encore ;
   - remettre le dossier au courtier et exiger son accusé de réception daté (une demande adressée à un courtier vaut demande de prêt : [Cass. 3e civ., 12/02/2014, analyse ANIL](https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/jurisprudence/jurisprudence-2014/condition-suspensive-dobtention-dun-pret/depot-dune-demande-de-pret-dans-un-delai-de-dix-jours/demande-de-pret-aupres-dun-courtier/)) ;
   - déposer vous-même, la même semaine, la demande chez votre banque, si le mandat vous le permet.
8. **Payer ses honoraires seulement après le versement des fonds** ([CMF, art. L519-6](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000022436309)).

### Défauts trouvés et corrigés

| Défaut | Conséquence | Correction |
|---|---|---|
| Rendez-vous banque et mandat le même jour (jour 21). Les deux chapitres avaient la même fenêtre. | Le mandat se signait sans le point de comparaison qu'il est censé battre. Ses honoraires se négociaient à l'aveugle. | Mandat au jour 28, après l'accord de principe du jour 21. Étude du courtier au jour 35. ORIAS au jour 18. Questions écrites au jour 14, pendant l'étude de la banque. |
| Le courrier sur le mandat proposait une durée de « [3] mois ». Le guide conseillait « une durée courte (quelques mois) ». | Avec le calendrier par défaut, un mandat de 3 mois signé avant la recherche expire vers le 29 mars 2027, avant l'avant-contrat du 31 mars. Le courtier ne peut alors plus déposer la demande. | La durée proposée court jusqu'à l'acceptation de l'offre de prêt, date calculée sur votre calendrier, sans reconduction tacite et prolongeable par écrit. Plus le mandat est long, moins il doit être exclusif. Autre possibilité, désormais expliquée : ne signer qu'à l'offre d'achat acceptée. Au dépôt du dossier, une action fait vérifier que le mandat court encore. L'avertissement « un mandat de 3 mois aurait expiré » n'apparaît que s'il est vrai pour vos dates. |
| Le chapitre banque ne disait rien du courtier. Celui-ci se contentait de « gardez son accord de principe ». | L'utilisateur ne savait pas pourquoi la banque venait d'abord, ni qui sollicite La Banque Postale. | Paragraphe « Mode courtier » dans le chapitre banque. Paragraphe « Ordre conseillé » dans le chapitre courtier. Actions et date clé du mandat alignées. |
| Deux attestations demandées, à la banque et au courtier, sans dire laquelle joindre. | Doublon et confusion au moment de l'offre d'achat. | Une seule attestation par offre : celle de la banque, celle du courtier en recours. |
| Demandes directes à d'autres banques sans précaution, et « relancer chaque banque » alors que le courtier relance les siennes. | Une banque peut recevoir le dossier par les deux canaux. Selon le mandat, une offre obtenue en direct auprès d'une banque sollicitée par le courtier peut rendre ses honoraires dus. | Ne solliciter vous-même qu'une banque absente de la liste du courtier, et le lui dire par écrit. La relance porte sur votre banque, le courtier relance les siennes. |
| Le courrier de dépôt laissait en option « Je consulte moi-même La Banque Postale ». | La répartition des banques n'était pas fixée. | « Je sollicite moi-même La Banque Postale [et (autres banques que je garde)] : merci de ne pas les solliciter. » |
| Changement de banque : « Confirmer à la nouvelle banque » même quand c'est le courtier qui l'a présentée. | Interlocuteur ambigu. | « (par le courtier, si c'est lui qui vous l'a présentée) ». |

Le guide du courtier (onglets Crédit et Banques) dit désormais la même chose : votre banque d'abord, mandat ensuite, durée qui couvre le calendrier, une seule attestation par offre, liste des banques que vous gardez.

### Ce qui n'a pas pu être vérifié

On lit souvent qu'une banque refuse un dossier, ou ne rémunère pas le courtier, quand le client l'a déjà sollicitée en direct (« antériorité »). Aucune source officielle lisible depuis l'environnement d'audit ne le confirme. Les pages des courtiers (CAFPI, Meilleurtaux, PAP), la FAQ de l'ACPR et la fiche Banque de France pour les particuliers étaient inaccessibles d'ici, et la fiche de la DGCCRF a refusé la lecture. La feuille de route n'en fait donc pas une règle. Elle se limite à une précaution de bon sens : chaque banque reçoit votre dossier par un seul canal, et vous dites au courtier par écrit lesquelles vous gardez.

## 3. Autres règles relues

| Règle | Source | État |
|---|---|---|
| Offre d'achat accompagnée d'un versement : nulle | [Code civil, art. 1589-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006441325) (en vigueur au 08/12/2026) | Exact. |
| Défauts apparents en VEFA : vendeur déchargé au plus tôt à la réception ou un mois après la prise de possession ; action dans l'année qui suit | [Code civil, art. 1642-1 et 1648](https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006070721/LEGISCTA000006165624/) | Exact. |
| Loi Carrez : écart de plus de 5 %, action dans l'année de l'acte | [ANIL, loi Carrez](https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/analyses-juridiques/2006/obligations-relatives-a-la-qualite-et-a-la-contenance-du-logement/loi-carrez/) | Exact. |
| Logements G non décents depuis le 01/01/2025, F à partir de 2028 | [Service-public.fr](https://www.service-public.gouv.fr/particuliers/actualites/A17975) | Exact. |
| Rétractation sur un contrat de réservation : 10 jours à compter du lendemain de la première présentation de la lettre recommandée | [CCH, art. L271-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037667917) | **Inexact dans l'étape** : « 10 jours après la remise du contrat ». Le contre-audit VEFA du 03/12/2026 avait corrigé l'onglet VEFA, pas la feuille de route. Corrigé. |
| Restitution du dépôt de réservation | [CCH, art. R261-31](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041546) | **Incomplet dans l'étape** : « si le prêt est refusé », sans le cas d'un prêt inférieur de 10 % aux prévisions. Le courrier le disait depuis la v0.9.2, mais pas l'étape. Corrigé. |
| Consignation du solde de 5 % à la livraison | [CCH, art. R261-14](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041606) | **Trop large dans l'action** : « en cas de réserves ». Le texte la réserve aux réserves sur la conformité, comme le disait déjà le détail de l'étape. Corrigé. |
| Taux d'usure | [Banque de France, seuils du 4e trimestre 2026](https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-2026-q4) | **Lien vers la page d'accueil** de la Banque de France. Il mène maintenant à la page du trimestre en cours, à la même adresse que celle utilisée par le serveur pour la synchronisation. Domaine déjà autorisé à l'ouverture. |

Les autres règles avaient déjà été relues lors des audits précédents et n'ont pas changé :
- délégation d'assurance ;
- offre de prêt : 30 jours de maintien, acceptation au 11e jour, caducité à 4 mois ;
- condition suspensive ;
- indemnités de remboursement anticipé ;
- mobilité bancaire ;
- tarifs de La Banque Postale ;
- PTZ.

Liens de la feuille de route :
- 12 sur 15 répondent depuis l'environnement d'audit.
- Les 3 autres (orias.fr, registre-coproprietes.gouv.fr, app.dvf.etalab.gouv.fr) ne sont pas joignables d'ici, à cause des restrictions réseau de l'environnement, pas de défaillance constatée.

## 4. Interface de bout en bout (Chromium, aucun site réel contacté)

- Mode courtier activé par l'API du profil, sur un serveur local avec une base neuve.
- Ordre des chapitres : Fondations, Budget validé par la banque, Courtier, Ciblage et chasse, Offre et négociation.
- Dates affichées conformes :
  - accord de principe à J+21 ;
  - mandat à J+28 ;
  - étude à J+35.
- Courrier du mandat : la durée court jusqu'à l'acceptation de l'offre de prêt calculée (12 juin 2027 pour une signature le 6 juillet 2027).
- Le bouton « Taux d'usure du trimestre » envoie l'adresse du 4e trimestre 2026 au serveur.
- Étape cochée, enregistrée (HTTP 200) et retrouvée après rechargement.
- Accessibilité WCAG 2.2 AA (axe-core), thèmes clair et sombre, étapes dépliées : aucun défaut.
- Impression : courriers masqués. Fenêtre de 800 px : lisible, sans défilement horizontal.
- Aucune erreur JavaScript.

Limite constatée, hors du champ de cet audit : sous 500 px de large (taille d'un téléphone), la barre latérale occupe l'essentiel de l'écran. L'application est conçue pour une fenêtre de bureau.

## 5. Limite connue

Un courrier déjà modifié par l'utilisateur garde son texte. Un mandat rédigé avec l'ancien « [3] mois » le conserve donc. « Revenir à l'exemple » reprend le texte corrigé.

## 6. Tests ajoutés

JavaScript, 6 tests dans `scripts/tests/roadmap.test.mjs` :
- ordre en mode courtier : accord de principe, puis mandat, puis étude ; textes et date clé alignés ;
- durée du mandat couvrant le calendrier, vérification au dépôt, guide du courtier aligné ;
- une seule attestation par offre, aucune banque sollicitée deux fois, relances et changement de banque adaptés ;
- lien d'usure du trimestre, rétractation et restitution du dépôt de réservation, consignation à la livraison ;
- avertissement « mandat de 3 mois » affiché seulement s'il est vrai pour les dates de l'utilisateur ;
- les 240 combinaisons de la section 1 : étapes dans leur chapitre, identifiants uniques, enchaînements respectés. Vu en échec sur l'ancien code (« rdv-banque (2026-12-22) avant courtier-mandat (2026-12-22) »).

Résultats :
- Suite Node complète : 170 tests sur 170, accessibilité comprise.
- Tests Rust du workspace (`cargo test --workspace --locked`) : 154 tests sur 154.
