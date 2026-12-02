# Audit Maxence-Immo v0.7.0 — 02/12/2026 : partie banque et feuille de route

Quatrième passe, après l'audit de la v0.6.0 du même jour (`AUDIT-2026-12-02.md`). Demande : un audit très complet de la partie banque, le plus d'informations possible sur les autres banques pour une comparaison exacte, le cas « changer de banque » dans la feuille de route, des chapitres plus expliqués, et des règles toutes vérifiées.

**Règle suivie.** Chaque chiffre et chaque règle affichés viennent d'une source officielle consultée le 02/12/2026 : grille tarifaire ou page produit de la banque, service-public.fr, ANIL, Banque de France, Crédit Logement. Ce qui n'a pas pu être vérifié a été retiré, ou est signalé comme « à demander ». Les sources sont cliquables dans l'application, et le serveur n'ouvre que les domaines de cette liste.

## Méthode

| Contrôle | Portée | Résultat |
|---|---|---|
| Tests Rust | 91 tests (5 nouveaux) | tous verts |
| Tests JavaScript | 46 tests : onglet Banques réécrit (10), 10 nouveaux pour la feuille de route | tous verts |
| Relecture intégrale du texte généré | feuille de route complète (8 chapitres, 38 étapes), dates clés, règles d'or, coups audacieux, avec et sans changement de banque | 7 défauts d'affichage trouvés (B11), corrigés |
| Contrôle croisé des sources | chaque lien de l'annuaire et de la feuille de route doit être en https et autorisé par le serveur | testé automatiquement |
| Parcours navigateur (Playwright) | 9 onglets ; comparateur complet ; feuille de route avant puis après un verdict « Changer » ; bouton vers l'onglet Banques ; thème sombre ; mobile à 390 px | 0 erreur JavaScript, 0 « undefined » ou « NaN », 0 débordement |
| Analyse statique | `cargo clippy --workspace --all-targets -- -D warnings` et `cargo fmt --check` | 0 avertissement |

## Défauts trouvés et corrigés

### B1 · Élevée — Frais de dossier La Banque Postale forfaitaires (1 000 €)

**Constat.** Le profil comptait 1 000 € de frais de dossier quel que soit le prêt. La grille officielle de La Banque Postale (tarifs 2026 et 2027) prévoit **1 % du prêt amortissable, avec un minimum de 500 €, et aucun frais sur le PTZ**. Exemples :

- prêt principal de 160 000 € : 1 600 € réels, soit 600 € oubliés dans l'apport à prévoir et dans le TAEG ;
- prêt de 40 000 € : 500 € réels, soit 500 € comptés en trop.

L'erreur faussait aussi l'offre de référence du comparateur, donc son verdict.

**Correction.**
- La grille est dans les barèmes (1 %, minimum 500 €), modifiable et synchronisée, et ne s'applique qu'au prêt principal.
- Un montant négocié n'est retenu que si la case « J'ai un montant écrit » est cochée dans le profil.
- Effet de bord attendu : sur un très petit prêt (cas limite du test d'usure), le TAEG passe de 10,13 % à 6,45 %, car le minimum tombe de 1 000 € à 500 €. Ce prêt reste au-dessus de l'usure.

Tests : la grille, le montant négocié, le PTZ exclu, l'application au seul prêt principal.

### B2 · Élevée — Fiche « domiciliation des revenus » juridiquement inexacte

**Constat.** La fiche disait qu'une banque « peut exiger » la domiciliation des revenus, et citait une décision du Conseil d'État introuvable sur ce sujet.

**Correction.**
- Depuis la loi PACTE (24/05/2019), la banque ne peut ni imposer la domiciliation, ni pénaliser l'emprunteur qui la refuse.
- Elle peut la proposer contre un avantage individualisé, écrit dans l'offre, pour 10 ans au plus ; les frais du compte entrent alors dans le TAEG.

Sources : service-public.fr (F16123), ANIL, Banque de France.

### B3 · Moyenne — Indemnités de remboursement anticipé : exonération mal décrite

**Constat.** « Aucune indemnité si vous vendez après une mutation professionnelle » : formulation trop étroite.

**Correction.** Aucune indemnité si la vente suit un changement de lieu de travail, une cessation forcée d'activité ou un décès, de l'emprunteur ou de son conjoint. Ajout de deux règles :
- un remboursement partiel inférieur à 10 % du montant initial peut être refusé, sauf s'il solde le prêt ;
- les indemnités sont plafonnées à 6 mois d'intérêts au taux moyen du prêt et à 3 % du capital restant dû.

Source : service-public.fr (F1669).

### B4 · Moyenne — Fiche La Banque Postale fondée sur un site de courtage

**Constat.** « Taux privilégiés pour les moins de 36 ans », « financement jusqu'à 110 % », « endettement sous 33 % » (source : Pretto). Aucune de ces affirmations ne figure sur les pages de La Banque Postale, et 33 % contredit la règle de 35 % du Haut Conseil de stabilité financière.

**Correction.** La fiche ne reprend que la page produit et les tarifs officiels :
- durée de 24 à 300 mois ;
- modulation sans frais, au moins 12 mois entre deux modulations ;
- frais de dossier, renégociation (1,5 % du capital restant dû, de 600 à 2 500 €), avenant, transfert ;
- substitution d'assurance non facturée.

### B5 · Moyenne — Date de fin inventée pour le PTZ+X de la Banque Populaire

**Constat.** L'application annonçait le PTZ+X « jusqu'au 31/12/2026 », dans l'onglet Banques comme dans la feuille de route. Aucune date de fin n'est publiée. Seule l'offre Primo Jeunes de la Caisse d'Épargne Île-de-France est annoncée jusqu'au 31/12/2026.

**Correction.** Les deux offres sont distinguées. Un test interdit le retour de cette date pour la Banque Populaire.

### B6 · Faible — Restitution Crédit Logement « de 60 à 80 % » sans source

Remplacé par le dernier taux appliqué publié par Crédit Logement, 70,38 %, variable et sans engagement. L'application garde 65 % par prudence. La restitution a lieu même après un remboursement anticipé.

### B7 · Faible — Sources secondaires

Pretto, Meilleurtaux, Selectra, Magnolia et FrenchWeb sont remplacés par les sources officielles. Un test vérifie qu'elles ne reviennent pas, et que chaque lien affiché est ouvrable par le serveur.

### B8 · Moyenne — Dépôt de garantie en VEFA rattaché à la mauvaise date

**Constat.** La feuille de route plafonnait le dépôt « si la livraison est prévue dans l'année ». La règle dépend de la date de **signature de l'acte de vente** : au plus 5 % s'il est signé dans l'année, 2 % entre 1 et 2 ans, rien au-delà (service-public.fr, F2963).

**Correction.** Ajout de trois règles :
- le dépôt va sur un compte spécial au nom de l'acheteur ;
- il est restitué sans retenue si le prêt est refusé, si le prix dépasse de plus de 5 % le prix prévisionnel révisé, ou si le logement perd plus de 10 % de sa valeur ;
- la restitution intervient dans les 3 mois de la demande.

### B9 · Moyenne — « Déposer le dossier de prêt sous 10 jours » présenté comme une obligation

La Cour de cassation (3e chambre civile, 12/02/2014) juge qu'une telle clause ajoute aux exigences légales, et qu'une demande faite par un courtier vaut demande de prêt (ANIL). L'étape s'intitule désormais « Déposer le dossier de prêt complet, vite et avec preuve » et explique pourquoi la preuve compte.

### B10 · Faible — Règles d'or incomplètes

- La règle « le dépôt de garantie va chez le notaire » ignorait le neuf, où il va sur un compte spécial au nom de l'acheteur.
- Ajouts :
  - une offre d'achat accompagnée d'un versement est nulle (article 1589-1 du Code civil) ;
  - rien n'est dû à un courtier avant l'obtention du prêt (article L519-6 du Code monétaire et financier) ;
  - ne pas fermer son ancien compte avant le dernier prélèvement.

### B11 · Faible — Défauts d'affichage trouvés à la relecture

1. « Virement automatique d'au moins 0 € » quand le futur logement coûte moins que le loyer actuel.
2. « Votre plan en intègre 0 € » pour Action Logement quand seule la piste parallèle en contient.
3. Montage envoyé à une nouvelle banque mélangeant le prêt de la piste principale avec le PTZ de la piste parallèle.
4. Tirets « — » à la place des surfaces quand les gares ne sont pas encore calculées.
5. « Ne peut plus être loué depuis 2028 (F) » : un futur conjugué au passé.
6. Montants coupés en fin de ligne (« 2 » / « 500 € ») : les textes ont désormais une espace insécable dans les milliers et entre un nombre et son unité.
7. Les montants calculés par le moteur Rust utilisaient l'espace fine U+202F, absente de certaines polices. Ils sont convertis à l'affichage dans toute l'interface. Les notes saisies ne sont jamais modifiées.

## Onglet Banques : ce qui a été ajouté

- **Annuaire de 9 entrées.** Chacune donne ce que la banque publie, les questions à lui poser, ses sources officielles et un niveau de confiance (« grille officielle » ou « partiel »). Entrées :
  - La Banque Postale ;
  - Caisse d'Épargne Île-de-France ;
  - Banque Populaire et CASDEN ;
  - LCL ;
  - CIC ;
  - Société Générale ;
  - Crédit Agricole d'Île-de-France ;
  - banques en ligne ;
  - courtier.
- **Modèles d'offres par banque**, préremplis avec leurs règles publiques. Exemples :
  - Primo Jeunes plafonné à 20 000 € et à 10 % du financement, caution CEGC à 1,25 % ;
  - PTZ+X plafonné au PTZ et à 25 000 € ;
  - grilles LCL (1 %, minimum 850 €) et CIC (1 %, minimum 400 €) ;
  - contre-offre de La Banque Postale.
- **Garantie et souplesse.** Chaque offre enregistre sa garantie (Crédit Logement, Initio, CEGC, CAMCA, hypothèque…) et trois clauses : modulation, report d'échéances, transfert. La colonne « Souplesse » compte les clauses obtenues. Le verdict signale celles que l'on perdrait en changeant de banque, ou qui restent à vérifier.
- **Dix fiches de repères sourcées** :
  - délais de l'offre : 30 jours de maintien, acceptation au 11e jour, caducité à 4 mois, prêts liés ;
  - FISE et TAEG ;
  - garantie nette ;
  - frais publiés ;
  - assurance (loi Lemoine) ;
  - indemnités de remboursement anticipé ;
  - mobilité bancaire : 22 jours ouvrés, livrets exclus ;
  - taux du marché ;
  - la domiciliation et les prêts jeunes, déjà décrits plus haut.
- **Huit questions** à poser à chaque banque, avec une réponse écrite à l'appui.
- Les offres enregistrées avant la v0.7 se chargent sans erreur : les nouvelles clauses valent « à vérifier ».

## Feuille de route : ce qui a été ajouté

- **Chapitre « Changer de banque ? »**, entre le financement et la recherche du bien. Il lit le verdict de l'onglet Banques :
  - **Trancher** : verdict, seuil, souplesse, règle « négocier d'abord ».
  - **Faire s'aligner La Banque Postale** : le taux exact à obtenir, ce qui se négocie, et le coût de la renégociation après signature.
  - **Six étapes de changement** :
    1. accord écrit de la nouvelle banque, avec la garantie à vérifier ;
    2. notaire et condition de prêt « auprès de tout établissement de crédit » ;
    3. reprise du PTZ et du prêt Action Logement (convention avec l'État, aucune banque n'est obligée d'accorder le PTZ) ;
    4. nouvelle validation de l'assurance déléguée ;
    5. contrôle et acceptation de l'offre (refuser l'ancienne ne coûte aucun frais d'étude) ;
    6. organisation des comptes : domiciliation, mobilité, clôture.

  Ces six étapes sont **facultatives** tant que le verdict n'est pas « Changer » : elles ne comptent ni dans l'avancement ni dans les retards. Elles deviennent datées et obligatoires dès que le comparateur conclut au changement. Le verdict est relu à chaque ouverture de la feuille de route.
- **Explications** : chaque chapitre a une introduction (pourquoi cette phase, ce qui se joue), et chaque étape un bloc « Pour comprendre » (les règles, les ordres de grandeur, les sources). Des boutons ouvrent directement l'onglet concerné (Banques, Crédit, Annonces, Rechercher).
- **Nouvelles dates clés** :
  - 31/12/2026 : fin annoncée des offres « premier achat » de la Caisse d'Épargne et du Crédit Agricole d'Île-de-France ;
  - 01/01/2027 : grilles tarifaires 2027 ;
  - si le comparateur le justifie : rendez-vous de négociation, puis accord de la nouvelle banque.

## Ce qui n'a pas pu être vérifié

- **Société Générale** : la grille consultée ne publie pas de frais de dossier pour le prêt immobilier ; ils sont « à demander ».
- **Crédit Agricole d'Île-de-France** : aucune grille de frais à jour trouvée. L'ancienne valeur (0,5 %, minimum 500 €) a été retirée.
- **BNP Paribas** : site indisponible pour une consultation automatique (erreur 503).
- **Légifrance et economie.gouv.fr** refusent les accès automatisés. Les articles de loi sont cités d'après service-public.fr et l'ANIL, qui les reprennent.
- **Primo Jeunes** : la page dit « jusqu'au 31/12/2026 » sans préciser s'il s'agit de la demande ou de l'offre. La feuille de route demande de le faire préciser par écrit.
- **Taux** : aucune banque ne publie de taux. Seule une offre écrite permet de comparer, et c'est elle que l'application demande de saisir.

## Sources officielles consultées le 02/12/2026

- La Banque Postale : [prêt habitat à taux fixe](https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-habitat-taux-fixe.html), [tarifs 2026](https://www.labanquepostale.fr/content/dam/lbp/documents/tarifs/2026/tarifs-particuliers-2026.pdf), [tarifs 2027](https://www.labanquepostale.fr/content/dam/lbp/documents/tarifs/2027/tarifs-particuliers-2027.pdf)
- [Caisse d'Épargne Île-de-France — offres jeunes](https://www.caisse-epargne.fr/ile-de-france/aidons-les-jeunes-a-devenir-proprietaire/) · [Banque Populaire — PTZ+X](https://www.banquepopulaire.fr/conseils/nouveau-dispositif-ptz-primo-accedants/) · [CASDEN](https://www.casden.fr/produits/pret-immobilier-a-taux-zero/)
- [LCL — tarifs](https://www.lcl.fr/tarifs) · [CIC — tarifs au 01/01/2026](https://www.cic.fr/telechargements/tarifs/Tarifs_CIC_Particuliers.pdf) · [Société Générale — tarifs au 01/04/2026](https://particuliers.sg.fr/static/Particuliers/Medias/Home/Tous-nos-tarifs/evolution-tarifs-particuliers-04-2026.pdf) · [Crédit Agricole d'Île-de-France](https://www.ca-paris.fr/particuliers/pret-immobilier.html)
- Crédit Logement : [banques partenaires](https://www.creditlogement.fr/particuliers/banques-partenaires/), [restitution](https://www.creditlogement.fr/particuliers/restitution/), [Initio](https://www.creditlogement.fr/particuliers/tarification-initio/)
- service-public.fr : [crédit immobilier (F16123)](https://www.service-public.gouv.fr/particuliers/vosdroits/F16123), [remboursement anticipé (F1669)](https://www.service-public.gouv.fr/particuliers/vosdroits/F1669), [mobilité bancaire (F33881)](https://www.service-public.gouv.fr/particuliers/vosdroits/F33881), [VEFA (F2963)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2963), [PTZ (F10871)](https://www.service-public.gouv.fr/particuliers/vosdroits/F10871)
- ANIL : [contrat de crédit immobilier](https://www.anil.org/votre-besoin/acheter/financement/contrat-de-credit-immobilier/), [loi PACTE](https://www.anil.org/aj-loi-pacte/), [dépôt de la demande de prêt et courtier (Cass. 3e civ. 12/02/2014)](https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/jurisprudence/jurisprudence-2014/condition-suspensive-dobtention-dun-pret/depot-dune-demande-de-pret-dans-un-delai-de-dix-jours/demande-de-pret-aupres-dun-courtier/)
- [Banque de France — crédit immobilier](https://www.banque-france.fr/)
