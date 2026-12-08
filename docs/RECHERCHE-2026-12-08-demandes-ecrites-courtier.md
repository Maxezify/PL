# Demandes écrites et mode courtier (v0.9.0) — recherche du 08/12/2026

Demande : « Dans la feuille de route, pour chaque demande à faire par écrit, une zone de texte avec un exemple de demande. Et un mode courtier, expliqué en détail (déroulement, choix du courtier, services possibles, ce que ça vaut), avec tous les onglets mis à jour en fonction. Être rigoureux. »

## 1. Demandes écrites dans la feuille de route

Chaque étape dont l'action principale est un écrit propose maintenant un courrier type. Il est rempli avec les données du profil, de la piste choisie, du plan de financement et des dates de la feuille de route.

- Pour chaque courrier : un titre, le destinataire et le mode d'envoi (e-mail, courrier ou lettre recommandée avec avis de réception). Le texte est dans une zone modifiable, avec deux boutons :
  - « Copier le texte » : le message indique combien de passages `[entre crochets]` il reste à compléter ;
  - « Revenir à l'exemple ».
- Seules les versions modifiées sont enregistrées, dans `steps[étape].letters[courrier]` de `/api/roadmap`. Un courrier que vous ne touchez pas continue donc de suivre vos chiffres quand le profil change.
- Le serveur valide ces versions :
  - au plus 8 courriers par étape et 8 000 caractères par courrier ;
  - identifiants en `[a-z0-9-]` ;
  - caractères de contrôle et caractères d'inversion du sens d'écriture refusés.
  - Une ancienne sauvegarde sans ce champ s'importe sans changement.
- 25 courriers sans courtier, 31 en mode courtier :

| Étape | Courrier | Destinataire |
|---|---|---|
| Rendez-vous banque | Demande d'accord de principe écrit | votre banque |
| Attestation de financement | Demande d'attestation, rééditable au montant de chaque offre | votre banque |
| Programmes neufs | Questions TVA 5,5 %, lots, livraison, garantie d'achèvement | promoteur |
| Programmes BRS | Inscription auprès d'un organisme de foncier solidaire | OFS ou mairie |
| Documents de copropriété | PV d'AG, charges, fiche synthétique, plan de travaux, fonds de travaux | agence ou vendeur |
| Négocier sur des faits | Éléments écrits (DVF, travaux, copropriété, DPE) | agent ou vendeur |
| Offre écrite | Offre d'achat avec condition de prêt, sans somme versée | vendeur |
| Choix du lot | Demande de proposition écrite (frais de notaire, parking, intérêts intercalaires) | promoteur |
| Notaire | Demande d'assistance et points à prévoir | votre notaire |
| Conditions suspensives | Clauses de l'avant-contrat (montant, durée, taux maximal, délai de 60 jours, séquestre) | votre notaire |
| Contrat de réservation | Pièces et clauses (échéancier 35/70/95 %, dépôt de 5 % ou 2 %, pénalités) | promoteur |
| Dossier de prêt | Demande de prêt conforme à la clause, avec accusé de réception daté | chaque banque |
| Dossier de prêt (courtier) | Remise du dossier et de l'avant-contrat, liste des banques, chaque proposition écrite | courtier |
| Action Logement | Pièce établie par l'employeur, si le dossier en ligne en demande une (corrigé en v0.9.2 : le site d'Action Logement ne liste pas d'« attestation employeur ») | ressources humaines |
| Mise en concurrence | Demande de proposition écrite ou de fiche standardisée (FISE) | banque concurrente |
| Mise en concurrence (courtier) | Suivi : banques sollicitées, propositions et refus | courtier |
| Délégation d'assurance | Demande d'acceptation avant l'offre : refus motivé (L313-30), ni taux ni frais en contrepartie (L313-32) ; 10 jours ouvrés seulement une fois l'offre émise (L313-31, corrigé en v0.9.2) | banque retenue |
| Changer de banque | Demande d'alignement, accord écrit, information du notaire, d'Action Logement, délégation, refus de l'ancienne offre | banques, notaire, Action Logement |
| Offre de prêt | Information du notaire ; demande d'avenant de prolongation de la condition | notaire |
| Préparer la signature | Projet d'acte, décompte, coordonnées bancaires vérifiées par téléphone | notaire |
| Honoraires du courtier | Réponse à une demande de paiement avant le versement des fonds (L519-6) | courtier |
| Livraison VEFA | Défauts apparents dénoncés dans le mois (art. 1642-1 du Code civil), en LRAR conseillée | promoteur |
| Revue annuelle | Substitution d'assurance (art. L313-30 à L313-32, réponse sous 10 jours ouvrés), en LRAR conseillée | banque |
| Courtier (chapitre dédié) | Questions écrites avant mandat ; clauses du mandat ; étude et attestation | courtiers |

Choix de prudence dans les textes :

- L'offre d'achat ne cite ni votre budget ni votre prêt maximal. Le montant du prêt y est un passage à compléter : prix offert + frais − apport.
- La demande à une banque concurrente ne cite un PTZ ou un prêt Action Logement que si le plan en contient.
- Le refus d'une offre de prêt est neutre et n'invoque aucun texte.
- Le courrier au notaire avant la signature demande de vérifier par téléphone les coordonnées bancaires reçues : c'est une protection contre la fraude au virement.

## 2. Mode courtier

### Règles retenues et sources

| Règle | Où elle s'applique | Source |
|---|---|---|
| Le courtier est un intermédiaire en opérations de banque (IOBSP). Il est immatriculé au registre ORIAS, contrôlé par l'ACPR et agit en vertu d'un mandat. | guide, étape « Vérifier l'ORIAS » | [Banque de France, fiche 221, § 11](https://www.banque-france.fr/system/files/2024-04/823415%20Fiche-221.pdf) |
| Les frais et la rémunération du courtier sont convenus par écrit avant tout travail sur le dossier (art. R519-26 CMF, voir l'audit du 08/12/2026 ; la formule « le mandat est un écrit obligatoire » des premières versions a été corrigée). Les honoraires sont « autour de 1 % du montant emprunté », ou un forfait chez certains courtiers (exemple : 3 000 € pour 300 000 €). | guide ; estimation des barèmes | [Caisse d'Épargne — Courtier en prêt immobilier](https://www.caisse-epargne.fr/emprunter/credit-immobilier/courtier-pret-immobilier/) |
| La rémunération du courtier fait partie du montant total à financer. | moteur : coût du projet | [Service-public.fr F16123](https://www.service-public.gouv.fr/particuliers/vosdroits/F16123) |
| Les honoraires de courtier entrent dans le TAEG (« frais payés ou dus à des intermédiaires »). | moteur : TAEG et contrôle d'usure | [Service-public.fr F2456](https://www.service-public.gouv.fr/particuliers/vosdroits/F2456) |
| Aucune somme ne peut être exigée avant le versement effectif des fonds prêtés. Exception : le conseil indépendant (art. L519-6-1), payé par l'emprunteur seul, jamais par un prêteur (Code de la consommation, art. L313-14 et L313-15). | guide, règles d'or, courrier « Honoraires » | [Code monétaire et financier, art. L519-6](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000022436309) (version du 20/11/2026, relue sur Légifrance lors de l'audit du 08/12/2026) et [L519-6-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032298066) |
| Une demande de prêt adressée à un courtier vaut demande de prêt pour la condition suspensive. | guide, courrier de dépôt (accusé de réception daté) | [ANIL — Cass. 3e civ., 12/02/2014](https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/jurisprudence/jurisprudence-2014/condition-suspensive-dobtention-dun-pret/depot-dune-demande-de-pret-dans-un-delai-de-dix-jours/demande-de-pret-aupres-dun-courtier/) |
| Avant tout travail sur le dossier, les frais et la rémunération du courtier sont convenus par écrit ou sur un support durable. Le courtier dit s'il est payé par le prêteur, et combien ou selon quel calcul (corrigé lors de l'audit : la première version disait « avant le contrat de crédit »). | guide (grille de choix), courrier « Questions » | [DGCCRF — Crédit immobilier](https://www.economie.gouv.fr/dgccrf/les-fiches-pratiques-et-les-faq/credit-immobilier-lisez-attentivement-les-documents-remis) (page lue via un moteur de recherche : voir § 4) ; [Code monétaire et financier, art. R519-26](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039324564) |

### Ce que fait le moteur

- Trois nouveaux champs dans le profil : `use_broker`, `broker_fees_eur` et `broker_fees_negotiated`. Par défaut, le mode courtier est désactivé, ce qui laisse les résultats strictement identiques à ceux de la v0.8.10.
- Les honoraires sont le montant du mandat s'il est saisi. Sinon, ils sont estimés selon les barèmes : 1 % du montant total emprunté, au moins 1 500 € et au plus 5 000 €. Ces valeurs sont modifiables dans l'onglet Barèmes. Ce sont des repères et non un tarif réglementé : elles ne viennent pas de la synchronisation des barèmes officiels.
- Ils s'ajoutent au coût du projet (prix + notaire + garantie + dossier + courtier). Ils sont financés comme les autres frais : par l'apport d'abord, puis par les prêts.
- Ils s'ajoutent aux frais du TAEG (global et prêt principal) et au contrôle d'usure. Par prudence, ils sont comptés en entier sur le prêt principal.
- Ils apparaissent dans :
  - les enveloppes, les plans de financement et la simulation VEFA (payés à l'acte) ;
  - le coût total du crédit ;
  - l'alerte « l'apport ne couvre pas les frais » ;
  - le motif « petit prêt » de l'usure, avec ses conseils.
- Une note est ajoutée à chaque enveloppe : montant du mandat ou estimation, et rappel de l'article L519-6.

### Choix de prudence

1. **Base de l'estimation.** L'estimation porte sur le montant total emprunté, PTZ et prêt Action Logement compris. Certains courtiers ne facturent que le prêt principal ; la question est posée dans le courrier « Questions avant mandat ». Compter le total ne peut que surestimer les honoraires.
2. **TAEG.** Les honoraires sont imputés en entier au prêt principal, puisque c'est le seul prêt dont le TAEG se compare au taux d'usure. Le contrôle est ainsi plus strict, jamais plus laxiste.
3. **Seuil de rentabilité.** Il est calculé ainsi : (honoraires ÷ intérêts gagnés par 0,10 point sur le prêt principal) × 0,10, arrondi au centième supérieur. La même formule sert dans la feuille de route et dans le guide, et un test le vérifie. Elle suppose que le prêt est gardé jusqu'au bout. Le comparateur de l'onglet Banques fait le calcul exact sur votre durée de détention, une fois les honoraires saisis dans l'offre du courtier.

### Onglets mis à jour

- **Crédit (profil, partie 5)** : case du mode courtier, montant du mandat, case « montant écrit ». En bas de l'onglet, le guide complet.
- **Barèmes** : pourcentage, minimum et maximum de l'estimation.
- **Vue d'ensemble** : chaque carte d'enveloppe indique les honoraires inclus.
- **Annonces** : la fiche d'une annonce affiche les honoraires dans le plan de financement (« inclus dans le TAEG »).
- **Achat sur plan (VEFA)** :
  - la ligne de financement et l'évènement de l'acte nomment les honoraires du courtier ;
  - la question d'aide sur l'ordre de déblocage les mentionne.
- **Banques** :
  - le guide complet, déplié quand le mode est actif ;
  - le modèle d'offre « courtier » reprend le montant du mandat ou l'estimation du moteur ;
  - la fiche « Courtier » de l'annuaire est complétée : statut, montant, rémunération par les banques, sources Caisse d'Épargne et ORIAS.
- **Feuille de route** :
  - chapitre « Courtier : choisir et mandater », avec 4 étapes et une introduction détaillée : coût, valeur, seuil ;
  - étape de vérification des honoraires avant la signature ;
  - variantes des étapes « Dossier de prêt » et « Mise en concurrence » ;
  - date clé « Mandat signé » et règle d'or L519-6 ;
  - coup audacieux « courtier » ;
  - ligne « Mode courtier » sous les chiffres.

Le guide se trouve dans `ui/broker.js` et comporte 7 parties :

1. ce qu'est un courtier, légalement ;
2. le déroulement en 9 étapes, de la recherche au paiement après le versement des fonds ;
3. une grille de choix en 9 points ;
4. un tableau des services : ce que fait le courtier, ce qui reste à votre charge ;
5. ce que ça coûte et ce que ça vaut, avec vos chiffres ;
6. les règles qui vous protègent ;
7. quand c'est utile et quand ce n'est pas la peine.

`www.orias.fr` est ajouté à la liste des sites officiels que l'application peut ouvrir (`/api/open-external`), pour l'étape « Vérifier l'immatriculation ORIAS ».

## 3. Vérifications

- Rust :
  - le domaine valide les nouveaux champs : honoraires de 0 à 20 000 €, minimum inférieur ou égal au maximum, courriers ;
  - tests de la règle d'honoraires, des enveloppes, du TAEG et de l'apport ;
  - l'invariant « besoins = ressources » de la grille d'enveloppes inclut les honoraires ;
  - la VEFA paie chaque euro exactement une fois, aussi en mode courtier, et l'acte nomme les honoraires ;
  - la sauvegarde puis la restauration conserve un courrier modifié.
- Node :
  - `scripts/tests/broker.test.mjs` : estimation identique au moteur Rust, seuil de rentabilité exact, guide sourcé, liens autorisés, échappement, aucun gestionnaire en ligne ;
  - `roadmap.test.mjs` : chaque étape qui demande un écrit a son courrier, sans valeur vide, sous les limites du serveur, sans plafond révélé au vendeur ; version modifiée restituée ; rendu accessible ; chapitre courtier ;
  - `banks.test.mjs` : modèle d'offre « courtier ».
- Navigateur, avec le vrai serveur :
  - un courrier est copié, modifié, enregistré, rechargé puis réinitialisé ;
  - le mode courtier est activé puis vérifié dans tous les onglets, avec le montant du mandat repris partout ;
  - axe-core ne signale aucun défaut sur le guide et sur les courriers ouverts.

## 4. Ce qui n'a pas pu être lu directement

Ces sites refusent l'accès automatisé ou ne sont pas autorisés par le réseau de développement : `orias.fr`, `acpr.banque-france.fr`, `legifrance.gouv.fr` (403) et `economie.gouv.fr` (403). Aucun contournement n'a été tenté.

- **Article L519-6 du Code monétaire et financier** : relu sur Légifrance lors de l'audit du mode courtier du 08/12/2026 (voir [`AUDIT-2026-12-08-courtier.md`](AUDIT-2026-12-08-courtier.md)). La version en vigueur depuis le 20/11/2026 garde l'interdiction ; l'exception est à l'article L519-6-1.
- **Fiche DGCCRF** : le contenu (accord écrit sur les frais, information sur la rémunération versée par le prêteur) a été lu dans l'extrait du moteur de recherche. Il est présenté comme tel dans le code.
- **Honoraires** : il n'existe pas de barème officiel. Les 1 % viennent d'une page de banque (Caisse d'Épargne). Le minimum (1 500 €) et le maximum (5 000 €) sont des bornes de prudence, modifiables et présentées comme des estimations à remplacer par le montant du mandat.
