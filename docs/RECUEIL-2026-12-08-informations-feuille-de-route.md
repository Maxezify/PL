# Recueil des informations dans la feuille de route (v0.10.1)

Date : 08/12/2026. Mise à jour v0.10.1 après l’audit du recueil ([AUDIT-2026-12-08-recueil.md](AUDIT-2026-12-08-recueil.md)).

## Le principe

Deux sortes d’informations, deux endroits :

- **Vos informations de base** se saisissent dans l’onglet **Crédit & Dossier LBP** : identité, revenus, impôt, épargne, crédits en cours, loyer, foyer, âge, revenu fiscal de référence, premier achat, durée visée, critères de recherche, mode courtier. Elles ne viennent de personne d’autre que vous.
- **Les réponses que vous recevrez** (e-mails, courriers, rendez-vous : banque, Action Logement, courtier, notaire, promoteur) se notent dans la **Feuille de route**, dans l’étape où la réponse arrive. Chaque étape concernée a un bloc « Informations reçues », placé juste après le courrier type et avant vos notes.

Chaque information notée est ensuite reprise **en lecture seule** dans l’onglet Crédit :

1. Un panneau « Informations recueillies dans la feuille de route », en haut de l’onglet, liste les informations reçues et celles encore attendues, groupées par interlocuteur, avec l’étape où les saisir et un bouton qui y mène.
2. Quand une information remplace une hypothèse du simulateur (le taux de votre accord de principe remplace le taux supposé, par exemple), le champ concerné prend la valeur reçue, devient non modifiable et porte la mention « Reçu », avec l’information et l’étape d’origine. Les budgets, les gares et les annonces sont recalculés avec la valeur reçue.
3. Effacer l’information dans la feuille de route (vider le champ) rend le champ de nouveau modifiable ; il garde la dernière valeur reçue.

Le serveur applique les mêmes règles : un champ verrouillé ne peut pas être modifié par l’onglet Crédit, ni par le simulateur d’achat sur plan, ni par l’import d’une sauvegarde incohérente.

## Où se saisit chaque information

### Votre banque : accord de principe, attestation et négociation

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Date de l’accord de principe écrit | « Rendez-vous La Banque Postale : accord de principe écrit » | — |
| Montant maximal financé, tous prêts compris | « Rendez-vous La Banque Postale : accord de principe écrit » | — |
| Durée retenue | « Rendez-vous La Banque Postale : accord de principe écrit » | — |
| Taux nominal indicatif, hors assurance | « Rendez-vous La Banque Postale : accord de principe écrit » | Taux nominal LBP |
| TAEG indicatif | « Rendez-vous La Banque Postale : accord de principe écrit » | — |
| Taux annuel de l’assurance groupe | « Rendez-vous La Banque Postale : accord de principe écrit » | Assurance groupe CNP |
| Mensualité annoncée, assurance comprise | « Rendez-vous La Banque Postale : accord de principe écrit » | — |
| Frais de dossier écrits | « Rendez-vous La Banque Postale : accord de principe écrit » | Frais de dossier LBP ; J’ai un montant écrit de frais de dossier |
| Garantie proposée | « Rendez-vous La Banque Postale : accord de principe écrit » | Garantie |
| Date de l’attestation de financement | « Obtenir une attestation de financement » | — |
| Prix d’achat attesté | « Obtenir une attestation de financement » | — |
| Taux nominal obtenu après négociation, hors assurance | « Faire s’aligner La Banque Postale avec l’offre écrite » | Taux nominal LBP (jusqu’à l’offre de prêt de votre banque de référence) |

### Action Logement

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Résultat du test d’éligibilité | « Vérifier votre droit au prêt Action Logement avant de compter dessus » | Salarié privé (entreprise ≥ 10 salariés) |
| Dépôt de la demande en ligne | « Déposer la demande de prêt Action Logement avec l’avant-contrat » | — |
| Montant accordé par Action Logement | « Déposer la demande de prêt Action Logement avec l’avant-contrat » | Montant du prêt Action Logement retenu dans les budgets (pistes neuf et BRS ; rien si le test noté dit « Non éligible ») |
| Date de l’accord écrit d’Action Logement | « Déposer la demande de prêt Action Logement avec l’avant-contrat » | — |

### Courtier

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Courtier retenu (nom, société) | « Vérifier l’immatriculation ORIAS du courtier retenu » | — |
| Numéro d’immatriculation ORIAS | « Vérifier l’immatriculation ORIAS du courtier retenu » | — |
| Signature du mandat | « Signer un mandat de courtage clair et chiffré » | — |
| Fin du mandat écrite au contrat | « Signer un mandat de courtage clair et chiffré » | — |
| Honoraires écrits au mandat | « Signer un mandat de courtage clair et chiffré » | Honoraires de votre mandat ; J’ai le montant écrit de mon mandat |
| Capacité d’emprunt étudiée par le courtier | « Faire chiffrer votre budget par le courtier et le confronter à votre banque » | — |
| Taux nominal indiqué par le courtier | « Faire chiffrer votre budget par le courtier et le confronter à votre banque » | — |
| Montant facturé par le courtier | « Régler les honoraires du courtier après le versement des fonds » | — |
| Date de la facture du courtier | « Régler les honoraires du courtier après le versement des fonds » | — |

### Le bien et l’offre d’achat

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Adresse du bien (ou programme et lot) | « Faire une offre d’achat écrite et encadrée » ou « Choisir le lot et négocier avec le promoteur » | — |
| Prix convenu avec le vendeur | « Faire une offre d’achat écrite et encadrée » | — |
| Date d’acceptation de l’offre d’achat | « Faire une offre d’achat écrite et encadrée » | — |
| Prix TTC du lot, parking compris | « Choisir le lot et négocier avec le promoteur » | Prix TTC (simulateur Achat sur plan) |
| Taux de TVA du lot | « Choisir le lot et négocier avec le promoteur » | TVA à 5,5 % (simulateur Achat sur plan) |
| Mois prévu pour l’acte de vente | « Choisir le lot et négocier avec le promoteur » | Acte chez le notaire (simulateur Achat sur plan) |
| Mois de livraison prévu au contrat | « Choisir le lot et négocier avec le promoteur » | Livraison prévue au contrat (simulateur Achat sur plan) |

### Avant-contrat et notaire

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Votre notaire (nom, étude, ville) | « Choisir votre propre notaire » | — |
| Signature du compromis ou de la promesse | « Verrouiller les conditions suspensives » | — |
| Signature du contrat de réservation | « Contrat de réservation : les contrôles du neuf et du BRS » | Contrat de réservation (simulateur Achat sur plan) |
| Notification de l’avant-contrat : première présentation de la lettre (ou remise en main propre) | « Verrouiller les conditions suspensives » ou « Contrat de réservation : les contrôles du neuf et du BRS » | — |
| Date limite pour obtenir l’offre de prêt | « Verrouiller les conditions suspensives », « Contrat de réservation : les contrôles du neuf et du BRS » ou « Contrôler l’offre de prêt ligne par ligne » (avenant de prolongation) | — |
| Montant maximal des prêts écrit dans la clause | « Verrouiller les conditions suspensives » ou « Contrat de réservation : les contrôles du neuf et du BRS » | — |
| Taux nominal maximal écrit dans la clause | « Verrouiller les conditions suspensives » ou « Contrat de réservation : les contrôles du neuf et du BRS » | — |
| Dépôt de garantie versé | « Verrouiller les conditions suspensives » ou « Contrat de réservation : les contrôles du neuf et du BRS » | — |

### Demandes de prêt et assurance

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Dépôt des demandes de prêt | « Déposer les demandes de prêt avec l’avant-contrat, vite et avec preuve » | — |
| Assureur retenu pour la délégation | « Faire valider une assurance emprunteur déléguée avant l’offre » | — |
| Taux annuel de l’assurance déléguée | « Faire valider une assurance emprunteur déléguée avant l’offre » | Délégation Loi Lemoine ; et Assurance groupe CNP, une fois la délégation acceptée par écrit |
| Acceptation écrite de la délégation par la banque | « Faire valider une assurance emprunteur déléguée avant l’offre » | — |

### Offre de prêt et signature

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Banque qui émet l’offre de prêt | « Contrôler l’offre de prêt ligne par ligne » | — |
| Réception de l’offre de prêt | « Contrôler l’offre de prêt ligne par ligne » | — |
| Montant total des prêts de l’offre | « Contrôler l’offre de prêt ligne par ligne » | — |
| Taux nominal de l’offre de prêt | « Contrôler l’offre de prêt ligne par ligne » | Taux nominal LBP (si l’offre vient de votre banque de référence) |
| TAEG de l’offre de prêt | « Contrôler l’offre de prêt ligne par ligne » | — |
| Envoi de votre acceptation de l’offre | « Contrôler l’offre de prêt ligne par ligne » | — |
| Somme à virer au notaire (décompte) | « Préparer la signature » | — |
| Date de signature de l’acte fixée par le notaire | « Préparer la signature » | — |

### Après l’achat (neuf et BRS)

| Information | Saisie à l’étape | Remplace dans l’onglet Crédit |
|---|---|---|
| Livraison : date du procès-verbal | « Livraison : noter toutes les réserves » | — |
| Achèvement des travaux | « Déclarer l’achèvement pour l’exonération de taxe foncière » | — |

Ordre de priorité quand plusieurs réponses portent sur le même champ :

- **Taux nominal** : taux de l’offre de prêt de votre banque de référence, sinon taux obtenu après négociation, sinon taux indicatif de l’accord de principe. L’offre d’une autre banque ne change pas l’onglet Crédit (qui décrit votre banque de référence) : elle se compare dans l’onglet Banques.
- **Assurance** : taux de l’assurance déléguée, dès que l’acceptation écrite de la banque est notée (c’est elle que vous paierez : mensualité, endettement, TAEG et usure). Sinon, taux de l’assurance groupe de l’accord de principe.

L’information recouverte le dit sous son champ (« … a pris le relais dans l’onglet Crédit »).

Une étape masquée avec vos réglages (piste ancien ou neuf, mode courtier, Action Logement) ne montre pas ses informations attendues. Une valeur déjà notée reste affichée dans l’onglet Crédit, avec ses alertes, et reste appliquée (ou notée, si elle ne remplace aucun champ) ; une mention le dit.

Dans le simulateur d’achat sur plan, une date reçue n’est jamais refusée à cause d’une hypothèse. Un mois supposé qui la contredit s’efface, puis se recalcule par défaut :
- acte avant la réservation, ou plus de 3 ans entre les deux ;
- livraison avant la réservation ;
- livraison avant l’acte, ou plus de 5 ans de chantier.

En revanche, une saisie dans le simulateur qui contredit une date reçue est refusée, avec le message.

## Ce que la valeur notée déclenche

Sous chaque champ, des notes calculées à partir de la valeur : échéances légales, écarts avec votre plan, champs remplacés. Les règles de droit utilisées :

| Information | Note | Texte |
|---|---|---|
| Réception de l’offre de prêt | Acceptation possible à partir du 11e jour ; offre maintenue au moins 30 jours | Code de la consommation, art. L313-34 |
| Acceptation de l’offre | Refusée si envoyée avant le 11e jour ; l’acte doit être signé dans les 4 mois, sinon l’offre est caduque, sauf délai plus long convenu par écrit avec la banque | Art. L313-34 et L313-36 |
| Notification de l’avant-contrat | Rétractation jusqu’au 10e jour après la première présentation de la lettre ; fin reportée au premier jour ouvrable si elle tombe un samedi, un dimanche ou un jour férié (fériés mobiles calculés) | Code de la construction et de l’habitation, art. L271-1 ; Code de procédure civile, art. 642 |
| TAEG (accord de principe, offre) | Au-dessus ou sous le seuil d’usure des barèmes, selon la durée (moins de 10 ans, 10 à moins de 20 ans, 20 ans et plus) | Code de la consommation, art. L314-6 ; seuils de la Banque de France |
| Dépôt de la demande Action Logement | Dossier complet au moins 30 jours ouvrés avant l’acte (date d’acte notée, sinon signature visée) | Action Logement, prêt accession |
| Date limite de la condition de prêt | Au moins un mois après la signature de l’avant-contrat ; compte à rebours tant que l’offre n’est pas reçue | Art. L313-41 |
| Taux et montant de l’offre | Hors des limites écrites dans la condition de prêt : vous pouvez refuser l’offre et invoquer la condition | Clause de l’avant-contrat |
| Acceptation de la délégation | Après l’émission de l’offre : offre modifiée dans les 10 jours ouvrés | Art. L313-31 |
| Dépôt de garantie de la réservation | Au plus 5 % du prix si l’acte est prévu dans l’année, 2 % dans les deux ans, rien au-delà ; au mois près, le cas limite est signalé sans alerte | Code de la construction et de l’habitation, art. R261-28 |
| Date de la facture du courtier | Rien n’est dû avant le versement effectif des fonds | Code monétaire et financier, art. L519-6 |
| Livraison | Défauts apparents à signaler dans le mois qui suit la remise des clés ; action en justice dans l’année qui suit (13 mois après la livraison, ou un an après la réception des travaux par le promoteur si elle a lieu plus d’un mois après la remise des clés) | Code civil, art. 1642-1 et 1648 |
| Achèvement des travaux | Déclaration H2 dans les 90 jours pour l’exonération temporaire de taxe foncière | Code général des impôts, art. 1406 |
| Date de l’attestation | Valable 3 mois aux yeux d’un vendeur | Usage (règle déjà appliquée par la feuille de route) |

Les écarts avec le plan :
- montant de l’accord inférieur au total à emprunter ;
- durée différente de celle du profil ;
- prix convenu au-dessus du budget ou du prix attesté ;
- taux négocié comparé au taux indicatif et au taux qui égale la meilleure offre concurrente ;
- montant Action Logement accordé contredit par le test « Non éligible » ou par la case « Salarié privé » décochée ;
- fin du mandat de courtage avant l’acceptation prévue de l’offre ;
- facture du courtier supérieure au mandat ;
- date d’acte différente de la signature visée, avec un bouton pour la reprendre comme date cible.

Les dates « + n mois » s’arrêtent au dernier jour du mois quand il le faut : 31 janvier + 1 mois donne le 28 ou 29 février.

## Saisie

- À la française : « 245 000 », « 245 000,50 € », « 3,15 % », « 05/01/2027 », « 06/2027 », « 12 345 678 » (ORIAS). Enregistrée sous une forme unique (montant à 2 décimales au plus, taux à 3 décimales au plus, date AAAA-MM-JJ entre 2024 et 2040).
- Dans un montant, le point sépare les milliers : « 245.000 » vaut 245 000 €. Un montant avec trois chiffres ou plus après la virgule (« 245,500 ») est refusé comme ambigu, avec un message.
- Une date ou un mois à moitié saisi (un segment effacé) n’est pas envoyé : un message « Date incomplète » s’affiche et la valeur enregistrée reste. Pour effacer l’information, videz entièrement le champ.
- Enregistrement dès que vous quittez le champ. Une saisie illisible affiche un message sous le champ et n’est pas envoyée. Une valeur que le serveur refuse (par exemple une livraison prévue avant l’acte dans le simulateur) est rétablie à la précédente, avec le message du serveur sous le champ.
- Le focus passe normalement au champ suivant (touche Tab) et y reste après l’enregistrement ; une saisie en cours dans ce champ n’est pas effacée par le recalcul.

## Impression

- La feuille de route imprimée (bouton d’impression ou Ctrl+P) contient le bloc « Informations reçues » de chaque étape, sans les aides à la saisie : les valeurs notées apparaissent, les champs vides restent à compléter à la main.
- Correction au passage : l’impression ne sortait qu’une page tronquée (la coquille de l’application garde une hauteur fixe à l’écran), et une impression lancée juste après un changement d’onglet pouvait sortir blanche (animation d’apparition figée à son début). Les 28 pages s’impriment désormais en entier.

## Technique

- Stockage : `RoadmapProgress.facts` (identifiant → valeur), dans la feuille de route ; les anciennes sauvegardes sans ce champ s’importent avec une liste vide.
- Catalogue : `COLLECTED_FACTS` (crates/domain/src/lib.rs) et `FACTS` (ui/roadmap.js), identiques ; un test compare les deux fichiers.
- Validation : `validate_fact_value` côté serveur, `parseFact` côté interface, mêmes règles.
- Application : `apply_to_profile` et `apply_to_vefa` remplacent les champs et renvoient la liste des verrous ; `apply_to_vefa_and_reconcile` efface en plus les mois supposés qu’une date reçue contredit. Le serveur calcule tout avec le profil effectif ; `PUT /api/roadmap` et l’import enregistrent aussi le profil et le simulateur avec les valeurs reçues (et recalculent les annonces si le profil change) ; `PUT /api/profile` et `PUT /api/vefa` imposent les valeurs reçues, et le simulateur refuse une saisie qui les contredit.
- Montant Action Logement accordé : `BorrowerProfile.action_logement_granted_eur` (absent des anciennes sauvegardes), qui remplace l’estimation du barème dans `compute_action_logement_max`.
- Jours fériés et jours ouvrés : `frenchHolidays`, `extendToWorkingDay`, `subtractWorkingDays` (ui/roadmap.js) ; seuil d’usure lu dans les barèmes chargés.

## Tests

- Rust : validation de chaque nature, priorité des taux (offre, négociation, accord) et de l’assurance (délégation acceptée), montant Action Logement accordé, verrous du profil et du simulateur dans l’ordre exact de l’interface, rapprochement des dates du simulateur, aller-retour de sauvegarde et import qui écrit les valeurs reçues, refus d’une valeur incohérente sans rien enregistrer.
- Node (`scripts/tests/collected.test.mjs`) : catalogue identique au serveur, saisie à la française (séparateur de milliers compris), verrous et relais, notes légales (dates de fin de mois, rétractation reportée, jours ouvrés, seuil d’usure), panneau sans aucun champ modifiable, valeur d’une étape masquée.
- Navigateur (`scripts/tests/ui.browser.test.mjs`) : saisie, focus, refus du serveur, verrouillage dans l’onglet Crédit et le simulateur, déverrouillage, accessibilité (axe-core) en thèmes clair et sombre.
