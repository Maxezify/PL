/*
 * Feuille de route Maxence-Immo — de la préparation du dossier à la remise des clés.
 *
 * Module sans dépendance : `buildRoadmap()` construit un modèle personnalisé (profil, enveloppes LBP, gares,
 * annonces, avancement) et `renderRoadmapHtml()` le transforme en HTML. Testé par scripts/tests/roadmap.test.mjs.
 *
 * Repères réglementaires (vérifiés le 02/12/2026 sur service-public.fr, anil.org et les grilles des banques) :
 *  - PTZ : offres de prêt émises jusqu'au 31/12/2027 (prolongation au 31/12/2030 votée par le Sénat le 24/11/2026 dans le
 *    projet de loi de finances 2027, non définitive au 07/12/2026) ; en zone A / A bis, neuf (VEFA) et BRS/PSLA uniquement
 *    (l'ancien avec travaux est réservé aux zones B2/C) ; ressources = max(RFR N-2, coût total / 9) ;
 *    résidence principale (8 mois par an) pendant 6 ans à compter du déblocage ; seuls les établissements
 *    ayant signé une convention avec l'État le distribuent, et aucun n'est obligé de l'accorder.
 *  - Éco-PTZ : jusqu'à 50 000 €, offres émises jusqu'au 31/12/2027, cumulable avec le prêt principal.
 *  - Prêt Action Logement : 1 % (hors assurance), jusqu'à 30 000 € en zone A, salariés du privé, sous conditions.
 *  - Offre de prêt : maintenue 30 jours au moins, acceptée au plus tôt le 11e jour (réflexion de 10 jours),
 *    caduque si la vente n'est pas conclue dans les 4 mois de l'acceptation ; refuser une offre ne coûte aucun
 *    frais d'étude ; refus d'un prêt d'au moins 10 % du capital = dégagement des autres prêts.
 *  - Avant-contrat : rétractation 10 jours ; condition suspensive de prêt d'au moins 1 mois à compter de la signature
 *    (60 jours conseillés ici) ; une clause imposant le dépôt de la demande sous 10 jours ajoute aux exigences
 *    légales (Cass. 3e civ. 12/02/2014).
 *  - Chronologie (vérifiée le 07/12/2026, ANIL « Les grandes étapes d'un achat immobilier », economie.gouv.fr) : avant
 *    la recherche, seulement l'accord de principe et l'attestation de financement, qui n'engagent pas la banque ; la
 *    demande de prêt se dépose avec l'avant-contrat, pièce obligatoire du dossier ; d'où mise en concurrence, prêt
 *    Action Logement (dossier avec l'avant-contrat) et délégation d'assurance pendant la condition suspensive. La
 *    fiche standardisée d'information sur l'assurance est remise dès la première simulation.
 *  - VEFA : dépôt de garantie ≤ 5 % si l'acte de vente est signé dans l'année, ≤ 2 % entre 1 et 2 ans, 0 au-delà,
 *    sur un compte spécial au nom de l'acheteur ; restitué notamment si le prêt est refusé, si le prix dépasse
 *    de plus de 5 % le prix prévisionnel révisé ou si la valeur baisse de plus de 10 % (sous 3 mois) ; appels de
 *    fonds plafonnés à 35 % (fondations), 70 % (hors d'eau), 95 % (achèvement), solde à la livraison.
 *  - Banque : domiciliation des revenus non imposable sans avantage individualisé écrit, 10 ans au plus ;
 *    mobilité bancaire gratuite en 22 jours ouvrés (livrets exclus) ; indemnités de remboursement anticipé
 *    ≤ 6 mois d'intérêts et ≤ 3 % du capital restant dû, non dues après une vente liée à un changement de lieu
 *    de travail, une cessation forcée d'activité ou un décès (de l'emprunteur ou de son conjoint).
 *  - Loi Lemoine : changement d'assurance emprunteur à tout moment ; pas de questionnaire de santé si la part
 *    assurée ≤ 200 000 € par personne et fin du prêt avant 60 ans ; réponse de la banque sous 10 jours ouvrés.
 *  - VEFA (vérifié le 03/12/2026, service-public.fr F39743, F2956, F1168, F59 ; ANIL « Acheter sur plan » et
 *    « Contrat de crédit immobilier ») : intérêts intercalaires dus dès le premier déblocage, jusqu'au début du
 *    remboursement ; solde de 5 % consignable en cas de réserves de conformité ; défauts apparents à notifier par
 *    LRAR dans le mois de la livraison, action contre le vendeur dans les 13 mois de la prise de possession ;
 *    pénalités de retard seulement avec une clause pénale ; préavis du locataire d'un mois en zone tendue si la
 *    lettre de congé le précise ; taxe foncière du neuf exonérée 2 ans (réduction possible par la commune).
 *  - Audit du 03/12/2026 (v0.8.1) : intérêts intercalaires hors TAEG (F16123) ; déclaration H2 du propriétaire sous
 *    90 jours en VEFA (F59, R1253) ; action pour vices apparents : 13 mois après la prise de possession ou 1 an après
 *    la réception si elle est plus tardive (F2956) ; déclaration hors délai : exonération limitée à la période restant
 *    à courir après le 31 décembre de l'année qui suit la déclaration (CGI art. 1406 II, BOFiP BOI-IF-TFB-10-60-20).
 *  - M15 Sud : mise en service visée à l'automne 2027 (Société des grands projets).
 */
(function (root) {
  'use strict';

  const PTZ_OFFER_DEADLINE = '2027-12-31';
  const ECO_PTZ_OFFER_DEADLINE = '2027-12-31';
  const M15_SUD_OPENING = '2027-10-01';
  const DEFAULT_LEAD_DAYS = 210;
  /** En dessous : budget validé (1 mois) + recherche + 100 jours entre l'offre acceptée et l'acte ne tiennent pas. */
  const MIN_LEAD_DAYS = 150;
  /**
   * Calendrier type de l'achat, en jours avant la signature de l'acte (T). Ordre réel (ANIL, economie.gouv.fr) :
   * la banque confirme le budget avant la recherche (accord de principe, sans engagement), puis offre d'achat
   * acceptée, avant-contrat, et seulement ensuite la demande de prêt, dont l'avant-contrat est une pièce obligatoire.
   */
  const SCHEDULE = {
    offerAccepted: 100,
    preContract: 90,
    /** Demandes de prêt et d'Action Logement déposées avec l'avant-contrat. */
    loanFiled: 80,
    /** Réponses écrites des banques : 2 à 3 semaines après le dépôt. */
    bankProposals: 62,
    bankDecision: 60,
    /** Une semaine laissée à la banque actuelle pour s'aligner. */
    bankNegotiation: 53,
    newBankAgreement: 52,
    notaryUpdate: 50,
    /**
     * Délégation d'assurance demandée avant l'émission de l'offre : aucun délai légal de réponse à ce stade (refus
     * motivé, art. L313-30 du Code de la consommation) ; 10 jours ouvrés une fois l'offre émise (art. L313-31).
     */
    delegation: 50,
    loanOfferIssued: 35,
    /** Acceptation au plus tôt le 11e jour après la réception de l'offre. */
    loanOfferAccepted: 24,
    /** Délai de la condition suspensive de prêt conseillé (minimum légal : 1 mois). */
    loanConditionDays: 60,
  };
  /** Budget validé avant la recherche, en jours après la date de départ. */
  const PRE_SEARCH_DUE = { alCheck: 14, bankMeeting: 21, attestation: 30 };
  /**
   * Mode courtier, en jours après la date de départ : questions écrites et vérification ORIAS pendant que la banque
   * étudie le dossier ; mandat une fois l'accord de principe obtenu (PRE_SEARCH_DUE.bankMeeting), pour négocier les
   * honoraires face à un objectif chiffré ; étude du courtier ensuite, ses frais étant convenus avant tout travail (R519-26).
   */
  const BROKER_DUE = { questions: 14, orias: 18, mandate: 28, study: 35 };
  /** Fin annoncée des offres « premier achat » de la Caisse d'Épargne et du Crédit Agricole d'Île-de-France. */
  const IDF_FIRST_BUYER_OFFERS_END = '2026-12-31';
  /** Entrée en vigueur des grilles tarifaires 2027 (La Banque Postale, LCL). */
  const TARIFFS_2027 = '2027-01-01';
  const BANK_DECISIONS = ['incomplete', 'stay', 'negotiate', 'switch'];
  /** Onglets que les étapes peuvent ouvrir directement. */
  const STEP_TABS = {
    banks: 'Ouvrir l’onglet Banques',
    finance: 'Ouvrir l’onglet Crédit',
    vefa: 'Simuler l’achat sur plan (onglet Crédit)',
    listings: 'Ouvrir l’onglet Annonces',
    search: 'Ouvrir l’onglet Rechercher',
  };

  const ROUTES = {
    ancien: {
      label: 'Ancien',
      long: 'Ancien (marché libre)',
      envelope: 'ancien_primo',
      access: 'accessible_ancien',
      m2: 'buyable_m2_ancien',
    },
    neuf: {
      label: 'Neuf + PTZ',
      long: 'Neuf VEFA + PTZ (TVA 5,5 % près d’un QPV)',
      envelope: 'neuf_vefa',
      access: 'accessible_neuf',
      m2: 'buyable_m2_neuf',
    },
    brs: {
      label: 'BRS + PTZ',
      long: 'Bail réel solidaire + PTZ',
      envelope: 'neuf_brs',
      access: 'accessible_brs',
      m2: 'buyable_m2_brs',
    },
  };

  /* ------------------------------------------------------------------ informations recueillies */

  /**
   * Ce que chaque réponse vous apprend (e-mail, courrier, rendez-vous), noté dans l'étape où elle arrive.
   * Identifiants, libellés et natures identiques à `COLLECTED_FACTS` (crates/domain/src/lib.rs), qui les valide :
   * un test compare les deux listes. `locks` : champs de l'onglet Crédit (profil) ou du simulateur d'achat sur
   * plan que la valeur remplace et verrouille (le serveur applique ces règles, voir `apply_to_profile`).
   */
  const FACT_GROUPS = [
    { id: 'banque', title: 'Votre banque : accord de principe, attestation et négociation' },
    { id: 'action-logement', title: 'Action Logement' },
    { id: 'courtier', title: 'Courtier' },
    { id: 'bien', title: 'Le bien et l’offre d’achat' },
    { id: 'avant-contrat', title: 'Avant-contrat et notaire' },
    { id: 'financement', title: 'Demandes de prêt et assurance' },
    { id: 'offre', title: 'Offre de prêt et signature' },
    { id: 'apres', title: 'Après l’achat (neuf et BRS)' },
  ];
  const AMOUNT = { kind: 'Amount', min: 0, max: 5000000 };
  const FEES = { kind: 'Amount', min: 0, max: 20000 };
  const RATE = { kind: 'Rate', positive: true, max: 20 };
  const TAEG = { kind: 'Rate', positive: true, max: 25 };
  const INSURANCE = { kind: 'Rate', positive: false, max: 3 };
  const GUARANTEE_CHOICES = [
    { value: 'credit_logement_auto', label: 'Crédit Logement (Initio ou Classic selon votre âge)' },
    { value: 'credit_logement_initio', label: 'Crédit Logement Initio' },
    { value: 'credit_logement_classic', label: 'Crédit Logement Classic' },
    { value: 'hypotheque_ppd', label: 'Hypothèque ou privilège de prêteur de deniers' },
  ];
  const FACTS = [
    { id: 'bank-accord-date', label: 'Date de l’accord de principe écrit', kind: 'Date', group: 'banque', steps: ['rdv-banque'] },
    { id: 'bank-accord-amount', label: 'Montant maximal financé, tous prêts compris', ...AMOUNT, group: 'banque', steps: ['rdv-banque'] },
    { id: 'bank-accord-duration', label: 'Durée retenue', kind: 'Years', min: 5, max: 30, group: 'banque', steps: ['rdv-banque'] },
    { id: 'bank-accord-rate', label: 'Taux nominal indicatif, hors assurance', ...RATE, group: 'banque', steps: ['rdv-banque'], locks: ['lbp_nominal_rate_pct'] },
    { id: 'bank-accord-taeg', label: 'TAEG indicatif', ...TAEG, group: 'banque', steps: ['rdv-banque'] },
    { id: 'bank-accord-insurance', label: 'Taux annuel de l’assurance groupe', ...INSURANCE, group: 'banque', steps: ['rdv-banque'], locks: ['insurance_rate_pct'] },
    { id: 'bank-accord-monthly', label: 'Mensualité annoncée, assurance comprise', ...AMOUNT, group: 'banque', steps: ['rdv-banque'] },
    { id: 'bank-accord-dossier-fees', label: 'Frais de dossier écrits', ...FEES, group: 'banque', steps: ['rdv-banque'], locks: ['lbp_dossier_fees', 'lbp_dossier_fees_negotiated'] },
    { id: 'bank-accord-guarantee', label: 'Garantie proposée', kind: 'Choice', choices: GUARANTEE_CHOICES, group: 'banque', steps: ['rdv-banque'], locks: ['guarantee_type'] },
    { id: 'bank-attestation-date', label: 'Date de l’attestation de financement', kind: 'Date', group: 'banque', steps: ['attestation-financement'] },
    { id: 'bank-attestation-amount', label: 'Prix d’achat attesté', ...AMOUNT, group: 'banque', steps: ['attestation-financement'] },
    { id: 'bank-aligned-rate', label: 'Taux nominal obtenu après négociation, hors assurance', ...RATE, group: 'banque', steps: ['banque-negocier'], locks: ['lbp_nominal_rate_pct'] },
    {
      id: 'al-test-result',
      label: 'Résultat du test d’éligibilité',
      kind: 'Choice',
      choices: [
        { value: 'eligible', label: 'Éligible' },
        { value: 'not_eligible', label: 'Non éligible' },
      ],
      group: 'action-logement',
      steps: ['action-logement-droits'],
      locks: ['private_sector_action_logement'],
    },
    { id: 'al-request-date', label: 'Dépôt de la demande en ligne', kind: 'Date', group: 'action-logement', steps: ['action-logement'] },
    { id: 'al-granted-amount', label: 'Montant accordé par Action Logement', ...AMOUNT, group: 'action-logement', steps: ['action-logement'], locks: ['action_logement_granted_eur'] },
    { id: 'al-granted-date', label: 'Date de l’accord écrit d’Action Logement', kind: 'Date', group: 'action-logement', steps: ['action-logement'] },
    { id: 'broker-name', label: 'Courtier retenu (nom, société)', kind: 'Text', maxChars: 120, group: 'courtier', steps: ['courtier-orias'] },
    { id: 'broker-orias', label: 'Numéro d’immatriculation ORIAS', kind: 'Orias', group: 'courtier', steps: ['courtier-orias'] },
    { id: 'broker-mandate-date', label: 'Signature du mandat', kind: 'Date', group: 'courtier', steps: ['courtier-mandat'] },
    { id: 'broker-mandate-end', label: 'Fin du mandat écrite au contrat', kind: 'Date', group: 'courtier', steps: ['courtier-mandat'] },
    { id: 'broker-mandate-fees', label: 'Honoraires écrits au mandat', ...FEES, group: 'courtier', steps: ['courtier-mandat'], locks: ['broker_fees_eur', 'broker_fees_negotiated'] },
    { id: 'broker-study-amount', label: 'Capacité d’emprunt étudiée par le courtier', ...AMOUNT, group: 'courtier', steps: ['courtier-etude'] },
    { id: 'broker-study-rate', label: 'Taux nominal indiqué par le courtier', ...RATE, group: 'courtier', steps: ['courtier-etude'] },
    { id: 'broker-invoice-amount', label: 'Montant facturé par le courtier', ...AMOUNT, group: 'courtier', steps: ['courtier-honoraires'] },
    { id: 'broker-invoice-date', label: 'Date de la facture du courtier', kind: 'Date', group: 'courtier', steps: ['courtier-honoraires'] },
    { id: 'property-address', label: 'Adresse du bien (ou programme et lot)', kind: 'Text', maxChars: 200, group: 'bien', steps: ['offre-ecrite', 'reservation-choix'] },
    { id: 'purchase-price', label: 'Prix convenu avec le vendeur', ...AMOUNT, group: 'bien', steps: ['offre-ecrite'] },
    { id: 'offer-accepted-date', label: 'Date d’acceptation de l’offre d’achat', kind: 'Date', group: 'bien', steps: ['offre-ecrite'] },
    { id: 'lot-price', label: 'Prix TTC du lot, parking compris', kind: 'Amount', min: 20000, max: 2000000, group: 'bien', steps: ['reservation-choix'], locks: ['price'] },
    {
      id: 'lot-vat',
      label: 'Taux de TVA du lot',
      kind: 'Choice',
      choices: [
        { value: 'reduced', label: 'TVA à 5,5 %' },
        { value: 'standard', label: 'TVA à 20 %' },
      ],
      group: 'bien',
      steps: ['reservation-choix'],
      locks: ['reduced_vat'],
    },
    { id: 'lot-acte-month', label: 'Mois prévu pour l’acte de vente', kind: 'Month', group: 'bien', steps: ['reservation-choix'], locks: ['acte_month'] },
    { id: 'lot-delivery-month', label: 'Mois de livraison prévu au contrat', kind: 'Month', group: 'bien', steps: ['reservation-choix'], locks: ['delivery_month'] },
    { id: 'notary-name', label: 'Votre notaire (nom, étude, ville)', kind: 'Text', maxChars: 160, group: 'avant-contrat', steps: ['notaire'] },
    { id: 'precontract-date', label: 'Signature du compromis ou de la promesse', kind: 'Date', group: 'avant-contrat', steps: ['conditions-suspensives'] },
    { id: 'reservation-date', label: 'Signature du contrat de réservation', kind: 'Date', group: 'avant-contrat', steps: ['contrat-reservation'], locks: ['reservation_month'] },
    {
      id: 'sru-notice-date',
      label: 'Notification de l’avant-contrat : première présentation de la lettre (ou remise en main propre)',
      kind: 'Date',
      group: 'avant-contrat',
      steps: ['conditions-suspensives', 'contrat-reservation'],
    },
    // Aussi à l'étape de l'offre : un avenant de prolongation y change la date limite
    { id: 'loan-condition-deadline', label: 'Date limite pour obtenir l’offre de prêt', kind: 'Date', group: 'avant-contrat', steps: ['conditions-suspensives', 'contrat-reservation', 'offre-pret'] },
    { id: 'loan-condition-amount', label: 'Montant maximal des prêts écrit dans la clause', ...AMOUNT, group: 'avant-contrat', steps: ['conditions-suspensives', 'contrat-reservation'] },
    { id: 'loan-condition-rate', label: 'Taux nominal maximal écrit dans la clause', ...RATE, group: 'avant-contrat', steps: ['conditions-suspensives', 'contrat-reservation'] },
    { id: 'deposit-amount', label: 'Dépôt de garantie versé', ...AMOUNT, group: 'avant-contrat', steps: ['conditions-suspensives', 'contrat-reservation'] },
    { id: 'loan-request-date', label: 'Dépôt des demandes de prêt', kind: 'Date', group: 'financement', steps: ['dossier-pret'] },
    { id: 'delegation-insurer', label: 'Assureur retenu pour la délégation', kind: 'Text', maxChars: 120, group: 'financement', steps: ['assurance-delegation'] },
    { id: 'delegation-rate', label: 'Taux annuel de l’assurance déléguée', ...INSURANCE, group: 'financement', steps: ['assurance-delegation'], locks: ['delegation_insurance_rate_pct', 'insurance_rate_pct'] },
    { id: 'delegation-accepted-date', label: 'Acceptation écrite de la délégation par la banque', kind: 'Date', group: 'financement', steps: ['assurance-delegation'] },
    {
      id: 'loan-offer-bank',
      label: 'Banque qui émet l’offre de prêt',
      kind: 'Choice',
      choices: [
        { value: 'reference', label: 'Votre banque de référence' },
        { value: 'other', label: 'Une autre banque' },
      ],
      group: 'offre',
      steps: ['offre-pret'],
    },
    { id: 'loan-offer-received-date', label: 'Réception de l’offre de prêt', kind: 'Date', group: 'offre', steps: ['offre-pret'] },
    { id: 'loan-offer-amount', label: 'Montant total des prêts de l’offre', ...AMOUNT, group: 'offre', steps: ['offre-pret'] },
    { id: 'loan-offer-rate', label: 'Taux nominal de l’offre de prêt', ...RATE, group: 'offre', steps: ['offre-pret'], locks: ['lbp_nominal_rate_pct'], lockWhen: 'reference' },
    { id: 'loan-offer-taeg', label: 'TAEG de l’offre de prêt', ...TAEG, group: 'offre', steps: ['offre-pret'] },
    { id: 'loan-offer-accepted-date', label: 'Envoi de votre acceptation de l’offre', kind: 'Date', group: 'offre', steps: ['offre-pret'] },
    { id: 'notary-funds-amount', label: 'Somme à virer au notaire (décompte)', ...AMOUNT, group: 'offre', steps: ['preparer-signature'] },
    { id: 'act-date', label: 'Date de signature de l’acte fixée par le notaire', kind: 'Date', group: 'offre', steps: ['preparer-signature'] },
    { id: 'delivery-date', label: 'Livraison : date du procès-verbal', kind: 'Date', group: 'apres', steps: ['livraison-reserves'] },
    { id: 'completion-date', label: 'Achèvement des travaux', kind: 'Date', group: 'apres', steps: ['taxe-fonciere-h1'] },
  ];
  const FACT_BY_ID = Object.fromEntries(FACTS.map((f) => [f.id, f]));
  /** Information plus récente qui prend le relais d'une autre dans l'onglet Crédit (taux, assurance). */
  const RELAYS = {
    'loan-offer-rate': 'Le taux de l’offre de prêt de votre banque de référence',
    'bank-aligned-rate': 'Le taux obtenu après négociation',
    'delegation-rate': 'L’assurance déléguée acceptée',
  };
  /** Libellés des champs que les informations recueillies remplacent, tels qu'affichés dans l'onglet Crédit. */
  const LOCKED_FIELD_LABELS = {
    lbp_nominal_rate_pct: 'Taux nominal LBP',
    insurance_rate_pct: 'Assurance groupe CNP',
    delegation_insurance_rate_pct: 'Délégation Loi Lemoine',
    lbp_dossier_fees: 'Frais de dossier LBP',
    lbp_dossier_fees_negotiated: 'J’ai un montant écrit de frais de dossier',
    guarantee_type: 'Garantie',
    private_sector_action_logement: 'Salarié privé (entreprise ≥ 10 salariés)',
    action_logement_granted_eur: 'Montant du prêt Action Logement retenu dans les budgets',
    broker_fees_eur: 'Honoraires de votre mandat',
    broker_fees_negotiated: 'J’ai le montant écrit de mon mandat',
    price: 'Prix TTC (simulateur Achat sur plan)',
    reduced_vat: 'TVA à 5,5 % (simulateur Achat sur plan)',
    reservation_month: 'Contrat de réservation (simulateur Achat sur plan)',
    acte_month: 'Acte chez le notaire (simulateur Achat sur plan)',
    delivery_month: 'Livraison prévue au contrat (simulateur Achat sur plan)',
  };

  /**
   * Nombre saisi à la française (« 245 000,50 € », « 3,15 % ») ramené à la forme canonique « 245000.5 », sans passer
   * par un flottant. Pour un montant (`amount`), un point suivi de groupes de trois chiffres sépare les milliers
   * (« 245.000 » = 245 000 €) et plus de `maxScale` décimales est refusé tel quel : « 245,500 » peut se lire
   * 245 500 € ou 245,50 €, on ne devine pas.
   */
  function canonicalNumber(raw, maxScale, amount = false) {
    let s = String(raw ?? '')
      .replace(/[\s\u00a0\u202f]/g, '')
      .replace(/(€|%|eur(os?)?|ans?)$/i, '');
    if (amount && /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '');
    s = s.replace(',', '.');
    const m = /^(\d{1,10})(?:\.(\d+))?$/.exec(s);
    if (!m) return null;
    if (amount && (m[2] || '').length > maxScale) return null;
    const frac = (m[2] || '').replace(/0+$/, '');
    if (frac.length > maxScale) return null;
    const int = m[1].replace(/^0+(?=\d)/, '');
    return frac ? `${int}.${frac}` : int;
  }

  /**
   * Lit la saisie d'une information : `{ ok: true, value }` (valeur canonique, ou `null` pour effacer) ou
   * `{ ok: false, error }` avec un message en clair. Mêmes règles que `validate_fact_value` côté serveur.
   */
  function parseFact(id, raw) {
    const f = FACT_BY_ID[id];
    if (!f) return { ok: false, error: 'Information inconnue.' };
    const text = String(raw ?? '').trim();
    if (!text) return { ok: true, value: null };
    const fail = (error) => ({ ok: false, error });
    const inYears = (iso) => iso >= '2024-01-01' && iso <= '2040-12-31';
    switch (f.kind) {
      case 'Date': {
        const fr = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
        const iso = fr ? `${fr[3]}-${fr[2].padStart(2, '0')}-${fr[1].padStart(2, '0')}` : text;
        if (!parseIso(iso)) return fail('Date attendue (jj/mm/aaaa).');
        if (!inYears(iso)) return fail('Date attendue entre 2024 et 2040.');
        return { ok: true, value: iso };
      }
      case 'Month': {
        const fr = /^(\d{1,2})\/(\d{4})$/.exec(text);
        const ym = fr ? `${fr[2]}-${fr[1].padStart(2, '0')}` : text;
        if (!/^\d{4}-\d{2}$/.test(ym) || !parseIso(`${ym}-01`)) return fail('Mois attendu (mm/aaaa).');
        if (!inYears(`${ym}-01`)) return fail('Mois attendu entre 2024 et 2040.');
        return { ok: true, value: ym };
      }
      case 'Amount': {
        const v = canonicalNumber(text, 2, true);
        if (v == null) {
          if (/^[\d\s\u00a0\u202f]+[.,]\d{3,}\s*(€|eur(os?)?)?$/i.test(text)) {
            return fail('Montant ambigu : écrivez 245 000 (ou 245.000) pour deux cent quarante-cinq mille euros, 245,50 pour des centimes.');
          }
          return fail('Montant attendu en euros, centimes compris au plus (exemple : 245 000 ou 350,50).');
        }
        if (Number(v) < f.min || Number(v) > f.max) return fail(`Montant attendu entre ${fmtEur(f.min)} et ${fmtEur(f.max)}.`);
        return { ok: true, value: v };
      }
      case 'Rate': {
        const v = canonicalNumber(text, 3);
        if (v == null) return fail('Taux attendu en %, 3 décimales au plus (exemple : 3,15).');
        if ((f.positive && Number(v) <= 0) || Number(v) > f.max) {
          return fail(`Taux attendu ${f.positive ? 'supérieur à 0' : 'de 0'} à ${frNum(f.max)} %.`);
        }
        return { ok: true, value: v };
      }
      case 'Years': {
        const v = canonicalNumber(text, 0);
        if (v == null || Number(v) < f.min || Number(v) > f.max) return fail(`Nombre entier d’années attendu, de ${f.min} à ${f.max}.`);
        return { ok: true, value: v };
      }
      case 'Text': {
        const v = cleanUserText(text.replace(/\s+/g, ' '), Number.MAX_SAFE_INTEGER).trim();
        if (!v) return { ok: true, value: null };
        if (Array.from(v).length > f.maxChars) return fail(`${f.maxChars} caractères au plus.`);
        return { ok: true, value: v };
      }
      case 'Choice':
        return f.choices.some((ch) => ch.value === text) ? { ok: true, value: text } : fail('Choisissez une valeur de la liste.');
      case 'Orias': {
        const v = text.replace(/[\s.  ]/g, '');
        if (!/^\d{8}$/.test(v)) return fail('Numéro ORIAS attendu : 8 chiffres (exemple : 12 345 678).');
        return { ok: true, value: v };
      }
      default:
        return fail('Nature inconnue.');
    }
  }

  function choiceLabel(f, value, refName) {
    if (f.id === 'loan-offer-bank' && value === 'reference') return refName || 'Votre banque de référence';
    const ch = (f.choices || []).find((c) => c.value === value);
    return ch ? ch.label : value;
  }

  /** Valeur lisible (« 245 000 € », « 3,15 % », « 12 janvier 2027 »…). */
  function formatFact(id, value, refName) {
    const f = FACT_BY_ID[id];
    if (!f || value == null || value === '') return '';
    switch (f.kind) {
      case 'Date':
        return fmtDate(value);
      case 'Month':
        return fmtMonth(`${value}-01`);
      case 'Amount':
        return `${frNum(value, { minimumFractionDigits: Number.isInteger(num(value)) ? 0 : 2, maximumFractionDigits: 2 })} €`;
      case 'Rate':
        return `${frNum(value, { minimumFractionDigits: 2, maximumFractionDigits: 3 })} %`;
      case 'Years':
        return `${value} ans`;
      case 'Choice':
        return choiceLabel(f, value, refName);
      case 'Orias':
        return value.replace(/^(\d{2})(\d{3})(\d{3})$/, '$1 $2 $3');
      default:
        return String(value);
    }
  }

  /** Valeur à afficher dans le champ de saisie (la forme acceptée en retour par `parseFact`). */
  function inputValue(f, value) {
    if (value == null) return '';
    if (f.kind === 'Amount' || f.kind === 'Rate') return frNum(value, { maximumFractionDigits: f.kind === 'Rate' ? 3 : 2 });
    return String(value);
  }

  /** Date + n mois civils (le 31 janvier + 1 mois donne le 28 ou 29 février, pas le 3 mars). */
  function addMonths(iso, months) {
    const d = parseIso(iso);
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getDate();
    d.setDate(Math.min(day, last));
    return isoDate(d);
  }

  /** Dimanche de Pâques (calendrier grégorien, algorithme de Meeus) au format « AAAA-MM-JJ ». */
  function easterSunday(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const cc = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(cc / 4);
    const k = cc % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  /** Les 11 jours fériés nationaux (article L3133-1 du Code du travail ; hors jours propres à l'Alsace-Moselle), triés. */
  function frenchHolidays(year) {
    const easter = easterSunday(year);
    return [
      `${year}-01-01`, addDays(easter, 1), `${year}-05-01`, `${year}-05-08`, addDays(easter, 39), addDays(easter, 50),
      `${year}-07-14`, `${year}-08-15`, `${year}-11-01`, `${year}-11-11`, `${year}-12-25`,
    ].sort();
  }

  /** Jour ouvré : du lundi au vendredi, hors jour férié. */
  function isWorkingDay(iso) {
    const wd = parseIso(iso).getDay();
    return wd !== 0 && wd !== 6 && !frenchHolidays(Number(iso.slice(0, 4))).includes(iso);
  }

  /** Délai qui expire un samedi, un dimanche ou un jour férié : prorogé au premier jour ouvrable suivant (article 642 du Code de procédure civile). */
  function extendToWorkingDay(iso) {
    let d = iso;
    while (!isWorkingDay(d)) d = addDays(d, 1);
    return d;
  }

  /** Date située `n` jours ouvrés avant `iso` (le jour même exclu). */
  function subtractWorkingDays(iso, n) {
    let d = iso;
    for (let left = n; left > 0; ) {
      d = addDays(d, -1);
      if (isWorkingDay(d)) left -= 1;
    }
    return d;
  }

  /** Seuils d'usure des barèmes affichés (`null` si les barèmes ne sont pas chargés) ; mêmes tranches que le moteur. */
  function usuryRule(baremes) {
    const b = baremes || {};
    const vals = [b.usury_under_10y_pct, b.usury_10_to_20y_pct, b.usury_20y_plus_pct].map((x) => (x == null || x === '' ? NaN : Number(x)));
    if (!vals.every((x) => Number.isFinite(x) && x > 0)) return null;
    return (years) => (years < 10
      ? { cap: vals[0], band: 'moins de 10 ans' }
      : years < 20
        ? { cap: vals[1], band: '10 à moins de 20 ans' }
        : { cap: vals[2], band: '20 ans et plus' });
  }

  /** Informations enregistrées, réduites aux identifiants connus (une sauvegarde plus récente peut en contenir d'autres). */
  function knownFacts(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const f of FACTS) {
      if (typeof raw[f.id] === 'string' && raw[f.id] !== '') out[f.id] = raw[f.id];
    }
    return out;
  }

  /**
   * Champs de l'onglet Crédit remplacés par les informations recueillies, dans l'ordre et selon les règles du
   * serveur (`apply_to_profile`, `apply_to_vefa`) : `{ profile: [{ field, fact }], vefa: [...] }`.
   */
  function collectedLocks(rawFacts) {
    const facts = knownFacts(rawFacts);
    const profile = [];
    const vefa = [];
    const has = (id) => id in facts;
    if (facts['loan-offer-bank'] === 'reference' && has('loan-offer-rate')) profile.push({ field: 'lbp_nominal_rate_pct', fact: 'loan-offer-rate' });
    else if (has('bank-aligned-rate')) profile.push({ field: 'lbp_nominal_rate_pct', fact: 'bank-aligned-rate' });
    else if (has('bank-accord-rate')) profile.push({ field: 'lbp_nominal_rate_pct', fact: 'bank-accord-rate' });
    // Délégation acceptée par écrit : c'est elle que vous paierez, elle remplace l'assurance groupe dans tous les calculs
    if (has('delegation-accepted-date') && has('delegation-rate')) profile.push({ field: 'insurance_rate_pct', fact: 'delegation-rate' });
    else if (has('bank-accord-insurance')) profile.push({ field: 'insurance_rate_pct', fact: 'bank-accord-insurance' });
    if (has('bank-accord-dossier-fees')) {
      profile.push({ field: 'lbp_dossier_fees', fact: 'bank-accord-dossier-fees' }, { field: 'lbp_dossier_fees_negotiated', fact: 'bank-accord-dossier-fees' });
    }
    if (GUARANTEE_CHOICES.some((g) => g.value === facts['bank-accord-guarantee'])) profile.push({ field: 'guarantee_type', fact: 'bank-accord-guarantee' });
    if (has('al-test-result')) profile.push({ field: 'private_sector_action_logement', fact: 'al-test-result' });
    // Test noté « Non éligible » : le montant accordé n'entre pas dans les budgets (contradiction signalée)
    if (has('al-granted-amount') && facts['al-test-result'] !== 'not_eligible') profile.push({ field: 'action_logement_granted_eur', fact: 'al-granted-amount' });
    if (has('broker-mandate-fees')) {
      profile.push({ field: 'broker_fees_eur', fact: 'broker-mandate-fees' }, { field: 'broker_fees_negotiated', fact: 'broker-mandate-fees' });
    }
    if (has('delegation-rate')) profile.push({ field: 'delegation_insurance_rate_pct', fact: 'delegation-rate' });
    if (has('lot-price')) vefa.push({ field: 'price', fact: 'lot-price' });
    if (has('lot-vat')) vefa.push({ field: 'reduced_vat', fact: 'lot-vat' });
    if (has('reservation-date')) vefa.push({ field: 'reservation_month', fact: 'reservation-date' });
    if (has('lot-acte-month')) vefa.push({ field: 'acte_month', fact: 'lot-acte-month' });
    if (has('lot-delivery-month')) vefa.push({ field: 'delivery_month', fact: 'lot-delivery-month' });
    return { profile, vefa };
  }

  /** Nombre de mois civils entiers entre deux mois « AAAA-MM ». */
  function monthsBetween(fromYm, toYm) {
    const idx = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
    return idx(toYm) - idx(fromYm);
  }

  /** Piste d'achat sur plan suivie (principale, sinon parallèle), ou `null` si vous ne suivez que l'ancien. */
  function offPlanRoute(c) {
    if (c.R.key !== 'ancien') return c.R;
    return c.P && c.P.key !== 'ancien' ? c.P : null;
  }

  /**
   * Ce que la valeur saisie entraîne : échéances légales qui en découlent, écarts avec votre plan, champs de
   * l'onglet Crédit qu'elle remplace. Chaque note : `{ tone: 'ok' | 'info' | 'warn', text, action? }`.
   */
  function factNotes(id, rawFacts, c, locks) {
    const facts = knownFacts(rawFacts);
    const v = facts[id];
    if (v == null) return [];
    const notes = [];
    const add = (tone, text, action) => notes.push(action ? { tone, text, action } : { tone, text });
    const n = (key) => (key in facts ? Number(facts[key]) : null);
    const left = (iso) => {
      const d = daysBetween(c.today, iso);
      return d > 1 ? `dans ${d} jours` : d === 1 ? 'demain' : d === 0 ? 'aujourd’hui' : `il y a ${-d} jour${d < -1 ? 's' : ''}`;
    };
    const refName = c.bank.referenceName;
    // TAEG noté : un prêt dont le TAEG dépasse le seuil d'usure de sa durée ne peut pas être consenti
    const usuryNote = (years) => {
      if (!c.usury) return;
      const { cap, band } = c.usury(years);
      const law = 'article L314-6 du Code de la consommation';
      if (Number(v) > cap) {
        add('warn', `Au-dessus du seuil d’usure (${fmtPct(cap)} pour un prêt de ${band}, barèmes de l’application) : un prêt à ce TAEG ne peut pas être consenti (${law}). Demandez à la banque ce qui le fait monter (assurance, garantie, frais) ; une délégation d’assurance moins chère le fait baisser. Vérifiez le seuil du trimestre sur le site de la Banque de France.`);
      } else {
        add('ok', `Sous le seuil d’usure (${fmtPct(cap)} pour un prêt de ${band}, barèmes de l’application) : marge de ${fmtPts(cap - Number(v))}.`);
      }
    };
    switch (id) {
      case 'bank-accord-taeg':
        usuryNote(n('bank-accord-duration') ?? c.years);
        break;
      case 'loan-offer-taeg':
        usuryNote(c.years);
        break;
      case 'bank-aligned-rate': {
        const accord = n('bank-accord-rate');
        if (accord != null) {
          if (Number(v) < accord) add('ok', `${fmtPts(accord - Number(v))} de moins que le taux indicatif de l’accord de principe (${fmtPct(accord)}).`);
          else add('info', `Pas plus bas que le taux indicatif de l’accord de principe (${fmtPct(accord)}) : comparez les autres gestes obtenus (frais, assurance, indemnités) dans l’onglet Banques.`);
        }
        if (c.bank.breakEven != null) {
          if (Number(v) <= c.bank.breakEven) add('ok', `Atteint le taux qui égale la meilleure offre concurrente (${fmtPct(c.bank.breakEven)} au plus) : rester chez ${refName} ne vous coûte rien de plus.`);
          else add('info', `Au-dessus des ${fmtPct(c.bank.breakEven)} qui égaleraient la meilleure offre concurrente : voyez dans l’onglet Banques si changer de banque vaut la peine.`);
        }
        break;
      }
      case 'bank-accord-amount':
        if (c.R.eligible && c.R.borrowed > 0) {
          const gap = Number(v) - c.R.borrowed;
          if (gap < 0) {
            add('warn', `Inférieur de ${fmtEur(-gap)} au total que votre plan prévoit d’emprunter en piste ${c.R.label} (${fmtEur(c.R.borrowed)}, PTZ et Action Logement compris) : demandez à la banque ce qui la limite (revenus retenus, durée, apport) et baissez votre prix plafond en attendant.`);
          } else {
            add('ok', `Couvre le total que votre plan prévoit d’emprunter en piste ${c.R.label} (${fmtEur(c.R.borrowed)}, PTZ et Action Logement compris).`);
          }
        }
        break;
      case 'bank-accord-duration':
        if (Number(v) !== c.years) {
          add('info', `Votre profil simule ${c.years} ans : si la banque ne finance que sur ${v} ans, changez la durée dans l’onglet Crédit pour recalculer vos budgets.${Number(v) > 25 ? ' Le simulateur s’arrête à 25 ans, la durée maximale fixée par le HCSF (27 ans avec un différé d’amortissement, dans le neuf ou avec de gros travaux).' : ''}`);
        }
        break;
      case 'bank-accord-monthly':
        if (c.R.eligible && c.R.monthly > 0) {
          add('info', `Pour comparer : votre simulation en piste ${c.R.label} donne ${fmtEur(c.R.monthly)} par mois au plus fort du remboursement, tous prêts et assurance groupe compris.`);
        }
        break;
      case 'bank-attestation-date': {
        const end = addMonths(v, 3);
        if (end < c.today) add('warn', `Plus de 3 mois : périmée depuis le ${fmtDate(end)}. Demandez-en une à jour avant votre prochaine offre d’achat.`);
        else add('info', `Valable aux yeux d’un vendeur jusqu’au ${fmtDate(end)} (3 mois, ${left(end)}) : faites-la renouveler après cette date.`);
        break;
      }
      case 'al-granted-amount':
        if (facts['al-test-result'] === 'not_eligible') {
          add('warn', 'Vous avez noté « Non éligible » au test d’éligibilité : tant que ce résultat reste noté, aucun prêt Action Logement n’entre dans vos budgets. Corrigez l’une des deux informations.');
        } else if (c.profile.private_sector_action_logement === false) {
          add('warn', 'La case « Salarié privé (entreprise ≥ 10 salariés) » est décochée dans l’onglet Crédit : aucun prêt Action Logement n’entre dans vos budgets. Cochez-la si l’accord écrit est bien le vôtre.');
        } else {
          add('info', 'Vos budgets neuf et BRS reprennent ce montant à la place de l’estimation du barème : la différence se reporte sur le prêt principal. Transmettez l’accord écrit à votre banque.');
        }
        break;
      case 'al-request-date': {
        const act = facts['act-date'] || c.target;
        const latest = subtractWorkingDays(act, 30);
        const of = facts['act-date'] ? `l’acte fixé au ${fmtDate(act)}` : `la signature visée en haut de la feuille de route (${fmtDate(act)})`;
        if (v > latest) add('warn', `Moins de 30 jours ouvrés avant ${of} : Action Logement demande le dossier complet au moins 30 jours ouvrés avant l’acte, soit au plus tard le ${fmtDate(latest)}. Signalez-le tout de suite à votre conseiller Action Logement et au notaire.`);
        else add('ok', `Au moins 30 jours ouvrés avant ${of} (dossier complet attendu au plus tard le ${fmtDate(latest)}).`);
        break;
      }
      case 'broker-mandate-end': {
        const needed = addDays(c.target, -SCHEDULE.loanOfferAccepted);
        if (v < needed) add('warn', `Le mandat s’arrête avant l’acceptation prévue de l’offre de prêt (vers le ${fmtDate(needed)}) : faites-le prolonger par écrit avant le ${fmtDate(v)}, sinon le courtier n’a plus à suivre votre dossier.`);
        else add('ok', `Couvre la période jusqu’à l’acceptation prévue de l’offre de prêt (vers le ${fmtDate(needed)}).`);
        break;
      }
      case 'broker-invoice-amount': {
        const fees = n('broker-mandate-fees');
        if (fees != null && Number(v) > fees) add('warn', `Supérieur de ${fmtEur(Number(v) - fees)} aux honoraires écrits au mandat (${fmtEur(fees)}) : ne payez que le montant du mandat et demandez une facture rectifiée.`);
        break;
      }
      case 'broker-invoice-date':
        if (facts['act-date'] && v < facts['act-date']) {
          add('warn', `Facture datée avant la signature de l’acte (${fmtDate(facts['act-date'])}) : rien n’est dû au courtier avant le versement effectif des fonds prêtés (article L519-6 du Code monétaire et financier).`);
        }
        break;
      case 'purchase-price': {
        const max = c.routes.ancien && c.routes.ancien.eligible ? c.routes.ancien.maxPrice : 0;
        if (max > 0 && Number(v) > max) add('warn', `Au-dessus de votre budget maximal dans l’ancien (${fmtEur(max)}, frais compris dans le calcul) : il manque ${fmtEur(Number(v) - max)} de financement.`);
        const attested = n('bank-attestation-amount');
        if (attested != null && Number(v) > attested) add('warn', `Au-dessus du prix attesté par votre banque (${fmtEur(attested)}) : demandez une attestation au bon montant avant de signer l’avant-contrat.`);
        break;
      }
      case 'lot-price': {
        const r = offPlanRoute(c);
        if (r && r.eligible) {
          const max = r.key === 'neuf' && facts['lot-vat'] === 'reduced' && r.maxPriceTva55 ? r.maxPriceTva55 : r.maxPrice;
          if (max > 0 && Number(v) > max) add('warn', `Au-dessus de votre budget maximal en piste ${r.label} (${fmtEur(max)}) : il manque ${fmtEur(Number(v) - max)} de financement.`);
        }
        const attested = n('bank-attestation-amount');
        if (attested != null && Number(v) > attested) add('warn', `Au-dessus du prix attesté par votre banque (${fmtEur(attested)}) : demandez une attestation au bon montant avant de réserver.`);
        break;
      }
      case 'deposit-amount': {
        // Dépôt de garantie d'un contrat de réservation (article R261-28 du Code de la construction et de l'habitation)
        const price = n('lot-price');
        if (price != null && facts['reservation-date'] && facts['lot-acte-month']) {
          // Plafond : 5 % si la vente est conclue dans l'année, 2 % dans les deux ans, rien au-delà. Au mois près, un acte
          // prévu 12 ou 24 mois après la réservation peut tomber d'un côté ou de l'autre selon le jour : le plafond le plus
          // haut des deux est retenu pour l'alerte, l'autre est signalé.
          const delay = monthsBetween(facts['reservation-date'].slice(0, 7), facts['lot-acte-month']);
          const pctFor = (m) => (m <= 12 ? 5 : m <= 24 ? 2 : 0);
          const high = pctFor(delay);
          const low = pctFor(delay === 12 || delay === 24 ? delay + 1 : delay);
          const capOf = (pct) => Math.floor((price * pct) / 100);
          const law = 'article R261-28 du Code de la construction et de l’habitation';
          if (Number(v) > capOf(high)) {
            add('warn', high > 0
              ? `Au-dessus du plafond légal de ${high} % du prix (${fmtEur(capOf(high))}) pour un acte prévu ${delay} mois après la réservation (${law}) : faites rectifier le contrat.`
              : `Aucun dépôt ne peut être exigé quand l’acte est prévu plus de 2 ans après la réservation (${law}).`);
          } else if (low !== high && Number(v) > capOf(low)) {
            add('info', `Si l’acte est signé plus ${delay === 12 ? 'd’un an' : 'de deux ans'} après la réservation, le plafond légal tombe à ${low ? `${low} % du prix (${fmtEur(capOf(low))})` : 'zéro'} (${law}) : faites préciser la date de l’acte.`);
          }
        }
        break;
      }
      case 'sru-notice-date': {
        const signed = facts['precontract-date'] || facts['reservation-date'];
        if (signed && v < signed) add('warn', `Avant la signature de l’avant-contrat (${fmtDate(signed)}) : la notification suit toujours la signature, vérifiez la date.`);
        const raw = addDays(v, 10);
        const end = extendToWorkingDay(raw);
        const moved = end !== raw ? ` ; le ${fmtDate(raw)} tombant un samedi, un dimanche ou un jour férié, le délai court jusqu’au jour ouvrable suivant` : '';
        const law = `10 jours à compter du lendemain de la première présentation, article L271-1 du Code de la construction et de l’habitation${moved}`;
        if (end < c.today) add('info', `Délai de rétractation terminé le ${fmtDate(end)} (${law}).`);
        else add('info', `Rétractation possible jusqu’au ${fmtDate(end)} inclus, ${left(end)} (${law}). Pour vous rétracter : lettre recommandée avec accusé de réception, envoyée au plus tard ce jour-là.`);
        break;
      }
      case 'loan-condition-deadline': {
        const signed = facts['precontract-date'] || facts['reservation-date'];
        if (signed && v < addMonths(signed, 1)) {
          add('warn', `Moins d’un mois après la signature de l’avant-contrat (${fmtDate(signed)}) : la loi impose au moins un mois (article L313-41 du Code de la consommation). Faites corriger la clause.`);
        }
        if (!facts['loan-offer-received-date']) {
          if (v < c.today) add('warn', `Date dépassée sans offre de prêt reçue : voyez tout de suite le notaire (avenant de prolongation signé par le vendeur, ou renonciation à la vente selon la clause).`);
          else add('info', `Échéance ${left(v)}. Sans offre de prêt d’ici là, demandez au notaire un avenant de prolongation signé par le vendeur, avant cette date.`);
        }
        break;
      }
      case 'loan-request-date': {
        const signed = facts['precontract-date'] || facts['reservation-date'];
        if (signed) {
          const d = daysBetween(signed, v);
          add(d < 0 ? 'info' : 'ok', d < 0 ? 'Déposée avant la signature de l’avant-contrat : redéposez-la ou complétez-la avec l’avant-contrat signé, et gardez la preuve datée.' : `Déposée ${d} jour${d > 1 ? 's' : ''} après la signature de l’avant-contrat : comparez avec le délai de dépôt écrit dans la clause, et gardez la preuve datée.`);
        }
        break;
      }
      case 'loan-offer-received-date': {
        const from = addDays(v, 11);
        const kept = addDays(v, 30);
        add('info', `Acceptation possible à partir du ${fmtDate(from)} (le 11e jour : 10 jours de réflexion, article L313-34 du Code de la consommation) ; la banque doit maintenir l’offre au moins jusqu’au ${fmtDate(kept)}.`);
        break;
      }
      case 'loan-offer-accepted-date': {
        const received = facts['loan-offer-received-date'];
        if (received && v < addDays(received, 11)) {
          add('warn', `Avant le 11e jour suivant la réception (${fmtDate(received)}) : cette acceptation n’est pas valable. Renvoyez-la à partir du ${fmtDate(addDays(received, 11))}.`);
        }
        const lapse = addMonths(v, 4);
        if (facts['act-date'] && facts['act-date'] > lapse) add('warn', `L’acte (${fmtDate(facts['act-date'])}) est fixé plus de 4 mois après l’acceptation : l’offre devient caduque le ${fmtDate(lapse)} (article L313-36 du Code de la consommation), sauf délai plus long convenu par écrit avec la banque. Avancez l’acte, ou faites prolonger l’offre par écrit avant cette date.`);
        else add('info', `L’acte de vente doit être signé au plus tard le ${fmtDate(lapse)} (4 mois après l’acceptation, article L313-36 du Code de la consommation), sauf délai plus long convenu par écrit avec la banque ; sinon l’offre devient caduque.`);
        break;
      }
      case 'loan-offer-amount': {
        const clause = n('loan-condition-amount');
        if (clause != null && Number(v) < clause) add('warn', `Inférieur au montant écrit dans la condition de prêt (${fmtEur(clause)}) : vous pouvez refuser cette offre et invoquer la condition suspensive, avant sa date limite.`);
        break;
      }
      case 'loan-offer-rate': {
        const clause = n('loan-condition-rate');
        if (clause != null && Number(v) > clause) add('warn', `Supérieur au taux maximal écrit dans la condition de prêt (${formatFact('loan-condition-rate', facts['loan-condition-rate'])}) : vous pouvez refuser cette offre et invoquer la condition suspensive, avant sa date limite.`);
        if (facts['loan-offer-bank'] === 'other') add('info', `Offre d’une autre banque que ${refName} : le taux de l’onglet Crédit, qui décrit votre banque de référence, ne change pas. Saisissez cette offre dans l’onglet Banques pour la comparer.`);
        else if (!facts['loan-offer-bank']) add('info', `Indiquez la banque qui émet l’offre : si c’est ${refName}, ce taux remplacera celui de l’onglet Crédit.`);
        break;
      }
      case 'delegation-rate':
        if (!facts['delegation-accepted-date']) add('info', 'Une fois la délégation acceptée par écrit (date ci-dessous), ce taux remplacera aussi l’Assurance groupe CNP dans tous les calculs : mensualité, endettement, TAEG.');
        break;
      case 'delegation-accepted-date': {
        const offer = facts['loan-offer-received-date'];
        if (offer && v > offer) add('info', 'Acceptée après l’émission de l’offre de prêt : la banque doit vous adresser, dans les 10 jours ouvrés, une offre modifiée qui intègre cette assurance (article L313-31 du Code de la consommation). Contrôlez-la avant d’accepter.');
        break;
      }
      case 'act-date':
        if (v !== c.target) {
          add('info', `Différente de la signature visée en haut de la feuille de route (${fmtDate(c.target)}) : reprenez cette date pour recaler toutes les échéances.`, { kind: 'target', value: v, label: 'Prendre cette date comme signature visée' });
        }
        break;
      case 'delivery-date': {
        const notify = addMonths(v, 1);
        const action = addMonths(v, 13);
        add('info', `Défauts apparents non notés au procès-verbal : signalez-les au promoteur par lettre recommandée avec accusé de réception au plus tard le ${fmtDate(notify)} (1 mois après la remise des clés, article 1642-1 du Code civil). Action en justice possible jusqu’au ${fmtDate(action)} (article 1648) ; si le promoteur réceptionne les travaux plus d’un mois après votre remise des clés, ce délai d’un an part de cette réception.`);
        break;
      }
      case 'completion-date': {
        const due = addDays(v, 90);
        add(due < c.today ? 'warn' : 'info', `Déclaration d’achèvement (formulaire H2, sur impots.gouv.fr) à déposer au plus tard le ${fmtDate(due)} (90 jours, article 1406 du Code général des impôts) pour garder l’exonération temporaire de taxe foncière.`);
        break;
      }
      default:
        break;
    }
    // Champs de l'onglet Crédit que la valeur remplace (ou ne remplace plus, si une information plus récente prime)
    const f = FACT_BY_ID[id];
    if (f.locks && locks) {
      const all = [...locks.profile, ...locks.vefa];
      const mine = all.filter((l) => l.fact === id).map((l) => LOCKED_FIELD_LABELS[l.field]);
      const relay = id === 'loan-offer-rate' ? null : all.find((l) => f.locks.includes(l.field) && l.fact !== id && RELAYS[l.fact]);
      if (mine.length) {
        add('lock', `Remplace votre hypothèse, désormais en lecture seule : ${mine.join(' ; ')}.`);
      }
      if (relay) add('info', `${RELAYS[relay.fact]} a pris le relais dans l’onglet Crédit (${LOCKED_FIELD_LABELS[relay.field]}).`);
    }
    return notes;
  }

  /* ------------------------------------------------------------------ utilitaires */

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function isoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /** Date locale à midi (évite tout décalage d'un jour lié aux fuseaux et au changement d'heure). */
  function parseIso(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    return Number.isNaN(d.getTime()) || isoDate(d) !== s ? null : d;
  }

  function addDays(iso, days) {
    const d = parseIso(iso);
    d.setDate(d.getDate() + days);
    return isoDate(d);
  }

  function daysBetween(fromIso, toIso) {
    return Math.round((parseIso(toIso) - parseIso(fromIso)) / 86400000);
  }

  function minIso(a, b) {
    return a <= b ? a : b;
  }

  function fmtDate(iso, opts = {}) {
    const d = parseIso(iso);
    if (!d) return '—';
    return d.toLocaleDateString('fr-FR', opts.short ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' });
  }

  /** Page des seuils d'usure du trimestre de la date donnée (même adresse que celle utilisée par le serveur). */
  function usuryUrl(iso) {
    const d = parseIso(iso) || new Date();
    return `https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-${d.getFullYear()}-q${Math.floor(d.getMonth() / 3) + 1}`;
  }

  function fmtMonth(iso) {
    const d = parseIso(iso);
    return d ? d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : '—';
  }

  /** Format français avec une espace insécable classique (l'espace fine U+202F manque dans certaines polices). */
  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/\u202f/g, '\u00a0');
  }

  function fmtEur(v) {
    return `${frNum(Math.round(num(v)))}\u00a0€`;
  }

  /** Règle d'estimation des honoraires de courtier, lue dans les barèmes affichés (mêmes défauts que le moteur). */
  function brokerFeeRule(baremes) {
    const b = baremes || {};
    const pct = b.broker_fee_pct == null ? 1 : Math.max(0, num(b.broker_fee_pct));
    const min = b.broker_fee_min_eur == null ? 1500 : Math.max(0, num(b.broker_fee_min_eur));
    const max = Math.max(min, b.broker_fee_max_eur == null ? 5000 : num(b.broker_fee_max_eur));
    return `${fmtPct(pct)} du montant total emprunté, minimum ${fmtEur(min)}, maximum ${fmtEur(max)}`;
  }

  function fmtPct(v, digits = 2) {
    return `${frNum(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0%`;
  }

  /** Écart de taux en points de pourcentage (« 0,07 point »). */
  function fmtPts(v) {
    return `${frNum(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0point`;
  }

  function fmtM2(v) {
    return `${frNum(v, { maximumFractionDigits: 0 })}\u00a0m²`;
  }

  function median(values) {
    const xs = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!xs.length) return null;
    const mid = Math.floor(xs.length / 2);
    return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  }

  /** Intérêts totaux d'un prêt amortissable à mensualités constantes. */
  function totalInterest(principal, annualRatePct, years) {
    const p = num(principal);
    const n = Math.round(num(years) * 12);
    const r = num(annualRatePct) / 100 / 12;
    if (p <= 0 || n <= 0) return 0;
    if (r <= 0) return 0;
    const payment = (p * r) / (1 - Math.pow(1 + r, -n));
    return payment * n - p;
  }

  /** Premier jour du trimestre civil suivant (publication du nouveau taux d'usure). */
  function nextQuarterStart(iso) {
    const d = parseIso(iso);
    const q = Math.floor(d.getMonth() / 3);
    const next = new Date(d.getFullYear(), (q + 1) * 3, 1, 12);
    return isoDate(next);
  }

  function esc(raw) {
    return String(raw ?? '')
      .replace(/\u202f/g, '\u00a0')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ analyse des pistes */

  function envelopeFor(envelopes, kind) {
    return (envelopes || []).find((e) => e.kind === kind) || null;
  }

  function analyseRoutes(envelopes, opportunities) {
    const byScore = [...(opportunities || [])].sort((a, b) => num(b.score) - num(a.score));
    const top10 = byScore.slice(0, 10);
    const out = {};
    for (const [key, def] of Object.entries(ROUTES)) {
      const env = envelopeFor(envelopes, def.envelope);
      const tva = key === 'neuf' ? envelopeFor(envelopes, 'neuf_tva55') : null;
      const m2s = top10.map((o) => (o[def.m2] == null ? NaN : num(o[def.m2])));
      out[key] = {
        key,
        label: def.label,
        long: def.long,
        eligible: Boolean(env && env.eligible),
        reason: env ? env.ineligibility_reason || '' : 'Enveloppe non calculée',
        maxPrice: env ? num(env.max_purchase_price) : 0,
        maxPriceTva55: tva && tva.eligible ? num(tva.max_purchase_price) : null,
        ptz: env ? num(env.ptz_amount) : 0,
        actionLogement: env ? num(env.action_logement_amount) : 0,
        monthly: env ? num(env.monthly_loan_payment) : 0,
        brsFee: env ? num(env.estimated_brs_fee) : 0,
        ownerCharges: env ? num(env.estimated_owner_charges_monthly) : 0,
        notary: env ? num(env.notary_fees) : 0,
        brokerFees: env ? num(env.broker_fees) : 0,
        upfrontFees: env ? num(env.notary_fees) + num(env.guarantee_upfront) + num(env.dossier_fees) + num(env.broker_fees) : 0,
        borrowed: env ? num(env.total_borrowed) : 0,
        downPayment: env ? num(env.down_payment_used) : 0,
        medianM2Top10: median(m2s),
        accessibleCount: byScore.filter((o) => Boolean(o[def.access])).length,
        stations: byScore.filter((o) => Boolean(o[def.access])),
      };
    }
    return out;
  }

  /** Piste principale + piste parallèle. En « auto », la surface achetable sur les meilleures gares décide. */
  function chooseRoutes(routes, choice) {
    const eligible = Object.values(routes).filter((r) => r.eligible);
    if (!eligible.length) {
      return { primary: 'ancien', parallel: null, reason: 'Aucune enveloppe n’est finançable avec le profil actuel : commencez par l’étape « Profil » et le rendez-vous bancaire.' };
    }
    const bySurface = [...eligible].sort((a, b) => num(b.medianM2Top10) - num(a.medianM2Top10) || (a.key === 'ancien' ? -1 : 1));
    let primary;
    let reason;
    if (choice && choice !== 'auto' && routes[choice]) {
      primary = routes[choice];
      reason = primary.eligible ? 'Piste choisie par vous.' : `Piste choisie par vous, mais non finançable aujourd’hui : ${primary.reason || 'voir l’onglet Crédit'}.`;
    } else {
      primary = bySurface[0];
      const second = bySurface[1];
      const gain = second && num(second.medianM2Top10) > 0 ? (num(primary.medianM2Top10) / num(second.medianM2Top10) - 1) * 100 : null;
      reason = `C’est la piste qui achète le plus de surface sur vos 10 meilleures gares (médiane ${fmtM2(primary.medianM2Top10)}${gain != null ? `, soit ${Math.round(gain)} % de plus que la piste ${second.label}` : ''}).`;
    }
    // Piste parallèle : jamais une seule piste. L'ancien est préféré à surface proche (marché le plus liquide).
    const others = bySurface.filter((r) => r.key !== primary.key);
    let parallel = others[0] || null;
    const ancien = others.find((r) => r.key === 'ancien');
    if (parallel && ancien && parallel.key !== 'ancien' && num(ancien.medianM2Top10) >= 0.9 * num(parallel.medianM2Top10)) {
      parallel = ancien;
    }
    return { primary: primary.key, parallel: parallel ? parallel.key : null, reason };
  }

  /**
   * Résumé du comparateur de banques (réponse de /api/bank-comparison, ou sa clé `comparison`).
   * Sans comparaison chargée, `decision` vaut `unknown` : les étapes de changement restent facultatives.
   */
  function summariseBank(raw) {
    const cmp = raw && raw.comparison ? raw.comparison : raw;
    const rec = cmp && cmp.recommendation;
    if (!rec) {
      return { available: false, decision: 'unknown', title: '', details: [], referenceName: 'La Banque Postale', bestName: null, gainHorizon: 0, gainTotal: 0, breakEven: null, threshold: 0, horizon: 0, offers: 0, completeOffers: 0 };
    }
    const results = Array.isArray(cmp.results) ? cmp.results : [];
    const ref = results.find((r) => r && r.is_reference) || null;
    const bestRaw = cmp.best_id ? results.find((r) => r && r.id === cmp.best_id) : null;
    const best = bestRaw && !bestRaw.is_reference ? bestRaw : null;
    const competitors = results.filter((r) => r && !r.is_reference);
    const decision = BANK_DECISIONS.includes(rec.decision) ? rec.decision : 'unknown';
    const breakEvenRaw = cmp.break_even_reference_rate_pct;
    return {
      available: true,
      decision,
      title: String(rec.title || ''),
      details: Array.isArray(rec.details) ? rec.details.map((d) => String(d)) : [],
      referenceName: (ref && String(ref.bank_name || '').trim()) || 'La Banque Postale',
      bestName: best ? String(best.bank_name || '').trim() || 'la meilleure offre' : null,
      gainHorizon: best ? num(best.gain_vs_reference_at_horizon) : 0,
      gainTotal: best ? num(best.gain_vs_reference) : 0,
      breakEven: breakEvenRaw == null || breakEvenRaw === '' ? null : num(breakEvenRaw),
      threshold: num(cmp.switch_threshold_eur),
      horizon: num(cmp.horizon_years),
      offers: competitors.length,
      completeOffers: competitors.filter((r) => r.complete).length,
    };
  }

  /* ------------------------------------------------------------------ modèle */

  function buildRoadmap(input) {
    const today = input.today || isoDate(new Date());
    const profile = input.profile || {};
    const progress = input.progress || {};
    const opportunities = input.opportunities || [];
    const listings = input.listings || [];
    const checklist = input.checklist || [];
    const warnings = [];

    const bank = summariseBank(input.bankComparison);
    const routes = analyseRoutes(input.envelopes, opportunities);
    const routeChoice = progress.route && (progress.route === 'auto' || ROUTES[progress.route]) ? progress.route : 'auto';
    const picked = chooseRoutes(routes, routeChoice);
    const R = routes[picked.primary];
    const P = picked.parallel ? routes[picked.parallel] : null;
    const usesPtz = picked.primary !== 'ancien' || (P && P.key !== 'ancien');

    // Date de départ enregistrée : ancre fixe des premières échéances (sinon elles glisseraient chaque jour)
    const start = parseIso(progress.start_date) && progress.start_date <= today ? progress.start_date : today;
    // Date cible de signature de l'acte
    const target = parseIso(progress.target_date) ? progress.target_date : addDays(start, DEFAULT_LEAD_DAYS);
    const targetIsDefault = !parseIso(progress.target_date);
    const lead = daysBetween(today, target);
    if (lead < MIN_LEAD_DAYS) {
      warnings.push(`Date cible dans ${lead} jours : c’est trop court. Comptez environ 1 mois pour faire valider votre budget par la banque, le temps de trouver le bien, puis un peu plus de 3 mois entre l’offre acceptée et l’acte. Repoussez la date ou attendez-vous à courir.`);
    }
    const loanOfferIssued = addDays(target, -SCHEDULE.loanOfferIssued);
    if (usesPtz && loanOfferIssued > PTZ_OFFER_DEADLINE) {
      warnings.push(`Avec une signature le ${fmtDate(target)}, l’offre de prêt serait émise vers le ${fmtDate(loanOfferIssued)}, après la fin du PTZ (offres émises jusqu’au ${fmtDate(PTZ_OFFER_DEADLINE)}). Une prolongation jusqu’en 2030 est votée par le Sénat mais pas encore définitive : avancez la date cible ou gardez un plan sans PTZ tant que la loi de finances 2027 n’est pas promulguée.`);
    }
    const offerYear = Number(loanOfferIssued.slice(0, 4));

    // Argent
    const savings = num(profile.total_savings);
    const cushion = num(profile.safety_cushion);
    const apport = Math.max(0, savings - cushion);
    const rent = num(profile.current_rent);
    const rate = num(profile.lbp_nominal_rate_pct);
    const years = num(profile.target_duration_years) || 25;
    const mainLoan = Math.max(0, R.borrowed - R.ptz - R.actionLogement);
    const saving10bp = rate > 0.1 ? totalInterest(mainLoan, rate, years) - totalInterest(mainLoan, rate - 0.1, years) : 0;
    const insGap = num(profile.insurance_rate_pct) - num(profile.delegation_insurance_rate_pct);
    const insuranceSaving = insGap > 0 ? (R.borrowed * insGap * years) / 100 : 0;
    const housingNow = rent + num(profile.current_tenant_insurance_monthly);
    const housingAfter = R.monthly + R.brsFee + R.ownerCharges;
    // Mode courtier : honoraires du moteur (montant du mandat ou estimation), déjà inclus dans les enveloppes
    const useBroker = Boolean(profile.use_broker);
    const brokerFee = useBroker ? R.brokerFees : 0;
    const brokerBreakEven = brokerFee > 0 && saving10bp > 0 ? Math.ceil((brokerFee / saving10bp) * 0.1 * 100 - 1e-9) / 100 : null;
    if (apport < R.upfrontFees && R.eligible) {
      warnings.push(`Votre apport mobilisable (${fmtEur(apport)}) ne couvre pas les frais de la piste ${R.label} (${fmtEur(R.upfrontFees)} : notaire, garantie, dossier${brokerFee > 0 ? ', courtier' : ''}). La banque demandera presque toujours que ces frais soient payés par l’apport.`);
    }
    if (savings > 0 && cushion < 3 * Math.max(housingAfter, rent)) {
      warnings.push(`Matelas de sécurité de ${fmtEur(cushion)} : moins de 3 mois de dépenses logement après achat (${fmtEur(housingAfter)}/mois). Visez au moins ${fmtEur(3 * Math.max(housingAfter, rent))}.`);
    }

    // Gares
    let stationPool = R.stations;
    if (!stationPool.length) {
      warnings.push(`Aucune gare n’est accessible en piste ${R.label} avec votre surface minimale (${fmtM2(profile.min_surface_m2)}) : classement par surface achetable à la place.`);
      const key = ROUTES[R.key].m2;
      stationPool = [...opportunities].sort((a, b) => num(b[key]) - num(a[key]));
    }
    const primaryStations = stationPool.slice(0, 3);
    const backupStations = stationPool.slice(3, 5);
    const m15Stations = [...opportunities]
      .filter((o) => (o.station.lines || []).includes('M15 Sud') && o.station.has_existing_rail_today)
      .sort((a, b) => num(b.score) - num(a.score))
      .slice(0, 4);

    // Annonces et checklist
    const statusCount = (s) => listings.filter((l) => l.status === s).length;
    const visited = statusCount('visite');
    const favourites = statusCount('favori');
    const bankDocs = checklist.filter((c) => /avant rdv/i.test(c.stage || ''));
    const bankDocsDone = bankDocs.filter((c) => c.completed).length;

    const ctx = {
      today, start, target, routes, R, P, picked, profile, apport, cushion, savings, rent, rate, years, mainLoan,
      saving10bp, insuranceSaving, housingNow, housingAfter, offerYear, loanOfferIssued, primaryStations,
      backupStations, m15Stations, visited, favourites, bankDocs, bankDocsDone, listings, bank, usesPtz,
      useBroker, brokerFee, brokerBreakEven, brokerFeeRule: brokerFeeRule(input.baremes), usury: usuryRule(input.baremes),
    };

    const phases = buildPhases(ctx).map((ph) => ({
      ...ph,
      steps: ph.steps.filter((s) => !s.routes || s.routes.includes(picked.primary) || (P && s.parallelToo && s.routes.includes(P.key))),
    }));

    // Avancement : les étapes facultatives (changement de banque non décidé) ne comptent ni dans le total, ni
    // dans les retards, ni dans la prochaine action — sauf si vous les cochez.
    const states = progress.steps || {};
    const letters = buildLetters(ctx);
    // Informations recueillies : chacune est saisie dans l'étape où la réponse arrive (après le courrier type)
    const facts = knownFacts(progress.facts);
    const locks = collectedLocks(facts);
    const refName = bank.referenceName;
    const factView = (f) => {
      const value = f.id in facts ? facts[f.id] : null;
      return {
        id: f.id,
        label: f.label,
        kind: f.kind,
        choices: f.kind === 'Choice' ? f.choices.map((ch) => ({ value: ch.value, label: f.id === 'loan-offer-bank' && ch.value === 'reference' ? refName : ch.label })) : null,
        value,
        display: formatFact(f.id, value, refName),
        input: inputValue(f, value),
        notes: factNotes(f.id, facts, ctx, locks),
      };
    };
    let total = 0;
    let done = 0;
    let overdue = 0;
    let next = null;
    for (const ph of phases) {
      for (const s of ph.steps) {
        const st = states[s.id] || {};
        s.optional = Boolean(s.optional);
        s.done = Boolean(st.done);
        s.doneAt = st.done_at || null;
        s.note = st.note || '';
        const saved = st.letters && typeof st.letters === 'object' ? st.letters : {};
        s.letters = (letters[s.id] || []).map((l) => {
          const edited = typeof saved[l.id] === 'string' && saved[l.id] !== l.body;
          return { ...l, example: l.body, body: edited ? saved[l.id] : l.body, edited };
        });
        s.facts = FACTS.filter((f) => f.steps.includes(s.id)).map(factView);
        s.overdue = !s.optional && !s.done && Boolean(s.due) && s.due < today;
        if (s.optional && !s.done) continue;
        total += 1;
        if (s.done) done += 1;
        if (s.overdue) overdue += 1;
        if (!s.done && (!next || (s.due && (!next.due || s.due < next.due)))) next = { ...s, phaseTitle: ph.title };
      }
    }

    // Vue d'ensemble pour l'onglet Crédit : ce qui est reçu, et ce qui reste attendu dans les étapes affichées
    const stepIndex = {};
    for (const ph of phases) {
      for (const st of ph.steps) stepIndex[st.id] = { id: st.id, title: st.title, due: st.due || null, dueLabel: st.dueLabel || '', done: st.done, optional: st.optional, phaseTitle: ph.title };
    }
    const lockedBy = {};
    for (const l of [...locks.profile, ...locks.vefa]) (lockedBy[l.fact] = lockedBy[l.fact] || []).push(LOCKED_FIELD_LABELS[l.field]);
    const collectedGroups = FACT_GROUPS.map((g) => ({
      id: g.id,
      title: g.title,
      items: FACTS.filter((f) => f.group === g.id)
        .map((f) => {
          const view = factView(f);
          const steps = f.steps.map((id) => stepIndex[id]).filter(Boolean);
          return { ...view, steps, replaces: lockedBy[f.id] || [], mayReplace: (f.locks || []).map((field) => LOCKED_FIELD_LABELS[field]) };
        })
        .filter((it) => it.value != null || it.steps.length),
    })).filter((g) => g.items.length);
    const collectedItems = collectedGroups.flatMap((g) => g.items);
    const collected = {
      groups: collectedGroups,
      received: collectedItems.filter((it) => it.value != null).length,
      expected: collectedItems.length,
      locks,
    };

    return {
      today,
      start,
      target,
      targetIsDefault,
      routeChoice,
      route: picked.primary,
      parallel: picked.parallel,
      routeReason: picked.reason,
      routes,
      bank,
      money: { savings, cushion, apport, rent, housingNow, housingAfter, rate, years, mainLoan, saving10bp, insuranceSaving, brokerFee, brokerBreakEven },
      useBroker,
      stations: { primary: primaryStations, backup: backupStations, m15: m15Stations },
      keyDates: buildKeyDates(ctx),
      warnings,
      phases,
      guardrails: buildGuardrails(ctx),
      boldMoves: buildBoldMoves(ctx),
      stats: { total, done, pct: total ? Math.round((done / total) * 100) : 0, overdue, next },
      collected,
    };
  }

  /* ------------------------------------------------------------------ dates clés */

  function buildKeyDates(c) {
    const T = c.target;
    const S = SCHEDULE;
    const preContract = addDays(T, -S.preContract);
    const list = [
      { date: c.today, label: 'Aujourd’hui', kind: 'info', detail: 'Point de départ de la feuille de route.' },
      { date: addDays(c.start, PRE_SEARCH_DUE.attestation), label: 'Accord de principe et attestation de financement', kind: 'milestone', detail: 'Avant votre première offre d’achat : ils prouvent au vendeur que vous pouvez financer. Ils n’engagent pas la banque ; la vraie demande de prêt se fera avec l’avant-contrat.' },
      { date: addDays(T, -S.offerAccepted), label: 'Offre d’achat acceptée', kind: 'milestone', detail: 'Au plus tard, pour tenir la date cible.' },
      { date: preContract, label: 'Avant-contrat signé', kind: 'milestone', detail: 'Compromis ou promesse (ancien), contrat de réservation (neuf, BRS). 10 jours de rétractation ; le délai de la condition de prêt court dès la signature.' },
      c.useBroker
        ? { date: addDays(T, -S.loanFiled), label: 'Dossier complet remis au courtier avec l’avant-contrat', kind: 'milestone', detail: `Exigez son accusé de réception daté : une demande adressée à un courtier vaut demande de prêt. La même semaine, votre demande à ${c.bank.referenceName}, en direct, et, si votre plan en compte un, le prêt Action Logement, à votre nom.` }
        : { date: addDays(T, -S.loanFiled), label: 'Demandes de prêt déposées avec l’avant-contrat', kind: 'milestone', detail: 'Banque actuelle, deux concurrentes, un courtier et Action Logement, la même semaine. Gardez la preuve datée : c’est elle qui vous protège si le prêt est refusé.' },
      { date: addDays(T, -S.loanOfferIssued), label: 'Émission de l’offre de prêt', kind: 'milestone', detail: `Maintenue 30 jours au moins. Le PTZ retiendra votre revenu fiscal de référence ${c.offerYear - 2} (avis d’imposition ${c.offerYear - 1}).` },
      { date: addDays(preContract, S.loanConditionDays), label: `Fin du délai de la condition de prêt (${S.loanConditionDays} jours)`, kind: 'deadline', detail: 'Si l’offre de prêt n’est pas émise d’ici là, demandez au notaire un avenant de prolongation, signé par le vendeur, avant cette date.' },
      { date: addDays(T, -S.loanOfferAccepted), label: 'Acceptation de l’offre de prêt', kind: 'milestone', detail: 'Pas avant le 11e jour suivant la réception (délai de réflexion légal de 10 jours).' },
      {
        date: IDF_FIRST_BUYER_OFFERS_END,
        label: 'Fin annoncée des offres « premier achat » en Île-de-France',
        kind: 'deadline',
        detail: 'Caisse d’Épargne Île-de-France : prêt Primo Jeunes à 0 % (moins de 36 ans éligibles au PTZ). Crédit Agricole d’Île-de-France : taux réduit premier achat jusqu’au 31/12/2026 inclus. Faites préciser par écrit si la date vaut pour la demande ou pour l’offre.',
      },
      {
        date: TARIFFS_2027,
        label: 'Nouvelles grilles tarifaires 2027',
        kind: 'info',
        detail: 'La Banque Postale : tenue de compte 2,15 €/mois (2,10 € en 2026), frais de dossier inchangés (1 % du prêt, minimum 500 €). Comparez chaque offre aux tarifs en vigueur à sa date d’émission.',
      },
      { date: T, label: 'Signature de l’acte authentique', kind: 'target', detail: 'Date cible, modifiable ci-dessus.' },
      { date: nextQuarterStart(c.today), label: 'Nouveau taux d’usure', kind: 'info', detail: 'Publié chaque trimestre par la Banque de France : votre TAEG doit rester en dessous.' },
      { date: M15_SUD_OPENING, label: 'Mise en service visée de la M15 Sud', kind: 'info', detail: 'Automne 2027, calendrier déjà repoussé plusieurs fois.' },
    ];
    if (c.picked.primary !== 'ancien' || (c.P && c.P.key !== 'ancien')) {
      const contractToOffer = S.preContract - S.loanOfferIssued;
      list.push({ date: addDays(PTZ_OFFER_DEADLINE, -(contractToOffer + 21)), label: 'Dernier moment confortable pour l’avant-contrat avec PTZ', kind: 'deadline', detail: `Comptez environ ${contractToOffer} jours entre l’avant-contrat et l’émission de l’offre de prêt (demandes, mise en concurrence, aides, assurance), plus 3 semaines de marge.` });
      list.push({ date: PTZ_OFFER_DEADLINE, label: 'Fin du PTZ (offres émises)', kind: 'deadline', detail: 'Prolongation jusqu’au 31/12/2030 votée par le Sénat le 24/11/2026 dans le budget 2027, mais pas encore définitive : tant que la loi de finances 2027 n’est pas promulguée, le 31/12/2027 reste la règle.' });
    }
    list.push({ date: ECO_PTZ_OFFER_DEADLINE, label: 'Fin de l’Éco-PTZ (offres émises)', kind: 'deadline', detail: 'Utile pour l’ancien à rénover.' });
    if (c.useBroker) {
      list.push({ date: addDays(c.start, BROKER_DUE.mandate), label: 'Mandat de courtage signé', kind: 'milestone', detail: 'Après l’accord de principe de votre banque, la comparaison écrite de 2 ou 3 courtiers et la vérification à l’ORIAS. Honoraires, moment du paiement, durée (jusqu’à l’offre de prêt) et exclusivité écrits dans le mandat.' });
    }
    const b = c.bank;
    if (b.decision === 'negotiate' || b.decision === 'switch') {
      list.push({
        date: addDays(T, -S.bankDecision),
        label: `Présenter l’offre ${b.bestName} à ${b.referenceName}`,
        kind: 'milestone',
        detail: b.breakEven != null ? `Objectif : ${fmtPct(b.breakEven)} au plus, à conditions identiques.` : 'Objectif : égaler le coût de l’offre concurrente (frais, garantie, assurance).',
      });
    }
    if (b.decision === 'switch') {
      list.push({ date: addDays(T, -S.newBankAgreement), label: `Accord écrit de ${b.bestName}`, kind: 'milestone', detail: 'Seulement si votre banque refuse de s’aligner. Gardez sa proposition comme solution de repli jusqu’à l’offre de prêt de la nouvelle banque.' });
    }
    return list.filter((d) => d.date >= c.today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /* ------------------------------------------------------------------ garde-fous et coups audacieux */

  function buildGuardrails(c) {
    return [
      'Jamais d’avant-contrat sans condition suspensive d’obtention de prêt chiffrée (montant, taux maximal, durée).',
      'Aucun nouveau crédit, même un paiement en 4 fois, jusqu’au déblocage des fonds : la banque revérifie avant l’offre.',
      'Pas de changement d’emploi, de démission ni de période d’essai avant la signature de l’acte.',
      `Le matelas de sécurité (${fmtEur(c.cushion)}) ne sert pas à l’achat. Jamais.`,
      'Aucune offre au-dessus de votre prix plafond, même après un coup de cœur : vous l’avez calculé à froid.',
      'Ne versez jamais d’argent au vendeur ni à l’agence : le dépôt de garantie va chez le notaire (séquestre) ou, dans le neuf, sur un compte spécial à votre nom. Une offre d’achat accompagnée d’un versement est nulle.',
      'Rien à payer à un courtier avant le versement effectif des fonds prêtés : c’est la loi (article L519-6 du Code monétaire et financier).',
      ...(c.useBroker
        ? ['Mode courtier : aucun mandat sans honoraires chiffrés, moment du paiement, durée et exclusivité écrits ; gardez le droit de solliciter vous-même votre banque, et exigez chaque proposition des banques par écrit.']
        : []),
      'Ne fermez pas votre compte actuel avant le dernier prélèvement : un rejet le mois de l’achat coûte des frais et fait mauvais effet.',
      `Avec PTZ : offre de prêt émise au plus tard le ${fmtDate(PTZ_OFFER_DEADLINE)}.`,
    ];
  }

  function buildBoldMoves(c) {
    const moves = [];
    const n = c.routes.neuf;
    const b = c.routes.brs;
    const a = c.routes.ancien;
    if (b.eligible) {
      moves.push({
        id: 'bold-brs',
        title: 'Le BRS : plus de surface pour la même mensualité',
        pitch: `En bail réel solidaire vous n’achetez que les murs, le terrain reste à un organisme de foncier solidaire contre une redevance mensuelle. Budget ${fmtEur(b.maxPrice)} avec ${fmtEur(b.ptz)} de PTZ${b.medianM2Top10 && a.medianM2Top10 ? `, soit ${fmtM2(b.medianM2Top10)} en médiane sur vos 10 meilleures gares, contre ${fmtM2(a.medianM2Top10)} dans l’ancien` : b.medianM2Top10 ? `, soit ${fmtM2(b.medianM2Top10)} en médiane sur vos 10 meilleures gares` : ''}.`,
        risk: 'Revente à prix encadré, à un ménage sous plafonds de ressources ; résidence principale obligatoire ; offre rare : il faut s’inscrire tôt.',
      });
    }
    if (n.eligible) {
      moves.push({
        id: 'bold-tva',
        title: 'Le combo neuf : TVA 5,5 % + PTZ + Action Logement',
        pitch: `Près d’un quartier prioritaire, la TVA tombe de 20 % à 5,5 %, soit environ 12 % de moins sur le prix. Votre enveloppe neuf : ${fmtEur(n.maxPriceTva55 || n.maxPrice)} dont ${fmtEur(n.ptz)} de PTZ${n.actionLogement ? ` et ${fmtEur(n.actionLogement)} d’Action Logement à 1 %` : ''}. Le neuf coûte aussi moins cher en notaire (environ 2 à 3 % au lieu de 7 à 8 %).`,
        risk: 'Éligibilité TVA 5,5 % vérifiée à l’adresse exacte et sous plafonds de ressources ; délai de livraison ; intérêts intercalaires pendant la construction.',
      });
    }
    if (c.m15Stations.length) {
      moves.push({
        id: 'bold-m15',
        title: 'Acheter la double desserte avant l’ouverture de la M15 Sud',
        pitch: `Ces gares ont déjà un métro ou un RER aujourd’hui et gagneront la M15 Sud à l’automne 2027 : ${c.m15Stations.map((o) => `${o.station.name} (${fmtEur(o.station.median_t2_price_per_m2)}/m²)`).join(', ')}. Vous achetez au prix d’aujourd’hui un quartier qui sera mieux relié demain, sans dépendre du chantier pour vos trajets.`,
        risk: 'Une partie de la hausse est souvent anticipée avant l’ouverture, et la date a déjà glissé plusieurs fois : n’achetez pas sur la seule promesse de la M15.',
      });
    }
    moves.push({
      id: 'bold-passoire',
      title: 'La passoire thermique décotée + Éco-PTZ',
      pitch: `Un T2 classé F ou G se négocie avec une forte décote : classé G, il ne peut plus être loué depuis le 1er janvier 2025 ; classé F, il ne le pourra plus à partir de 2028. Achetez-le moins cher, puis financez l’isolation, les fenêtres ou le chauffage avec un Éco-PTZ (jusqu’à 50 000 € à 0 %, offres jusqu’au ${fmtDate(ECO_PTZ_OFFER_DEADLINE)}) et MaPrimeRénov’. En zone A, le PTZ ne finance pas l’ancien du marché libre : l’Éco-PTZ est alors le seul prêt à 0 % possible.`,
      risk: 'Devis d’artisans RGE obligatoires avant l’offre ; travaux de façade ou de toiture soumis au vote de la copropriété ; bien compter le reste à charge.',
    });
    moves.push({
      id: 'bold-dossier',
      title: 'Le dossier d’acheteur prioritaire',
      pitch: 'Arrivez à chaque visite avec l’attestation de financement et le dossier complet. À prix égal, le vendeur choisit l’acheteur qui ne fera pas capoter la vente : c’est votre meilleur argument pour négocier.',
      risk: 'L’attestation doit être récente (moins de 3 mois) et cohérente avec le prix proposé.',
    });
    if (c.saving10bp > 0) {
      const b = c.bank;
      const target = (b.decision === 'negotiate' || b.decision === 'switch') && b.breakEven != null
        ? ` Votre comparateur donne la cible exacte : ${fmtPct(b.breakEven)} au plus chez ${b.referenceName} pour égaler ${b.bestName}.`
        : '';
      moves.push({
        id: 'bold-banque',
        title: 'Négocier la banque au dixième de point',
        pitch: `Sur votre prêt principal (${fmtEur(c.mainLoan)} sur ${c.years} ans à ${fmtPct(c.rate)}), chaque 0,10 point gagné vaut ${fmtEur(c.saving10bp)} d’intérêts. Une offre concurrente écrite est le seul argument qui fait bouger un taux.${target}${c.insuranceSaving > 0 ? ` L’assurance déléguée vous fait gagner au moins ${fmtEur(c.insuranceSaving)} de plus.` : ''}`,
        risk: 'Comparer le coût réel sur votre durée de détention (onglet Banques : intérêts, assurance, garantie nette, frais, indemnités à la revente), pas le seul taux nominal. Une offre moins chère mais sans modulation ni transfert peut coûter plus cher si votre vie change.',
      });
    }
    if (c.useBroker && c.brokerFee > 0) {
      moves.push({
        id: 'bold-courtier',
        title: 'Faire travailler le courtier contre votre banque',
        pitch: `Gardez ${c.bank.referenceName} en lice et donnez au courtier un objectif chiffré : ses ${fmtEur(c.brokerFee)} d’honoraires sont remboursés à partir de ${c.brokerBreakEven != null ? fmtPts(c.brokerBreakEven) : 'quelques centièmes de point'} de taux gagné sur votre prêt principal. Sa meilleure proposition écrite devient votre argument pour faire baisser votre banque, et inversement.`,
        risk: 'Un mandat exclusif peut vous interdire de solliciter d’autres courtiers, voire votre banque : lisez la clause avant de jouer sur les deux tableaux. Comparez toujours honoraires compris (onglet Banques).',
      });
    }
    if (c.bank.decision === 'switch') {
      moves.push({
        id: 'bold-switch',
        title: `Changer de banque pour ${c.bank.bestName}`,
        pitch: `${c.bank.title}. La mise en concurrence a payé : si ${c.bank.referenceName} refuse de s’aligner, suivez le chapitre « Changer de banque ? » de la feuille de route, étape par étape, sans lâcher votre accord actuel avant l’offre de prêt de la nouvelle banque.`,
        risk: 'Nouvelle garantie, nouvelle validation de l’assurance, nouveau compte : chaque étape prend quelques jours. Lancez-les tôt pour ne pas dépasser le délai de la condition suspensive.',
      });
    }
    return moves;
  }

  /* ------------------------------------------------------------------ phases et étapes */

  function stationLine(o) {
    const st = o.station || {};
    const q = st.dvf_t2_q1_price_per_m2 && st.dvf_t2_q3_price_per_m2 ? ` (Q1–Q3 ${fmtEur(st.dvf_t2_q1_price_per_m2)}–${fmtEur(st.dvf_t2_q3_price_per_m2)})` : '';
    const minutes = Number.isFinite(Number(st.minutes_to_paris_center)) ? ` · ${st.minutes_to_paris_center} min de Paris` : '';
    return `${st.name || st.id || 'Gare'} — ${(st.lines || []).join(' · ')}${minutes} · DVF ${fmtEur(st.median_t2_price_per_m2)}/m²${q} · score ${num(o.score)}`;
  }

  /** Paragraphe d'introduction du chapitre « Changer de banque ? », selon le verdict de l'onglet Banques. */
  function bankVerdictIntro(b) {
    const ref = b.referenceName;
    switch (b.decision) {
      case 'switch':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Le gain dépasse le seuil retenu (${fmtEur(b.threshold)}) : présentez d’abord l’offre à ${ref} ; si elle refuse de s’aligner, les étapes de changement ci-dessous deviennent votre chemin. Elles sont datées et comptent dans votre avancement.`;
      case 'negotiate':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Le gain existe mais reste sous le seuil retenu (${fmtEur(b.threshold)}) : servez-vous de l’offre pour faire baisser ${ref}. Les étapes de changement restent facultatives et ne comptent pas dans votre avancement.`;
      case 'stay':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Aucune offre saisie ne fait mieux sur votre durée de détention : les étapes de changement restent facultatives. Gardez les offres concurrentes, elles servent encore à négocier les frais.`;
      case 'incomplete':
        return `Comparaison à compléter dans l’onglet Banques${b.details.length ? ` : ${b.details[0]}` : '.'} Tant qu’aucune offre écrite ne justifie un changement, les étapes de changement restent facultatives.`;
      default:
        return 'L’onglet Banques n’a pas encore été ouvert : saisissez-y les offres écrites reçues pour obtenir un verdict chiffré. D’ici là, les étapes de changement restent facultatives.';
    }
  }

  /** Chapitre « Courtier : choisir et mandater » (mode courtier activé dans le profil). */
  function brokerPhase(c) {
    const R = c.R;
    const ref = c.bank.referenceName;
    const fee = c.brokerFee;
    const hasLoan = c.R.borrowed > 0;
    // Le courtier ne dépose rien avant l'avant-contrat : son mandat doit courir jusqu'à l'acceptation de l'offre de prêt.
    const preContract = addDays(c.target, -SCHEDULE.preContract);
    const mandateEnd = addDays(c.target, -SCHEDULE.loanOfferAccepted);
    // Un mandat de 3 mois signé à la date prévue ici expire-t-il avant l'avant-contrat ?
    const threeMonths = parseIso(addDays(c.start, BROKER_DUE.mandate));
    threeMonths.setMonth(threeMonths.getMonth() + 3);
    const threeMonthsExpired = isoDate(threeMonths) < preContract;
    let feeTxt;
    if (fee > 0) {
      feeTxt = `${fmtEur(fee)} d’honoraires${c.profile.broker_fees_negotiated ? ', montant de votre mandat' : `, estimation prudente des barèmes (${c.brokerFeeRule}) à remplacer par le montant de votre mandat dans le profil`}`;
    } else if (!hasLoan) {
      feeTxt = 'aucun honoraire tant que votre plan ne comporte pas de prêt';
    } else if (c.profile.broker_fees_negotiated) {
      feeTxt = `${fmtEur(0)} d’honoraires selon le montant saisi pour votre mandat : vérifiez-le dans le profil. Un courtier qui ne vous facture rien est payé par les banques, et doit vous dire par écrit combien (article R519-26 du Code monétaire et financier)`;
    } else {
      feeTxt = `${fmtEur(0)} d’honoraires selon l’estimation des barèmes (${c.brokerFeeRule}) : vérifiez-la dans l’onglet Barèmes`;
    }
    return {
      id: 'p2-courtier',
      title: 'Courtier : choisir et mandater',
      window: { start: addDays(c.start, 7), end: addDays(c.start, BROKER_DUE.study) },
      goal: 'Un courtier immatriculé, un mandat clair et chiffré, et votre banque gardée comme point de comparaison.',
      intro: [
        'Vous avez choisi le mode courtier : un intermédiaire en opérations de banque, immatriculé à l’ORIAS, présentera votre dossier à plusieurs banques et négociera pour vous. Il ne change pas l’ordre de l’achat : il étudie votre budget maintenant, mais ne dépose vos demandes de prêt qu’avec l’avant-contrat signé, comme vous l’auriez fait vous-même.',
        `Ordre conseillé : 1. l’accord de principe de ${ref}, obtenu vous-même (chapitre précédent) ; 2. pendant qu’elle étudie votre dossier, les questions écrites à 2 ou 3 courtiers et la vérification ORIAS ; 3. le mandat, une fois l’accord de principe en main : vous savez alors ce que le courtier doit battre, et c’est avant de signer que ses honoraires se négocient ; 4. son étude, qui recoupe votre budget. ${ref} reste à vous : vous la sollicitez vous-même, le courtier sollicite les autres banques, et vous lui dites par écrit lesquelles vous gardez, pour qu’aucune ne reçoive votre dossier deux fois.`,
        `Ce qu’il vous coûte : ${feeTxt}. Ces honoraires sont déjà inclus dans vos budgets, vos plans de financement et le TAEG ; ils ne peuvent être payés qu’après le versement effectif des fonds, le jour de l’acte (article L519-6 du Code monétaire et financier).`,
        c.brokerBreakEven != null
          ? `Ce qu’il vaut : sur votre prêt principal (${fmtEur(c.mainLoan)} sur ${c.years} ans à ${fmtPct(c.rate)}), chaque 0,10 point vaut ${fmtEur(c.saving10bp)} d’intérêts. Le courtier est rentable s’il obtient au moins ${fmtPts(c.brokerBreakEven)} de taux de moins que ${ref}, à conditions égales, ou l’équivalent en frais de dossier, garantie ou assurance. En dessous, c’est le temps gagné que vous payez.`
          : 'Ce qu’il vaut : renseignez votre taux nominal et votre durée dans le profil pour calculer le gain de taux qui rembourse ses honoraires.',
        'Le guide complet (déroulement, grille de choix, services possibles, règles qui vous protègent) est dans les onglets Banques et Crédit. Chaque étape ci-dessous a son courrier prêt à envoyer, à compléter aux endroits entre crochets.',
      ],
      steps: [
        {
          id: 'courtier-comparer',
          title: 'Interroger 2 ou 3 courtiers par écrit, avec les mêmes questions',
          kind: 'must',
          due: addDays(c.start, BROKER_DUE.questions),
          why: 'Des réponses écrites aux mêmes questions se comparent ; un taux « à partir de » affiché sur un site ne dit rien de votre dossier.',
          details: [
            'Les honoraires sont libres : ils varient selon le courtier et la complexité du dossier, du forfait à un pourcentage du montant emprunté (autour de 1 % selon la Caisse d’Épargne). Ils se négocient avant la signature du mandat, jamais après.',
            'Ce qui distingue vraiment deux courtiers : les banques qu’ils sollicitent (votre piste a-t-elle besoin d’une banque qui distribue le PTZ, finance la VEFA ou le BRS ?), le moment où leurs honoraires deviennent dus, et l’exclusivité qu’ils demandent.',
          ],
          actions: [
            'Envoyer le courrier ci-dessous à 2 ou 3 courtiers (réseau d’agences, courtier en ligne, courtier indépendant recommandé), sans attendre l’accord de principe : une question écrite n’engage à rien.',
            `Indiquer votre projet sans votre plafond : piste ${R.long}, signature visée en ${fmtMonth(c.target)}.`,
            'Reporter les réponses dans vos notes, question par question, et écarter tout courtier qui refuse de répondre par écrit.',
          ],
          proof: 'Réponses écrites de 2 ou 3 courtiers.',
          pitfalls: ['Signer un mandat au premier rendez-vous, avant d’avoir comparé.', 'Comparer des courtiers sur un taux affiché plutôt que sur leurs banques, leurs honoraires et leurs clauses.'],
          tab: 'banks',
        },
        {
          id: 'courtier-orias',
          title: 'Vérifier l’immatriculation ORIAS du courtier retenu',
          kind: 'check',
          due: addDays(c.start, BROKER_DUE.orias),
          why: 'Un intermédiaire en opérations de banque doit être immatriculé au registre de l’ORIAS ; sans immatriculation, il n’est ni contrôlé ni autorisé à exercer.',
          details: [
            'Le registre est public. La catégorie à trouver est « courtier en opérations de banque et en services de paiement » (COBSP). Un courtier qui propose aussi l’assurance emprunteur doit en plus être immatriculé comme intermédiaire en assurance.',
          ],
          actions: [
            'Chercher le nom de la société ou son numéro ORIAS sur orias.fr et vérifier la catégorie COBSP et la date d’immatriculation.',
            'Vérifier que le numéro figure sur ses documents (site, mandat, courriels).',
          ],
          proof: 'Capture de la fiche ORIAS du courtier, conservée.',
          pitfalls: ['Se fier au logo d’un réseau : chaque agence ou mandataire doit avoir sa propre immatriculation.'],
          links: [{ label: 'Registre ORIAS', url: 'https://www.orias.fr/' }],
        },
        {
          id: 'courtier-mandat',
          title: 'Signer un mandat de courtage clair et chiffré',
          kind: 'must',
          due: addDays(c.start, BROKER_DUE.mandate),
          why: `Le mandat fixe ce que vous paierez et à quelles conditions : ce qui n’y est pas écrit se discute trop tard. Signé avec l’accord de principe de ${ref} en main, il se négocie face à un objectif chiffré.`,
          details: [
            'Le mandat autorise le courtier à présenter votre dossier aux banques et à leur transmettre vos documents. Ses frais et sa rémunération doivent être convenus avec vous par écrit (ou sur un autre support durable) avant qu’il ne commence à travailler sur votre dossier ; il doit aussi vous dire s’il est payé par la banque pour votre prêt, et combien ou selon quel calcul (article R519-26 du Code monétaire et financier).',
            'Aucune somme ne peut être exigée avant le versement effectif des fonds prêtés (article L519-6, règle maintenue par la réforme du 20 novembre 2026). Un courtier qui demande un acompte ou des « frais d’ouverture de dossier » avant enfreint la loi : refusez. Seule exception : un service de conseil indépendant (article L519-6-1), qui compare un nombre suffisant de crédits du marché et n’est payé que par vous, jamais par une banque (articles L313-14 et L313-15 du Code de la consommation) ; son prix vous est indiqué par écrit avant de le commander.',
            'Certaines clauses rendent les honoraires dus même si vous obtenez vous-même votre prêt pendant le mandat, ou si vous refusez une offre conforme qu’il a obtenue. Ce n’est pas forcément illégal : c’est à négocier avant de signer.',
            `Durée : le courtier ne dépose vos demandes qu’avec l’avant-contrat, prévu vers le ${fmtDate(preContract)} dans votre calendrier${threeMonthsExpired ? ' ; un mandat de 3 mois signé à la date prévue ici aurait expiré avant' : ''}. Faites-le courir jusqu’à l’acceptation de l’offre de prêt (vers le ${fmtDate(mandateEnd)}), sans reconduction tacite, ou faites prévoir une prolongation par écrit si votre recherche dure. Plus il est long, moins il doit être exclusif : au plus, une exclusivité limitée aux autres courtiers. Autre possibilité : ne le signer qu’une fois votre offre d’achat acceptée, l’accord de principe de votre banque suffisant pour chercher ; l’étude du courtier attend alors ce moment.`,
          ],
          actions: [
            `Ne le signer qu’avec l’accord de principe de ${ref} en main, et donner au courtier un objectif : faire mieux, à conditions égales${c.brokerBreakEven != null ? ` (au moins ${fmtPts(c.brokerBreakEven)} de taux en moins pour rembourser ses honoraires)` : ''}.`,
            `Faire écrire dans le mandat : le montant ou le calcul exact des honoraires et leur base (prêt principal seul ou montant total), leur exigibilité au versement des fonds, la durée (jusqu’au ${fmtDate(mandateEnd)} au moins, sans reconduction tacite), l’exclusivité et les conditions de résiliation.`,
            `Garder le droit de solliciter vous-même ${ref}, et d’obtenir la liste des banques consultées et chaque proposition écrite.`,
            'Reporter le montant des honoraires dans le profil (onglet Crédit, partie « 5. Mode courtier » : montant, puis case « J’ai le montant écrit de mon mandat ») : tous les budgets sont recalculés.',
          ],
          proof: 'Mandat signé, honoraires reportés dans le profil.',
          pitfalls: ['Un mandat exclusif long, reconduit tacitement.', 'Des honoraires calculés sur le montant total (PTZ et Action Logement compris) sans l’avoir vu.'],
          tab: 'finance',
        },
        {
          id: 'courtier-etude',
          title: 'Faire chiffrer votre budget par le courtier et le confronter à votre banque',
          kind: 'must',
          due: addDays(c.start, BROKER_DUE.study),
          why: 'Deux études qui concordent rendent votre budget solide ; un écart doit s’expliquer avant la première offre d’achat.',
          details: [
            'Comme la banque, le courtier calcule votre capacité d’emprunt (35 % d’endettement au plus, assurance comprise) et peut vous remettre une attestation de faisabilité. Elle n’engage aucun prêteur : elle prouve seulement au vendeur que votre achat a été étudié.',
          ],
          actions: [
            `Comparer son plafond à celui de l’accord de principe de ${ref} et au budget de l’application (${fmtEur(R.maxPrice)} en piste ${R.label}, honoraires inclus).`,
            `Lui demander une attestation au montant de chaque offre d’achat seulement si ${ref} ne réédite pas la sienne à ce montant : une seule attestation par offre suffit.`,
          ],
          proof: 'Étude écrite du courtier, comparée à l’accord de principe de votre banque.',
          pitfalls: ['Retenir le plafond le plus élevé sans comprendre l’écart (durée, taux, aides supposées).'],
          tab: 'finance',
        },
      ],
    };
  }

  /* ------------------------------------------------------------------ demandes écrites */

  /** Canaux d'envoi affichés au-dessus de chaque courrier. */
  const CHANNEL = {
    email: 'E-mail (gardez l’envoi)',
    emailOrMail: 'E-mail ou courrier, en gardant une trace datée',
    /** Aucun texte relu ne l'impose pour ces courriers : elle prouve la date d'envoi et de réception. */
    lrar: 'Lettre recommandée avec avis de réception (conseillée : elle prouve la date)',
    online: 'Formulaire de suivi en ligne ou e-mail, en gardant une copie',
    handOrEmail: 'Remise en main propre ou e-mail',
  };

  /**
   * Courriers types de chaque étape qui demande un écrit, personnalisés avec le profil, la piste et les dates.
   * Les passages entre crochets restent à compléter. Renvoie { idÉtape: [{ id, title, to, channel, body }] }.
   */
  function buildLetters(c) {
    const p = c.profile || {};
    const R = c.R;
    const P = c.P;
    const T = c.target;
    const S = SCHEDULE;
    const B = c.bank;
    const ref = B.referenceName;
    const best = B.bestName || '[nom de la nouvelle banque]';
    const name = String(p.display_name || '').trim() || '[Vos prénom et nom]';
    const sign = `${name}\n[Téléphone]\n[Adresse e-mail]`;
    const years = c.years;
    const rateMax = c.rate > 0 ? fmtPct(c.rate + 0.3) : '[taux maximal] %';
    const alEligible = Boolean(p.private_sector_action_logement);
    const offPlanRoute = R.key !== 'ancien' ? R : P && P.key !== 'ancien' ? P : null;
    const ancien = c.routes.ancien;
    const preContract = addDays(T, -S.preContract);
    const conditionEnd = addDays(preContract, S.loanConditionDays);
    const montageParts = (r, article) => {
      const a = article ? 'un ' : '';
      const main = Math.max(0, r.borrowed - r.ptz - r.actionLogement);
      const parts = [`${a}prêt principal de ${fmtEur(main)}`];
      if (r.ptz > 0) parts.push(`${a}PTZ de ${fmtEur(r.ptz)}`);
      if (alEligible && r.actionLogement > 0) parts.push(`${a}prêt Action Logement de ${fmtEur(r.actionLogement)}`);
      return parts;
    };
    /** « prêt principal de X, PTZ de Y » : après deux-points ou entre parenthèses. */
    const montage = (r) => montageParts(r, false).join(', ');
    /** « un prêt principal de X, un PTZ de Y et un prêt Action Logement de Z » : dans une phrase. */
    const montagePhrase = (r) => {
      const parts = montageParts(r, true);
      return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} et ${parts[parts.length - 1]}` : parts[0];
    };
    const lines = (...xs) => xs.filter((x) => x !== null && x !== undefined && x !== false).join('\n');
    const rfrLine = p.rfr_n_minus_2 != null && num(p.rfr_n_minus_2) > 0
      ? `revenu fiscal de référence ${c.offerYear - 2} : ${fmtEur(p.rfr_n_minus_2)} [à vérifier sur l’avis d’imposition]`
      : `revenu fiscal de référence ${c.offerYear - 2} : [montant]`;
    const household = Math.max(1, num(p.household_size) || 1);
    const householdTxt = household === 1 ? 'foyer d’une personne' : `foyer de ${household} personnes`;
    const income = num(p.monthly_net_before_tax);
    const incomeTxt = income > 0 ? fmtEur(income) : '[revenus nets mensuels] €';
    // Avant-contrat : compromis (ancien) ou contrat de réservation (neuf, BRS) ; ouvert tant que deux pistes de nature différente sont suivies
    const isAncien = (r) => r.key === 'ancien';
    const contractSigned = P && isAncien(P) !== isAncien(R)
      ? '[un compromis de vente / un contrat de réservation]'
      : isAncien(R) ? 'un compromis de vente' : 'un contrat de réservation';
    const stations = c.primaryStations.map((o) => (o.station && o.station.name) || '').filter(Boolean);
    const out = {};
    const add = (stepId, letter) => {
      (out[stepId] = out[stepId] || []).push(letter);
    };

    // --- Budget validé
    add('rdv-banque', {
      id: 'accord-principe',
      title: 'Demande d’accord de principe écrit',
      to: `Votre conseiller ${ref}`,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Demande d’accord de principe écrit pour l’achat de ma résidence principale',
        '',
        'Madame, Monsieur,',
        '',
        `Je prépare l’achat de ma résidence principale en Île-de-France${p.is_first_time_buyer === false ? '' : ' (premier achat)'} et souhaite faire étudier ma capacité d’emprunt avant de commencer mes recherches.`,
        '',
        'Projet à chiffrer :',
        `- piste principale : ${R.long}, prix d’achat visé jusqu’à ${fmtEur(R.maxPrice)} ;`,
        P ? `- piste étudiée en parallèle : ${P.long}, jusqu’à ${fmtEur(P.maxPrice)} ;` : null,
        `- montage envisagé : ${montage(R)}, sur ${years} ans ;`,
        `- apport personnel : ${fmtEur(c.apport)} (mon épargne de précaution est conservée à part).`,
        '',
        'Pourriez-vous me remettre par écrit :',
        '1. le montant maximal que vous êtes prêts à financer, la durée et le montage retenus ;',
        '2. le taux nominal indicatif, le TAEG et la mensualité, assurance comprise ;',
        '3. la garantie proposée et son coût : caution d’un organisme (Crédit Logement ou autre) ou hypothèque ;',
        '4. les frais de dossier ;',
        '5. la fiche standardisée d’information sur l’assurance emprunteur, avec vos critères d’équivalence ;',
        '6. une attestation de financement une fois l’étude faite.',
        '',
        'Je joins les pièces de mon dossier : [liste des pièces jointes].',
        'Je suis disponible pour un rendez-vous : [vos disponibilités].',
        '',
        'Je vous remercie par avance et vous prie d’agréer, Madame, Monsieur, mes salutations distinguées.',
        '',
        sign
      ),
    });
    add('attestation-financement', {
      id: 'attestation',
      title: 'Demande d’attestation de financement',
      to: `Votre conseiller ${ref}`,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Demande d’attestation de financement',
        '',
        'Madame, Monsieur,',
        '',
        `Suite à l’étude de mon dossier [et à notre rendez-vous du (date)], pourriez-vous m’établir une attestation de financement pour l’achat de ma résidence principale, à un prix de ${fmtEur(R.maxPrice)} au plus (frais de notaire et de garantie en plus), financé par ${montagePhrase(R)}, sur ${years} ans ?`,
        '',
        'Elle sera jointe à mes offres d’achat. Si possible, je souhaiterais pouvoir la faire rééditer au montant exact de chaque offre, afin de ne pas révéler mon budget maximal au vendeur.',
        '',
        'Je vous remercie par avance. Bien cordialement,',
        '',
        sign
      ),
    });

    // --- Ciblage et chasse
    if (R.key === 'neuf' || (P && P.key === 'neuf')) {
      add('neuf-programmes', {
        id: 'promoteur-tva',
        title: 'Questions écrites au promoteur (TVA 5,5 %, lots, livraison)',
        to: 'Service commercial du promoteur',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Programme [nom du programme] – lots T2, TVA à 5,5 % et conditions',
          '',
          'Madame, Monsieur,',
          '',
          'Je recherche un T2 pour ma résidence principale et votre programme [nom, adresse] m’intéresse. Pourriez-vous me confirmer par écrit :',
          '1. si le programme est éligible à la TVA à taux réduit de 5,5 % (quartier prioritaire de la politique de la ville ou périmètre autour) et sous quelles conditions de ressources ;',
          '2. la liste des T2 disponibles : prix TTC, surface habitable, étage, orientation, place de parking incluse ou non ;',
          '3. la date de livraison prévue et la date prévue de l’acte de vente ;',
          '4. la garantie financière d’achèvement du programme ;',
          '5. l’échéancier des appels de fonds ;',
          '6. les gestes commerciaux possibles (frais de notaire, parking, options).',
          '',
          `Ma situation : ${householdTxt}, ${rfrLine}.`,
          '',
          'Je vous remercie par avance. Bien cordialement,',
          '',
          sign
        ),
      });
    }
    if (R.key === 'brs' || (P && P.key === 'brs')) {
      add('neuf-programmes', {
        id: 'ofs-inscription',
        title: 'Inscription auprès d’un organisme de foncier solidaire (BRS)',
        to: 'Organisme de foncier solidaire, ou service habitat de la mairie',
        channel: CHANNEL.emailOrMail,
        body: lines(
          'Objet : Inscription – achat de ma résidence principale en bail réel solidaire',
          '',
          'Madame, Monsieur,',
          '',
          `Je souhaite acheter ma résidence principale en bail réel solidaire et vous demande de m’inscrire sur la liste des candidats à vos prochaines commercialisations${stations.length ? `, en priorité près de : ${stations.join(', ')}` : ', en priorité sur [communes ciblées]'}.`,
          '',
          `Ma situation : ${householdTxt}, ${rfrLine}${p.is_first_time_buyer === false ? '' : ', premier achat'}.`,
          '',
          'Pourriez-vous m’indiquer les programmes en cours ou à venir, les plafonds de ressources applicables, le montant de la redevance mensuelle et la formule de prix de revente ?',
          '',
          'Je vous remercie par avance. Bien cordialement,',
          '',
          sign
        ),
      });
    }
    add('docs-copro', {
      id: 'documents-copro',
      title: 'Demande des documents de copropriété avant l’offre',
      to: 'Agence ou vendeur',
      channel: CHANNEL.email,
      body: lines(
        'Objet : [adresse du bien] – documents de copropriété avant offre',
        '',
        'Bonjour,',
        '',
        'Le bien situé [adresse, lot] m’intéresse et j’envisage de faire une offre. Avant de la formuler, pourriez-vous me transmettre :',
        '- le règlement de copropriété et l’état descriptif de division ;',
        '- la fiche synthétique de la copropriété ;',
        '- les procès-verbaux des assemblées générales des 3 dernières années ;',
        '- le montant des charges courantes des 2 derniers exercices et le budget prévisionnel ;',
        '- le plan pluriannuel de travaux ou le diagnostic technique global, s’ils existent, et le montant du fonds de travaux ;',
        '- le carnet d’entretien ;',
        '- les travaux votés ou envisagés et la quote-part du lot ;',
        '- le dernier avis de taxe foncière.',
        '',
        'Ces documents doivent de toute façon m’être remis au plus tard à la signature de l’avant-contrat (article L721-2 du Code de la construction et de l’habitation) : les avoir dès maintenant me permettra de faire une offre ferme et rapide.',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });

    // --- Offre et négociation
    add('negocier-faits', {
      id: 'argumentaire',
      title: 'Éléments écrits à l’appui de votre offre',
      to: 'Agent immobilier ou vendeur',
      channel: CHANNEL.email,
      body: lines(
        'Objet : [adresse du bien] – éléments à l’appui de mon offre',
        '',
        'Bonjour,',
        '',
        'Comme convenu, voici les éléments sur lesquels repose mon offre de [montant] € :',
        '- ventes comparables publiées par l’État (DVF, app.dvf.etalab.gouv.fr) : [adresse, date, surface, prix au m²] ; [adresse, date, surface, prix au m²] ;',
        '- travaux à prévoir : [nature, montant du devis joint] ;',
        '- copropriété : [travaux votés ou à venir, quote-part du lot] ;',
        '- diagnostic de performance énergétique : classe [lettre] ;',
        '- durée de mise en vente : [nombre] semaines.',
        '',
        'Mon financement est prêt : vous trouverez ci-joint mon attestation de financement, datée de moins de 3 mois.',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });
    add('offre-ecrite', {
      id: 'offre-achat',
      title: 'Offre d’achat écrite',
      to: 'Vendeur (par l’intermédiaire de l’agence le cas échéant)',
      channel: CHANNEL.handOrEmail,
      body: lines(
        name,
        '[Votre adresse]',
        '',
        'À l’attention de [nom du vendeur], [par l’intermédiaire de l’agence (nom)]',
        '',
        'Objet : Offre d’achat – [adresse complète du bien, numéro de lot]',
        '',
        'Madame, Monsieur,',
        '',
        'Je vous fais une offre d’achat pour le bien désigné ci-dessus, au prix de [montant en chiffres] € ([montant en lettres] euros), [honoraires d’agence inclus / à la charge du vendeur].',
        '',
        'Cette offre est faite aux conditions suivantes :',
        `- obtention d’un ou plusieurs prêts immobiliers d’un montant total de [montant : prix offert + frais − apport, jamais votre plafond] € au plus, sur ${years} ans, au taux nominal maximal de ${rateMax} hors assurance ;`,
        '- signature de l’avant-contrat au plus tard le [date], chez [votre notaire] ;',
        `- signature de l’acte authentique au plus tard le ${fmtDate(T)} ;`,
        '- [autres conditions : documents de copropriété, diagnostics].',
        '',
        'Elle est valable jusqu’au [date, 5 à 7 jours plus tard] à minuit. Aucune somme n’est versée avec cette offre.',
        'Je joins mon attestation de financement du [date].',
        '',
        'Fait à [ville], le [date]',
        name
      ),
    });
    add('reservation-choix', {
      id: 'promoteur-proposition',
      title: 'Demande de proposition écrite au promoteur',
      to: 'Service commercial du promoteur',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Programme [nom] – proposition pour le lot [numéro]',
        '',
        'Madame, Monsieur,',
        '',
        'Je souhaite réserver le lot [numéro] (T2, [surface] m², [étage]) au prix affiché de [prix] € TTC [TVA à 5,5 % / 20 %].',
        '',
        'Avant de signer le contrat de réservation, je vous remercie de me faire une proposition écrite précisant :',
        '- [la prise en charge des frais de notaire / une remise sur la place de parking / les options cuisine et revêtements] ;',
        '- [la prise en charge des intérêts intercalaires jusqu’à la livraison] ;',
        '- la notice descriptive et le plan du lot ;',
        '- la date de livraison contractuelle et la date prévue de l’acte de vente ;',
        '- l’échéancier des appels de fonds.',
        '',
        'Mon financement est validé : attestation jointe.',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });

    // --- Avant-contrat
    add('notaire', {
      id: 'notaire-designation',
      title: 'Demande d’assistance à votre notaire',
      to: 'Votre notaire',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Achat [adresse du bien ou programme et lot] – demande d’assistance',
        '',
        'Maître,',
        '',
        R.key === 'ancien'
          ? 'Mon offre d’achat pour le bien situé [adresse], au prix de [prix] €, a été acceptée le [date]. Le vendeur est représenté par [Maître (nom), notaire à (ville) / l’agence (nom)].'
          : 'Je m’apprête à réserver le lot [numéro] du programme [nom, adresse], au prix de [prix] € TTC, auprès de [promoteur ou organisme de foncier solidaire].',
        '',
        `Je souhaiterais que vous m’assistiez pour cet achat : relecture ${R.key === 'ancien' ? 'de l’avant-contrat' : 'du contrat de réservation'} avant signature, puis acte authentique, visé au plus tard le ${fmtDate(T)}.`,
        '',
        'Vous trouverez ci-joint : [l’offre acceptée ou la proposition du promoteur], ma pièce d’identité, [les documents reçus].',
        '',
        'Points auxquels je tiens :',
        `- condition d’obtention de prêt chiffrée (montant, durée de ${years} ans, taux maximal), avec un délai de ${S.loanConditionDays} jours ;`,
        R.key === 'ancien' ? '- dépôt de garantie versé au séquestre d’un notaire, jamais au vendeur ;' : '- dépôt de garantie versé sur un compte spécial à mon nom ;',
        `- plan de financement : ${montage(R)}, apport de ${fmtEur(c.apport)}.`,
        '',
        'Pourriez-vous me confirmer votre intervention et m’indiquer les prochaines étapes ?',
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    add('conditions-suspensives', {
      id: 'clauses-compromis',
      title: 'Clauses à faire prévoir dans l’avant-contrat',
      to: 'Votre notaire',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Avant-contrat [adresse du bien] – clauses à prévoir',
        '',
        'Maître,',
        '',
        'En vue de l’avant-contrat, je vous remercie de prévoir les clauses suivantes :',
        '',
        '1. Condition suspensive d’obtention de prêt(s) auprès de tout établissement de crédit :',
        `   - montant total maximal : ${fmtEur(ancien.borrowed || R.borrowed)} (${montage(ancien.borrowed ? ancien : R)}) [à ajuster au prix convenu] ;`,
        `   - durée : ${years} ans ;`,
        `   - taux nominal maximal : ${rateMax} hors assurance ;`,
        `   - délai d’obtention de l’offre : ${S.loanConditionDays} jours à compter de la signature ;`,
        '   - si un délai de dépôt des demandes est prévu : au moins 10 jours.',
        alEligible && (ancien.actionLogement > 0 || R.actionLogement > 0) ? '2. Le prêt Action Logement cité expressément dans la condition de prêt.' : '2. [Le cas échéant : chaque prêt aidé cité expressément.]',
        '3. Dépôt de garantie : [5] % au plus, versé à votre séquestre, restitué si la condition de prêt ne se réalise pas.',
        `4. Date limite de signature de l’acte authentique : ${fmtDate(T)}.`,
        '5. [Autres conditions : documents de copropriété, urbanisme, servitudes.]',
        '',
        'Merci de me transmettre le projet d’avant-contrat avant la signature, pour relecture.',
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    if (offPlanRoute) {
      add('contrat-reservation', {
        id: 'clauses-reservation',
        title: 'Pièces et clauses à obtenir avant le contrat de réservation',
        to: 'Promoteur (copie à votre notaire)',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Contrat de réservation – lot [numéro], programme [nom]',
          '',
          'Madame, Monsieur,',
          '',
          'Avant de signer le contrat de réservation du lot [numéro], je vous remercie de me transmettre et de faire figurer au contrat :',
          '- la notice descriptive et le plan du lot, la surface habitable et la place de parking (incluse ou non) ;',
          '- le prix et ses éventuelles conditions de révision ;',
          '- la date de livraison et une clause pénale fixant les pénalités de retard ;',
          '- la garantie financière d’achèvement ;',
          '- l’échéancier des appels de fonds (au plus 35 % aux fondations, 70 % hors d’eau, 95 % à l’achèvement, solde à la livraison) ;',
          '- un dépôt de garantie de 5 % au plus si l’acte est signé dans l’année (2 % entre 1 et 2 ans), versé sur un compte spécial à mon nom ;',
          `- la condition d’obtention des prêts : ${montage(offPlanRoute)}, montant total maximal ${fmtEur(offPlanRoute.borrowed)}, durée ${years} ans, taux nominal maximal ${rateMax} hors assurance ;`,
          `- le dépôt de garantie restitué sans retenue si les prêts ne sont pas obtenus ou si leur montant est inférieur de 10 % aux prévisions (articles R261-28 à R261-31 du Code de la construction et de l’habitation)${offPlanRoute.key === 'brs' ? ' ;' : '.'}`,
          offPlanRoute.key === 'brs' ? '- l’agrément de l’organisme de foncier solidaire, le montant de la redevance et la formule de prix de revente.' : null,
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }

    // --- Financement
    const loanRequestLines = [
      `- montant total : [montant de la clause] € au plus (plan prévu : ${montage(R)}) ;`,
      `- durée : ${years} ans ;`,
      `- taux nominal maximal : [taux de la clause, ${rateMax} dans mon plan] hors assurance.`,
      `Apport personnel : ${fmtEur(c.apport)}.`,
    ];
    add('dossier-pret', {
      id: 'demande-pret',
      title: c.useBroker ? `Demande de prêt à ${ref} (si le mandat le permet)` : 'Demande de prêt, avec l’avant-contrat (même texte pour chaque banque)',
      to: c.useBroker ? `Votre conseiller ${ref}` : `${ref}, puis chaque banque sollicitée`,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Demande de prêt immobilier – avant-contrat signé le [date]',
        '',
        'Madame, Monsieur,',
        '',
        `J’ai signé le [date] ${contractSigned} pour l’achat de ma résidence principale, [adresse], au prix de [prix] €. Je vous adresse ma demande de prêt, avec le dossier complet et l’avant-contrat.`,
        '',
        'Prêts demandés, conformes à la condition suspensive :',
        ...loanRequestLines,
        '',
        'L’avant-contrat prévoit l’obtention de l’offre de prêt au plus tard le [date limite de la condition suspensive]. Pourriez-vous m’accuser réception de ce dossier par écrit, avec sa date de dépôt, et m’indiquer votre délai de réponse ?',
        '',
        'Pièces jointes : [liste].',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });
    if (c.useBroker) {
      add('dossier-pret', {
        id: 'courtier-depot',
        title: 'Remise du dossier et de l’avant-contrat au courtier',
        to: 'Votre courtier',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Mandat du [date] – transmission de mon dossier et de l’avant-contrat',
          '',
          'Bonjour [nom du courtier],',
          '',
          'J’ai signé le [date] l’avant-contrat pour [adresse], au prix de [prix] €. Vous trouverez ci-joint l’avant-contrat et mon dossier complet.',
          '',
          'Merci de présenter aux banques exactement le prêt décrit dans la condition suspensive :',
          ...loanRequestLines,
          '',
          'Et de :',
          '1. m’accuser réception de ce dossier par écrit, avec sa date de dépôt ;',
          '2. me donner la liste des banques que vous sollicitez et la date de chaque dépôt ;',
          '3. me transmettre chaque proposition écrite (taux, TAEG avec vos honoraires, assurance, garantie, frais, indemnités de remboursement anticipé, clauses) et chaque refus.',
          `Je sollicite moi-même ${ref}[ et (autres banques que je garde)] : merci de ne pas les solliciter.`,
          '',
          `L’offre de prêt doit être émise au plus tard le [date limite de la condition suspensive].${alEligible && R.actionLogement > 0 ? ' Je dépose moi-même ma demande de prêt Action Logement.' : ''}`,
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }
    if (alEligible) {
      add('action-logement', {
        id: 'attestation-employeur',
        title: 'Pièce à demander à votre employeur, si votre dossier Action Logement en demande une',
        to: 'Service des ressources humaines de votre employeur',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Pièce employeur pour ma demande de prêt accession Action Logement',
          '',
          'Bonjour,',
          '',
          'Je dépose une demande de prêt accession auprès d’Action Logement pour l’achat de ma résidence principale. Mon dossier en ligne demande une pièce établie par l’employeur : [intitulé exact de la pièce demandée]. Pourriez-vous me l’établir ? [Joindre le modèle ou la liste des mentions indiquée dans votre dossier.]',
          '',
          'J’en aurais besoin d’ici le [date] : Action Logement doit recevoir le dossier complet au moins 30 jours ouvrés avant la signature chez le notaire, et je le dépose dans la semaine qui suit la signature de l’avant-contrat.',
          '',
          'Merci par avance,',
          '',
          sign
        ),
      });
    }
    const otherLoans = [
      R.ptz > 0 ? `PTZ de ${fmtEur(R.ptz)}` : null,
      alEligible && R.actionLogement > 0 ? `prêt Action Logement de ${fmtEur(R.actionLogement)} (accordé par Action Logement)` : null,
    ].filter(Boolean);
    const under36 = (p.age_bracket || 'under36') === 'under36';
    add('concurrence-banques', {
      id: 'demande-concurrence',
      title: c.useBroker ? 'Demande directe à une autre banque (hors courtier, si le mandat le permet)' : 'Demande de proposition à une banque concurrente',
      to: 'Conseiller crédit immobilier de la banque sollicitée',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Demande de proposition de prêt immobilier – résidence principale',
        '',
        'Madame, Monsieur,',
        '',
        `Je finance l’achat de ma résidence principale (${R.long}, [commune]) et je compare les propositions de plusieurs établissements. L’avant-contrat a été signé le [date] ; l’offre de prêt doit être émise avant le [date limite].`,
        '',
        'Besoin à financer :',
        `- prêt principal : ${fmtEur(c.mainLoan)} sur ${years} ans${otherLoans.length ? `, en complément d’un ${otherLoans.join(' et d’un ')}` : ''} ;`,
        `- apport personnel : ${fmtEur(c.apport)}.`,
        `Revenus : ${incomeTxt} nets par mois avant impôt${num(p.existing_monthly_debt) > 0 ? ` ; crédits en cours : ${fmtEur(p.existing_monthly_debt)} par mois` : ' ; aucun crédit en cours'}.`,
        '',
        'Pourriez-vous me faire une proposition écrite (ou me remettre la fiche d’information standardisée européenne) précisant : taux nominal, TAEG, assurance (taux, quotité) et acceptation d’une délégation, garantie et son coût, frais de dossier, frais de tenue de compte, indemnités de remboursement anticipé (et leur suppression en cas de revente), modulation des échéances et transfert du prêt ?',
        R.ptz > 0 ? 'Merci de me confirmer que vous distribuez le PTZ.' : null,
        R.ptz > 0 && under36 ? 'Le cas échéant, merci de me préciser vos prêts réservés aux jeunes primo-accédants et leurs conditions.' : null,
        '',
        'Pièces jointes : [liste].',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });
    if (c.useBroker) {
      add('concurrence-banques', {
        id: 'courtier-propositions',
        title: 'Suivi du dossier : banques sollicitées et propositions écrites',
        to: 'Votre courtier',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Suivi de mon dossier déposé le [date] – propositions des banques',
          '',
          'Bonjour [nom du courtier],',
          '',
          'Où en est mon dossier ? Pour comparer les propositions, merci de me transmettre :',
          '- la liste des banques sollicitées et leur réponse, refus compris ;',
          '- pour chaque proposition, le document écrit de la banque (proposition ou fiche d’information standardisée européenne) : taux nominal, TAEG avec vos honoraires, assurance et délégation, garantie, frais de dossier, frais de compte, indemnités de remboursement anticipé, modulation et transfert.',
          '',
          `Je les comparerai, vos honoraires de ${c.brokerFee > 0 ? fmtEur(c.brokerFee) : '[montant] €'} compris. La condition suspensive expire le [date] : j’ai besoin des propositions avant le [date].`,
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }
    const delegationBody = (bankLabel, dossierRef) =>
      lines(
        `Objet : Demande de délégation d’assurance emprunteur – ${dossierRef}`,
        '',
        'Madame, Monsieur,',
        '',
        `Dans le cadre de ma demande de prêt immobilier auprès de ${bankLabel} (${dossierRef}), je choisis une assurance emprunteur auprès de [assureur], à la place du contrat de groupe proposé.`,
        '',
        'Vous trouverez ci-joint la proposition d’assurance (conditions générales et particulières), établie au montant et à la durée du prêt demandé, et le tableau d’équivalence avec les critères de votre fiche standardisée d’information.',
        '',
        'Je vous remercie de me confirmer par écrit l’acceptation de ce contrat avant l’émission de l’offre de prêt. Jusqu’à la signature de l’offre, vous ne pouvez pas refuser un contrat qui présente un niveau de garantie équivalent, et tout refus doit être explicite et en donner tous les motifs (article L313-30 du Code de la consommation). Votre acceptation ne peut entraîner ni modification du taux ou des conditions du prêt, ni frais supplémentaires (article L313-32).',
        '',
        'Si votre offre a déjà été émise, je vous remercie de me répondre et, en cas d’acceptation, de m’adresser l’offre modifiée dans les 10 jours ouvrés qui suivent la réception de cette demande (article L313-31).',
        '',
        'Bien cordialement,',
        '',
        sign
      );
    add('assurance-delegation', {
      id: 'delegation-assurance',
      title: 'Demande de délégation d’assurance avant l’offre',
      to: 'La banque retenue',
      channel: CHANNEL.email,
      body: delegationBody('[banque retenue]', 'dossier [référence]'),
    });

    // --- Changer de banque ?
    add('banque-negocier', {
      id: 'demande-alignement',
      title: `Demande d’alignement à ${ref}`,
      to: `Votre conseiller ${ref}`,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Votre proposition de prêt du [date] – demande d’alignement',
        '',
        'Madame, Monsieur,',
        '',
        `Je vous remercie pour votre proposition de prêt du [date]. J’ai reçu de ${B.bestName || '[banque concurrente]'} une proposition écrite plus favorable, que je joins : [taux nominal] % sur ${years} ans, assurance [conditions], frais de dossier [montant], garantie [nature et coût].`,
        '',
        `Je souhaite rester client(e) de ${ref}. Seriez-vous en mesure de :`,
        `- ramener le taux nominal à ${B.breakEven != null ? fmtPct(B.breakEven) : '[taux] %'} au plus, à conditions identiques ;`,
        '- réduire ou supprimer les frais de dossier ;',
        '- supprimer les indemnités de remboursement anticipé en cas de revente ;',
        '- prévoir au contrat la modulation des échéances et le transfert du prêt ?',
        '',
        'Sans réponse écrite d’ici le [date, une semaine plus tard], je donnerai suite à l’autre proposition.',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });
    add('banque-accord-nouvelle', {
      id: 'accord-nouvelle-banque',
      title: 'Demande d’accord écrit à la nouvelle banque',
      to: best,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Acceptation de votre proposition – demande d’accord écrit',
        '',
        'Madame, Monsieur,',
        '',
        'Je retiens votre proposition de prêt du [date] et vous remercie de me confirmer par écrit votre accord sur le montage exact de mon avant-contrat :',
        `- ${montage(R)}, sur ${years} ans ;`,
        `- taux nominal [taux] %, assurance [déléguée / groupe], garantie [nature et coût], frais de dossier [montant]${R.ptz > 0 ? ' ;' : '.'}`,
        R.ptz > 0 ? `- distribution du PTZ de ${fmtEur(R.ptz)} prévu au plan, que je vous remercie de me confirmer.` : null,
        '',
        `Merci de m’indiquer les pièces complémentaires nécessaires et la date prévue d’émission de l’offre : la condition suspensive expire le ${fmtDate(conditionEnd)} [date exacte de votre avant-contrat].`,
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });
    add('banque-notaire', {
      id: 'notaire-changement-banque',
      title: 'Information du notaire sur le changement de banque',
      to: 'Votre notaire',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Achat [adresse] – changement de banque',
        '',
        'Maître,',
        '',
        `Le financement de mon achat sera assuré par ${best} et non par ${ref}. Coordonnées : [agence, conseiller, téléphone, e-mail].`,
        `Plan de financement : ${montage(R)}, apport de ${fmtEur(c.apport)}.`,
        '',
        'Ce prêt respecte la condition suspensive de l’avant-contrat : montant au plus égal, même durée, taux au plus égal au taux maximal. [Si l’offre risque d’arriver après l’échéance de la condition : je vous remercie de préparer un avenant prolongeant son délai jusqu’au (date), à faire signer par le vendeur avant l’échéance.]',
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    if (alEligible && Math.max(R.actionLogement, P ? P.actionLogement : 0) > 0) {
      add('banque-aides', {
        id: 'action-logement-changement',
        title: 'Information d’Action Logement sur le changement de banque',
        to: 'Action Logement (rubrique « Suivre mon dossier » de son site, ou votre agence)',
        channel: CHANNEL.online,
        body: lines(
          'Objet : Dossier de prêt accession n° [référence] – changement de banque',
          '',
          'Bonjour,',
          '',
          `Mon prêt principal sera finalement accordé par ${best} au lieu de ${ref}. Vous trouverez ci-joint le nouveau plan de financement : ${montage(R)}, apport de ${fmtEur(c.apport)}.`,
          '',
          'Pouvez-vous m’indiquer les pièces à mettre à jour et si ce changement modifie le délai de traitement de mon dossier ?',
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }
    add('banque-assurance', {
      id: 'delegation-nouvelle-banque',
      title: 'Demande de délégation d’assurance à la nouvelle banque',
      to: best,
      channel: CHANNEL.email,
      body: delegationBody(best, 'dossier [référence]'),
    });
    add('banque-offre', {
      id: 'refus-offre',
      title: `Refus de l’offre de ${ref}`,
      to: `Votre conseiller ${ref}`,
      channel: CHANNEL.email,
      body: lines(
        'Objet : Offre de prêt du [date], référence [numéro] – refus',
        '',
        'Madame, Monsieur,',
        '',
        `Je vous informe que je ne donnerai pas suite à votre offre de prêt du [date], référence [numéro] : j’ai retenu une autre proposition pour financer mon achat.`,
        '',
        'Je vous remercie pour l’étude de mon dossier.',
        '',
        'Bien cordialement,',
        '',
        sign
      ),
    });

    // --- Offre de prêt et acte
    add('offre-pret', {
      id: 'notaire-offre-recue',
      title: 'Information du notaire : offre conforme reçue',
      to: 'Votre notaire',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Achat [adresse] – offre de prêt reçue',
        '',
        'Maître,',
        '',
        `J’ai reçu le [date] l’offre de prêt de [banque] : [montant] € sur ${years} ans au taux nominal de [taux] % (TAEG [taux] %). Elle est conforme à la condition suspensive de l’avant-contrat ; je l’accepterai à l’issue du délai de réflexion, le [date de réception + 11 jours].`,
        '',
        `Vous en trouverez la copie ci-jointe. Pouvez-vous fixer la date de signature de l’acte (visée : ${fmtDate(T)}) ?`,
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    add('offre-pret', {
      id: 'avenant-prolongation',
      title: 'Demande d’avenant de prolongation de la condition de prêt',
      to: 'Votre notaire (qui le soumet au vendeur)',
      channel: CHANNEL.email,
      body: lines(
        'Objet : Avant-contrat du [date] – prolongation de la condition suspensive de prêt',
        '',
        'Maître,',
        '',
        `La condition suspensive d’obtention de prêt de l’avant-contrat expire le ${fmtDate(conditionEnd)} [date exacte de votre avant-contrat]. L’offre de prêt de [banque] est attendue vers le [date] ; son accord écrit du [date] est joint.`,
        '',
        'Je vous remercie de préparer un avenant prolongeant ce délai jusqu’au [date] et de le soumettre au vendeur avant l’échéance.',
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    add('preparer-signature', {
      id: 'projet-acte',
      title: 'Demande du projet d’acte et du décompte',
      to: 'Votre notaire',
      channel: CHANNEL.email,
      body: lines(
        `Objet : Signature du ${fmtDate(T)} – projet d’acte et décompte des fonds`,
        '',
        'Maître,',
        '',
        `En vue de la signature prévue le ${fmtDate(T)}, pourriez-vous me transmettre :`,
        offPlanRoute
          ? '- le projet d’acte, pour relecture (en achat sur plan, il doit m’être notifié au moins un mois avant la signature) ;'
          : '- le projet d’acte, pour relecture ;',
        '- le décompte des sommes à virer (apport et frais) et les coordonnées bancaires de l’étude ;',
        '- la liste des pièces à apporter le jour de la signature.',
        '',
        'Je prévois le virement le [date, 2 à 3 jours ouvrés avant]. Je vérifierai par téléphone auprès de l’étude les coordonnées bancaires reçues avant de virer.',
        '',
        'Je vous prie d’agréer, Maître, l’expression de mes salutations distinguées.',
        '',
        sign
      ),
    });
    if (c.useBroker) {
      add('courtier-honoraires', {
        id: 'courtier-rappel-l519-6',
        title: 'Réponse à une demande de paiement avant le versement des fonds',
        to: 'Votre courtier',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Votre demande de règlement du [date] – honoraires de courtage',
          '',
          'Bonjour,',
          '',
          `J’ai bien reçu votre demande de règlement de [montant] €. Les fonds de mon prêt n’ayant pas encore été versés, je vous rappelle qu’aucune somme ne peut être exigée par un intermédiaire en opérations de banque avant le versement effectif des fonds prêtés (article L519-6 du Code monétaire et financier).`,
          '',
          `Je réglerai vos honoraires, conformément au mandat du [date], après la signature de l’acte et le versement des fonds, prévus le ${fmtDate(T)}.`,
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }

    // --- Première année
    add('livraison-reserves', {
      id: 'lrar-reserves',
      title: 'Dénonciation des défauts apparents dans le mois de la livraison',
      to: 'Promoteur (vendeur)',
      channel: CHANNEL.lrar,
      body: lines(
        'LETTRE RECOMMANDÉE AVEC AVIS DE RÉCEPTION',
        '',
        'Objet : Logement [lot n°, programme, adresse] – dénonciation de défauts apparents',
        '',
        'Madame, Monsieur,',
        '',
        'J’ai pris livraison le [date] du logement désigné ci-dessus. Le procès-verbal de livraison mentionne les réserves suivantes : [liste].',
        '',
        'Depuis, j’ai constaté les défauts apparents suivants, que je vous dénonce dans le mois qui suit la livraison (article 1642-1 du Code civil) : [liste précise, pièce par pièce, photos jointes].',
        '',
        'Je vous demande de reprendre l’ensemble de ces désordres et de me confirmer par écrit les dates d’intervention, au plus tard le [date].',
        '[Le solde du prix est consigné auprès de (nom) jusqu’à la levée des réserves de conformité.]',
        '',
        'Je vous prie d’agréer, Madame, Monsieur, mes salutations distinguées.',
        '',
        sign
      ),
    });
    add('revue-annuelle', {
      id: 'substitution-assurance',
      title: 'Demande de changement d’assurance emprunteur (loi Lemoine)',
      to: 'Votre banque (service crédit immobilier)',
      channel: CHANNEL.lrar,
      body: lines(
        'Objet : Prêt n° [référence] – demande de substitution d’assurance emprunteur',
        '',
        'Madame, Monsieur,',
        '',
        'En application des articles L313-30 et L313-31 du Code de la consommation, je vous demande de substituer au contrat d’assurance actuel de mon prêt n° [référence] le contrat souscrit auprès de [assureur], dont je joins les conditions générales et particulières et le tableau d’équivalence des garanties.',
        '',
        'Je vous remercie de me notifier votre décision, sur papier ou sur un autre support durable, dans les 10 jours ouvrés qui suivent la réception de cette demande et du contrat joint, et, en cas d’acceptation, de m’adresser dans le même délai l’avenant au contrat de prêt, sans frais (article L313-31). Le taux et les conditions du prêt ne peuvent pas être modifiés en contrepartie (article L313-32).',
        '',
        'Je vous prie d’agréer, Madame, Monsieur, mes salutations distinguées.',
        '',
        sign
      ),
    });

    // --- Mode courtier
    if (c.useBroker) {
      const offPlan = R.key !== 'ancien' || Boolean(P && P.key !== 'ancien');
      const brs = R.key === 'brs' || Boolean(P && P.key === 'brs');
      add('courtier-comparer', {
        id: 'courtier-questions',
        title: 'Questions écrites à chaque courtier, avant tout mandat',
        to: '2 ou 3 courtiers',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Demande d’information avant mandat – financement de ma résidence principale',
          '',
          'Bonjour,',
          '',
          `Je prépare l’achat de ma résidence principale en Île-de-France (${R.long}, signature visée en ${fmtMonth(T)}) et j’envisage de confier la recherche de mon financement à un courtier. Avant de signer un mandat, pourriez-vous me répondre par écrit :`,
          '1. votre numéro d’immatriculation ORIAS et votre catégorie (courtier en opérations de banque et en services de paiement) ;',
          `2. les banques avec lesquelles vous travaillez en Île-de-France${c.usesPtz ? ', celles qui distribuent le PTZ' : ''}${offPlan ? ', celles qui financent l’achat sur plan (VEFA)' : ''}${brs ? ' et le bail réel solidaire (BRS)' : ''}, et si ${ref} en fait partie ;`,
          '3. vos honoraires : montant ou mode de calcul, base de calcul (prêt principal seul, ou montant total avec PTZ et prêt Action Logement), et moment où ils sont dus ;',
          '4. la durée du mandat, son éventuelle exclusivité et les conditions de résiliation ;',
          '5. si vos honoraires restent dus quand j’obtiens moi-même une offre, ou quand je refuse une offre que vous avez obtenue ;',
          '6. si vous percevez une rémunération des banques, et laquelle (montant ou mode de calcul) ;',
          '7. si vous proposez aussi l’assurance emprunteur, et comment vous êtes alors rémunéré ;',
          '8. vos délais habituels entre le dépôt d’un dossier complet et les premières propositions écrites.',
          '',
          'Je vous remercie par avance. Bien cordialement,',
          '',
          sign
        ),
      });
      add('courtier-mandat', {
        id: 'courtier-mandat-clauses',
        title: 'Points à faire écrire dans le mandat avant signature',
        to: 'Le courtier retenu',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Projet de mandat – points à préciser avant signature',
          '',
          'Bonjour [nom du courtier],',
          '',
          'Merci pour votre projet de mandat. Avant de le signer, je souhaite y voir écrits les points suivants :',
          '- honoraires : [montant] € [ou (pourcentage) % de (base de calcul)], dus seulement si un prêt est effectivement versé grâce à votre intervention, et payables au versement des fonds ;',
          `- durée : jusqu’au ${fmtDate(addDays(T, -SCHEDULE.loanOfferAccepted))} au moins (acceptation de l’offre de prêt prévue dans mon calendrier ; l’avant-contrat est attendu vers le ${fmtDate(addDays(T, -SCHEDULE.preContract))}), sans reconduction tacite, prolongeable par écrit, résiliable [conditions] ;`,
          `- exclusivité : [aucune / limitée aux autres courtiers] ; je reste libre de solliciter moi-même ${ref} ;`,
          '- transmission de la liste des banques consultées, de chaque proposition écrite et de chaque refus ;',
          '- le montant de toute rémunération que vous recevriez des banques pour ce prêt, ou son mode de calcul (article R519-26 du Code monétaire et financier).',
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
      add('courtier-etude', {
        id: 'courtier-attestation',
        title: 'Demande d’étude de capacité et d’attestation',
        to: 'Votre courtier',
        channel: CHANNEL.email,
        body: lines(
          'Objet : Mandat du [date] – étude de capacité et attestation',
          '',
          'Bonjour [nom du courtier],',
          '',
          `Pouvez-vous me remettre par écrit votre étude de ma capacité d’emprunt (montant, durée de ${years} ans, montage avec ${montagePhrase(R)}, mensualité assurance comprise, taux d’endettement) ? Je la comparerai à l’accord de principe de ${ref}.`,
          '',
          '[Si ma banque ne peut pas rééditer son attestation au montant de chaque offre :] je souhaiterais aussi une attestation de faisabilité à joindre à mes offres d’achat, rééditable au montant de chaque offre.',
          '',
          'Bien cordialement,',
          '',
          sign
        ),
      });
    }
    return out;
  }

  function buildPhases(c) {
    const T = c.target;
    const S = SCHEDULE;
    const R = c.R;
    const P = c.P;
    const B = c.bank;
    // Achat sur plan (neuf ou BRS) en piste principale ou parallèle
    const offPlan = R.key !== 'ancien' || Boolean(P && P.key !== 'ancien');
    const ref = B.referenceName;
    const best = B.bestName || 'la nouvelle banque';
    const switching = B.decision === 'switch';
    const fmtRoute = (r) => (r ? r.long : '—');
    const docsInfo = c.bankDocs.length ? ` (${c.bankDocsDone}/${c.bankDocs.length} cochées dans l’onglet Crédit)` : '';
    const alEligible = Boolean(c.profile.private_sector_action_logement);
    const ptzRfrYear = c.offerYear - 2;
    const under36 = (c.profile.age_bracket || 'under36') === 'under36';
    const planPtz = Math.max(R.ptz, P ? P.ptz : 0);
    const planAl = Math.max(R.actionLogement, P ? P.actionLogement : 0);
    const usesAl = alEligible && planAl > 0;
    const negotiable = (B.decision === 'negotiate' || B.decision === 'switch') && B.breakEven != null;
    const montage = (r) => {
      const main = Math.max(0, r.borrowed - r.ptz - r.actionLogement);
      return `${fmtEur(main)} de prêt principal${r.ptz > 0 ? `, PTZ de ${fmtEur(r.ptz)}` : ''}${alEligible && r.actionLogement > 0 ? `, prêt Action Logement de ${fmtEur(r.actionLogement)}` : ''}`;
    };
    // Étapes propres au changement de banque : facultatives tant que le comparateur ne conclut pas « Changer ».
    const sw = (step) => ({ ...step, kind: switching ? step.kind : 'option', optional: !switching });
    const aidsTitle = c.usesPtz && usesAl
      ? 'Faire reprendre le PTZ et le prêt Action Logement par la nouvelle banque'
      : c.usesPtz
        ? 'Faire reprendre le PTZ par la nouvelle banque'
        : 'Intégrer le prêt Action Logement au plan de la nouvelle banque';

    const decisionWhy = {
      switch: `Votre comparateur conclut : ${B.title}. Reste à vérifier que ce verdict repose sur des offres écrites complètes, puis à laisser à ${ref} une chance de s’aligner.`,
      negotiate: `Votre comparateur conclut : ${B.title}. Le gain ne justifie pas à lui seul un changement, mais c’est un argument chiffré pour négocier.`,
      stay: `Votre comparateur conclut : ${B.title}. Votre banque actuelle est compétitive sur les offres saisies : vérifiez seulement qu’elles sont complètes.`,
    }[B.decision] || `Sans au moins une offre concurrente écrite, impossible de savoir si ${ref} est compétitive. Après le prix du bien, le crédit est la plus grosse dépense de votre achat.`;

    return [
      {
        id: 'p1',
        title: 'Fondations',
        window: { start: c.start, end: addDays(c.start, 7) },
        goal: 'Connaître votre vrai budget et rendre votre profil bancaire irréprochable.',
        intro: [
          'Avant de visiter quoi que ce soit, il faut savoir combien vous pouvez réellement mettre sur la table et rendre votre dossier difficile à refuser. C’est la phase la plus courte, mais tout le reste en dépend : un apport mal compté ou un relevé avec un découvert se paient ensuite en taux, en durée ou en refus.',
          'Une banque regarde trois choses : votre taux d’endettement (35 % au plus de vos revenus avant impôt, assurance comprise, règle du Haut Conseil de stabilité financière), ce qui vous reste pour vivre une fois la mensualité payée, et la tenue de vos comptes. Cette phase traite les trois.',
        ],
        steps: [
          {
            id: 'apport-matelas',
            title: 'Figer votre apport réel et votre matelas de sécurité',
            kind: 'must',
            due: addDays(c.start, 3),
            why: 'La banque finance le bien, pas les frais : notaire, garantie et dossier se paient avec l’apport. Le matelas, lui, vous protège la première année (chaudière, charges imprévues, perte d’emploi).',
            details: [
              'Les frais de notaire (environ 7 à 8 % du prix dans l’ancien, 2 à 3 % dans le neuf), la garantie et les frais de dossier sont presque toujours payés avec l’apport. Ce qui reste de l’apport réduit ensuite le montant emprunté, donc les intérêts.',
              'Le matelas n’est pas de l’argent qui dort : c’est ce qui vous évite un découvert ou un crédit à la consommation la première année, au moment où les dépenses imprévues (déménagement, équipement, petits travaux) sont les plus fréquentes.',
            ],
            actions: [
              `Apport mobilisable = épargne ${fmtEur(c.savings)} − matelas ${fmtEur(c.cushion)} = ${fmtEur(c.apport)}.`,
              `Frais à couvrir en piste ${R.label} : ${fmtEur(R.upfrontFees)} (notaire ${fmtEur(R.notary)}, garantie et dossier compris).`,
              'Placer le matelas sur un livret séparé, au nom de l’emprunteur, que vous ne toucherez pas.',
              'Ne rien bloquer d’ici l’acte : pas de nouveau PEL, pas de placement à échéance.',
            ],
            proof: 'Relevés de livrets à jour + profil Maxence-Immo enregistré.',
            pitfalls: ['Vider son épargne pour gonfler l’apport : la banque préfère un matelas intact à 5 000 € d’apport en plus.'],
          },
          {
            id: 'profil-officiel',
            title: 'Mettre le profil à jour avec vos chiffres officiels',
            kind: 'must',
            due: addDays(c.start, 5),
            why: 'Toutes les enveloppes, gares et alertes de l’application en dépendent. Un chiffre approximatif fausse tout le reste.',
            details: [
              'Les banques retiennent le revenu net avant impôt sur le revenu : la ligne « Net à payer avant impôt sur le revenu » de vos bulletins. Un 13e mois prévu par votre contrat de travail (ou votre convention collective) compte : comme il n’arrive pas chaque mois (en une fois, ou en deux fois, par exemple en juin et en janvier), la banque prend le total de l’année, le divise par 12 et l’ajoute à votre net mensuel. Les primes ne comptent que si elles reviennent chaque année et sont prouvées ; une prime exceptionnelle est en général écartée.',
              'Pour le PTZ, les ressources retenues sont le plus élevé de deux montants : votre revenu fiscal de référence de l’année N-2 et le coût total de l’opération divisé par 9. L’application fait déjà ce calcul : c’est pourquoi un bien plus cher peut réduire ou supprimer votre PTZ même si vos revenus n’ont pas changé.',
            ],
            actions: [
              'Revenu mensuel net avant impôt : votre net habituel d’un mois sans 13e mois ni prime, plus votre 13e mois de l’année divisé par 12 (exemple : 2 400 € par mois et un 13e mois de 2 400 € donnent 2 400 + 200 = 2 600 €). Versé en deux fois (1 200 € en juin et 1 200 € en janvier), le total et le résultat sont les mêmes ; l’aide au calcul du profil a un champ par versement. Une prime versée chaque année se compte de la même façon, divisée par 12. La prime de vacances de mai, 1 % du salaire de l’année, 13e mois compris, ajoute 1 % : (2 400 × 12 + 2 400) × 1 % = 312 €, soit 2 626 € par mois dans l’exemple ; l’aide au calcul l’ajoute d’office (case à décocher si vous ne la touchez pas).',
              'Impôt prélevé à la source, crédits en cours, loyer actuel : chiffres exacts des relevés.',
              `Revenu fiscal de référence : votre offre de prêt sera émise vers ${fmtMonth(c.loanOfferIssued)}, le PTZ retiendra donc le RFR ${ptzRfrYear} (avis d’imposition ${ptzRfrYear + 1}).`,
              'Contrôler dans l’onglet Crédit l’éligibilité de chaque piste et la raison de chaque refus.',
            ],
            proof: 'Avis d’imposition et 3 derniers bulletins de salaire face au profil enregistré.',
            pitfalls: ['Prendre le net après impôt : le taux d’endettement de 35 % se calcule sur le revenu avant impôt.'],
            tab: 'finance',
          },
          {
            id: 'releves-impeccables',
            title: 'Rendre vos 3 derniers relevés bancaires irréprochables',
            kind: 'bold',
            due: addDays(c.start, 7),
            why: 'Le conseiller lit vos 3 derniers mois de relevés ligne par ligne avant de défendre votre dossier en comité.',
            details: [
              'Votre dossier est souvent validé par un service d’analyse qui ne vous a jamais rencontré : il ne voit que des chiffres et des relevés. Plusieurs mois sans incident sont la preuve la plus simple que vous saurez absorber la mensualité.',
              'L’épargne mise de côté chaque mois a un double effet : elle augmente l’apport et montre que le passage du loyer à la mensualité ne vous mettra pas en difficulté.',
            ],
            actions: [
              'Zéro découvert, zéro rejet de prélèvement, zéro jeu d’argent ou crypto, zéro paiement fractionné.',
              c.housingAfter > c.housingNow
                ? `Mettre en place dès ce mois un virement automatique vers l’épargne d’au moins ${fmtEur(c.housingAfter - c.housingNow)} : l’écart entre votre loyer actuel (${fmtEur(c.housingNow)}) et votre coût logement futur (${fmtEur(c.housingAfter)}). C’est la preuve que vous tiendrez la mensualité.`
                : `Mettre en place dès ce mois un virement automatique et régulier vers l’épargne : votre coût logement futur (${fmtEur(c.housingAfter)}) ne dépasse pas votre loyer actuel (${fmtEur(c.housingNow)}), mais une épargne mensuelle reste la meilleure preuve de votre capacité à rembourser.`,
              'Résilier les abonnements inutiles et solder tout petit crédit en cours.',
            ],
            proof: '3 relevés consécutifs sans incident.',
            pitfalls: ['Un seul découvert le mois du rendez-vous suffit à faire baisser le taux proposé ou la durée.'],
          },
          {
            id: 'pieces-dossier',
            title: 'Rassembler les pièces du dossier bancaire',
            kind: 'must',
            due: addDays(c.start, 7),
            why: 'Un dossier complet le jour du rendez-vous fait gagner 2 à 3 semaines.',
            details: [
              'Pièces habituelles : pièce d’identité, justificatif de domicile, 2 derniers avis d’imposition, 3 derniers bulletins de salaire (et celui de décembre pour le cumul annuel), contrat de travail ou attestation employeur, 3 derniers relevés de tous vos comptes, relevés d’épargne, tableaux d’amortissement des crédits en cours, puis l’avant-contrat une fois le bien trouvé.',
              'Préparez un seul jeu de pièces : il servira d’abord à l’accord de principe de La Banque Postale, puis, avec l’avant-contrat, aux demandes de prêt chez La Banque Postale, les banques concurrentes et le courtier, et à la demande Action Logement. Envoyer alors le même dossier la même semaine à tous permet de comparer des propositions faites au même moment, sur les mêmes chiffres.',
            ],
            actions: [
              `Cocher les pièces au fur et à mesure dans l’onglet Crédit${docsInfo}.`,
              'Scanner en PDF lisible, une pièce par fichier, nommée clairement (« 2026-11 bulletin.pdf »).',
              'Préparer aussi le justificatif de primo-accession (pas propriétaire de sa résidence principale depuis 2 ans).',
            ],
            proof: 'Dossier PDF complet dans un seul dossier, prêt à envoyer.',
            pitfalls: [],
            tab: 'finance',
          },
        ],
      },
      {
        id: 'p2',
        title: 'Budget validé par la banque',
        window: { start: addDays(c.start, 7), end: addDays(c.start, PRE_SEARCH_DUE.attestation) },
        goal: 'Connaître votre plafond réel et rendre vos offres d’achat crédibles, sans rien signer.',
        intro: [
          'Avant de chercher, faites confirmer votre budget par une banque. À ce stade, elle étudie votre capacité d’emprunt, pas encore un bien : elle vous remet un accord de principe et une attestation de financement. Ni l’un ni l’autre ne l’engage (seule l’offre de prêt le fera), mais ils fixent jusqu’où vous pouvez aller et prouvent au vendeur que votre achat est finançable.',
          'La vraie demande de prêt viendra plus tard, une fois votre offre d’achat acceptée et l’avant-contrat signé : l’avant-contrat est une pièce obligatoire de toute demande de prêt. C’est à ce moment-là, pendant le délai de la condition suspensive, que vous mettrez les banques en concurrence, déposerez la demande de prêt Action Logement et ferez valider votre assurance déléguée (chapitre « Financement »).',
          ...(c.useBroker
            ? [`Mode courtier : commencez quand même ici, par ${ref}, en direct. Son accord de principe sert trois fois : il fixe votre budget de recherche, il donne au courtier l’objectif à battre, et c’est avec ses chiffres en main que vous négocierez ses honoraires, avant de signer le mandat (chapitre suivant). Vous garderez ensuite ${ref} pour vous : le courtier sollicitera les autres banques.`]
            : []),
        ],
        steps: [
          {
            id: 'action-logement-droits',
            title: alEligible ? 'Vérifier votre droit au prêt Action Logement avant de compter dessus' : 'Vérifier l’accès au prêt Action Logement',
            kind: 'check',
            due: addDays(c.start, PRE_SEARCH_DUE.alCheck),
            why: alEligible
              ? planAl > 0
                ? `Votre budget compte sur ${fmtEur(planAl)} de prêt Action Logement : si vous n’y avez pas droit, votre plafond baisse d’autant.`
                : 'Votre plan actuel n’intègre pas de prêt Action Logement : vérifiez si votre projet y ouvre droit avant de fixer votre budget.'
              : 'Le prêt est réservé aux salariés du secteur privé (entreprise de 10 salariés ou plus) : vérifiez si votre situation a changé.',
            details: [
              'Le prêt Action Logement est accordé par Action Logement, pas par la banque, sous des conditions d’employeur et de ressources qu’Action Logement fixe et peut faire évoluer. Le test d’éligibilité en ligne ne vaut pas accord : il sert seulement à savoir si vous pouvez compter sur ce prêt dans votre budget de recherche.',
              'La demande elle-même se fera plus tard : elle se complète avec l’avant-contrat (compromis ou contrat de réservation) et le plan de financement, donc après votre offre d’achat acceptée.',
            ],
            actions: alEligible
              ? [
                  'Faire le test d’éligibilité sur votre espace Action Logement : employeur, ressources, type de projet (neuf, PSLA et BRS sont couverts, l’ancien a des conditions propres).',
                  'Si le test est négatif, décocher « Salarié privé (entreprise ≥ 10 salariés) » dans le profil : vos budgets seront recalculés sans ce prêt.',
                  'Ne pas déposer de demande maintenant : sans avant-contrat, elle ne peut pas être complète.',
                ]
              : [
                  'Si vous êtes désormais salarié d’une entreprise privée de 10 salariés ou plus : faire le test d’éligibilité sur votre espace Action Logement, puis cocher « Salarié privé (entreprise ≥ 10 salariés) » dans le profil si le test est positif.',
                  'Sinon, rien à faire : vos budgets sont déjà calculés sans ce prêt.',
                ],
            proof: 'Résultat du test d’éligibilité, conservé.',
            pitfalls: ['Compter sur un prêt Action Logement sans avoir vérifié vos droits : votre budget de recherche serait surestimé d’autant.'],
            links: [{ label: 'Prêt accession — Action Logement', url: 'https://www.actionlogement.fr/le-pret-accession' }],
            tab: 'finance',
          },
          {
            id: 'rdv-banque',
            title: 'Rendez-vous La Banque Postale : accord de principe écrit',
            kind: 'must',
            due: addDays(c.start, PRE_SEARCH_DUE.bankMeeting),
            why: 'Avant de chercher, il vous faut un plafond confirmé par une banque : c’est lui qui borne vos recherches, et sans lui vos offres d’achat ne pèsent rien.',
            details: [
              'À ce stade, la banque étudie votre capacité d’emprunt, pas encore un bien. L’accord de principe n’engage pas la banque et ses taux sont indicatifs : ils seront fixés dans l’offre de prêt, après l’avant-contrat. Il fixe en revanche le montant, la durée et le montage qu’elle est prête à défendre.',
              'Ce que publie La Banque Postale : prêt habitat à taux fixe de 24 à 300 mois ; modulation des échéances sans frais, avec au moins 12 mois entre deux modulations ; frais de dossier de la grille 2026-2027 : 1 % du prêt, minimum 500 €, PTZ sans frais de dossier. Si le conseiller réduit ces frais, notez le montant écrit dans le profil (case « frais de dossier négociés ») : l’application cessera d’appliquer la grille.',
              'Le taux d’usure est le TAEG maximal autorisé, fixé chaque trimestre par la Banque de France. Si votre TAEG, assurance et garantie comprises, le dépasse, la banque ne peut pas légalement prêter : c’est pourquoi l’application le contrôle pour chaque piste.',
            ],
            actions: [
              'Apporter le Dossier Faisabilité LBP généré par l’application (onglet Crédit).',
              `Montage à faire chiffrer : ${fmtRoute(R)}${P ? `, et en parallèle ${fmtRoute(P)}` : ''} ; prêt principal + PTZ + Action Logement le cas échéant, sur ${c.years} ans.`,
              'Demander par écrit : montant maximal, durée, taux indicatif, TAEG, assurance (taux, quotité), garantie (Crédit Logement ou hypothèque), frais de dossier, mensualité.',
              'Demander la fiche standardisée d’information sur l’assurance emprunteur : la banque doit la remettre dès la première simulation. Elle liste les garanties exigées et servira à faire chiffrer une assurance déléguée.',
              'Demander ce que la banque accepte d’écrire au contrat : frais de dossier réduits, pas d’indemnités de remboursement anticipé en cas de vente, modulation des échéances, transfert du prêt. La négociation viendra avec l’avant-contrat, face aux propositions concurrentes.',
              'Faire confirmer le respect de la règle HCSF : 35 % maximum, assurance comprise.',
              c.useBroker
                ? 'Mode courtier : gardez ce rendez-vous, et obtenez cet accord de principe avant de signer le mandat : c’est le point de comparaison du courtier et la base de la négociation de ses honoraires (chapitre « Courtier : choisir et mandater »).'
                : 'Facultatif : demander à un courtier une étude de votre capacité d’emprunt pour recouper ce plafond.',
            ],
            proof: 'Accord de principe ou simulation signée par le conseiller.',
            pitfalls: ['Se contenter d’une simulation orale.', 'Prendre le taux de l’accord de principe pour acquis : seul celui de l’offre de prêt compte, et les taux peuvent bouger d’ici là.'],
            links: [
              { label: 'Prêt habitat à taux fixe (La Banque Postale)', url: 'https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-habitat-taux-fixe.html' },
              { label: 'Taux d’usure du trimestre (Banque de France)', url: usuryUrl(c.today) },
            ],
            tab: 'finance',
          },
          {
            id: 'attestation-financement',
            title: 'Obtenir une attestation de financement',
            kind: 'must',
            due: addDays(c.start, PRE_SEARCH_DUE.attestation),
            why: 'C’est la pièce qui transforme une offre d’achat en offre crédible.',
            details: [
              'Une attestation de financement n’est pas une offre de prêt : elle indique que la banque a étudié votre situation et qu’elle est disposée à financer un achat jusqu’à un certain montant, sous réserve du bien. Elle rassure le vendeur et vous place devant un acheteur qui n’a encore vu aucune banque.',
              'Quand c’est possible, faites-la établir au montant de chaque offre plutôt qu’à votre plafond : vous ne révélez pas jusqu’où vous pouvez monter.',
            ],
            actions: [
              'La demander à La Banque Postale après l’accord de principe.',
              `Montant à faire attester : ${fmtEur(R.maxPrice)} (piste ${R.label})${P ? ` et ${fmtEur(P.maxPrice)} (piste ${P.label})` : ''}.`,
              'La joindre à chaque offre d’achat, et la renouveler tous les 3 mois tant que vous cherchez.',
              ...(c.useBroker
                ? [`Mode courtier : c’est cette attestation que vous joignez à vos offres. Celle du courtier ne sert qu’en recours, si ${ref} ne réédite pas la sienne au montant de chaque offre.`]
                : []),
            ],
            proof: 'Attestation datée de moins de 3 mois.',
            pitfalls: ['La présenter comme un accord de prêt : elle n’engage pas la banque, et le vendeur le sait.'],
          },
        ],
      },
      ...(c.useBroker ? [brokerPhase(c)] : []),
      {
        id: 'p3',
        title: 'Ciblage et chasse',
        window: { start: addDays(c.start, 14), end: addDays(T, -S.offerAccepted) },
        goal: 'Devenir l’acheteur qui connaît le mieux 3 quartiers et qui répond le plus vite.',
        intro: [
          'Le marché du T2 autour des gares se gagne à la connaissance du terrain et à la vitesse. Un acheteur qui a visité 15 biens dans le même quartier sait en 10 minutes si un prix est bon ; celui qui disperse ses recherches sur 10 communes ne le sait jamais.',
          'Cette phase dure jusqu’à l’offre acceptée et repose sur trois routines : des alertes lues chaque matin, des visites menées avec la même méthode, et un registre où chaque bien est noté à froid. Vous pouvez la commencer pendant que la banque étudie votre budget : repérez et visitez, mais ne faites aucune offre avant d’avoir l’attestation de financement.',
        ],
        steps: [
          {
            id: 'gares-prioritaires',
            title: 'Choisir 3 gares prioritaires et 2 de repli',
            kind: 'must',
            due: addDays(c.start, 14),
            why: 'Concentrer vos visites sur 3 secteurs vous apprend les prix rue par rue en quelques semaines : vous reconnaîtrez une bonne affaire en 10 minutes.',
            details: [
              'Le score des gares sert à trier, pas à décider : seul le trajet réel, fait à l’heure où vous le ferez tous les jours, dit si une gare vous convient.',
              'Les fourchettes Q1–Q3 encadrent la moitié centrale des ventes DVF de T2 autour de la gare. Un bien sous le premier quartile mérite un appel immédiat, mais aussi une explication (travaux, étage, DPE, copropriété).',
            ],
            actions: [
              ...c.primaryStations.map((o, i) => `Priorité ${i + 1} : ${stationLine(o)}.`),
              ...c.backupStations.map((o) => `Repli : ${stationLine(o)}.`),
              'Faire le trajet porte-à-porte jusqu’au travail un jour de semaine à 8 h 15 depuis chaque gare.',
              'Lire la note de vigilance de chaque gare sur la carte (bruit aérien, inondation, marché étroit).',
            ],
            proof: 'Les 3 gares marquées dans vos favoris de recherche.',
            pitfalls: ['Disperser les visites sur 10 communes : vous ne saurez jamais si un prix est bon.'],
          },
          {
            id: 'alertes',
            title: 'Alertes quotidiennes sur tous les portails',
            kind: 'must',
            due: addDays(c.start, 14),
            why: 'Les annonces au juste prix partent en 48 heures. Être le premier à appeler vaut une négociation.',
            details: [
              'Une alerte ne sert que si elle est lue : fixez une heure chaque matin, traitez les nouvelles annonces avant toute autre chose et appelez pour celles qui passent vos critères. Un agent rappelle d’abord l’acheteur qui a déjà son attestation de financement.',
            ],
            actions: [
              `Onglet Rechercher : ouvrir les recherches préréglées (T2, budget ${fmtEur(R.maxPrice)}, au moins ${fmtM2(c.profile.min_surface_m2)}) sur SeLoger, SeLoger Neuf, Bien’ici et Logic-Immo Neuf, et créer une alerte e-mail sur chacune.`,
              'Laisser l’extension Chrome sur ON : chaque annonce consultée est scorée automatiquement.',
              'Routine : 10 minutes chaque matin, et appel dans l’heure pour toute annonce sous le 1er quartile DVF de la gare.',
            ],
            proof: '4 alertes actives.',
            pitfalls: [],
            tab: 'search',
          },
          {
            id: 'protocole-visite',
            title: 'Appliquer le protocole de visite',
            kind: 'must',
            due: addDays(c.start, 21),
            why: 'Une visite de 20 minutes sans méthode rate les défauts qui coûtent cher.',
            details: [
              'Dans l’ancien en copropriété (loi Carrez) : si la surface réelle est inférieure de plus de 5 % à celle indiquée dans l’acte, vous pouvez demander une baisse de prix proportionnelle dans l’année qui suit la signature. Mesurer dès la visite évite la surprise et donne un argument de négociation.',
              'DPE : depuis le 1er janvier 2025, un logement classé G ne peut plus être proposé à la location comme logement décent, et les logements F suivront en 2028. Cela ne vous empêche pas d’y habiter, mais pèse sur le prix et sur la revente.',
            ],
            actions: [
              'Mesurer vous-même la surface au télémètre laser et la comparer à la surface Carrez annoncée.',
              'Bruit : visiter en semaine en fin de journée, fenêtres fermées puis ouvertes.',
              'Humidité : traces au plafond, odeurs, moisissures derrière les meubles, ventilation présente et fonctionnelle.',
              'Électricité (tableau, différentiel 30 mA), eau chaude (âge du ballon ou de la chaudière), fenêtres (double vitrage).',
              'DPE : lettre, date et cohérence avec le chauffage réel ; montant des charges et de la taxe foncière.',
              'Parties communes : état de la cage d’escalier, de la toiture visible, de la façade.',
            ],
            proof: 'Fiche de visite remplie dans les notes de l’annonce.',
            pitfalls: ['Visiter un samedi ensoleillé seulement.'],
            tab: 'listings',
          },
          {
            id: 'neuf-programmes',
            title: 'Se positionner sur les programmes neufs, TVA 5,5 % et BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            parallelToo: true,
            due: addDays(c.start, 30),
            why: 'Les meilleurs lots partent avant même la publication en ligne, auprès des inscrits.',
            details: [
              'TVA à 5,5 % : réservée à la résidence principale d’un ménage sous plafonds de ressources, pour un logement situé dans un quartier prioritaire de la politique de la ville ou dans le périmètre prévu autour, ou vendu en BRS. Le promoteur connaît la situation de son programme : exigez qu’il l’écrive.',
              'BRS : vous achetez les droits sur le logement à un prix encadré, l’organisme de foncier solidaire garde le terrain et vous facture une redevance mensuelle. Les ressources sont plafonnées et la revente se fait à un prix encadré, à un ménage lui aussi sous plafonds.',
            ],
            actions: [
              'Lister les programmes à moins de 10 minutes à pied de vos gares cibles (SeLoger Neuf, sites des promoteurs).',
              'TVA 5,5 % : exiger du promoteur la confirmation écrite que l’adresse est éligible (quartier prioritaire ou proximité) et vos plafonds de ressources.',
              'BRS : s’inscrire auprès des organismes de foncier solidaire d’Île-de-France et des services habitat des mairies ciblées ; demander les prochaines commercialisations.',
              'Pour chaque programme : prix par lot, date de livraison contractuelle, garantie financière d’achèvement, frais de notaire réduits, place de parking incluse ou non.',
            ],
            proof: 'Inscriptions confirmées par écrit.',
            pitfalls: ['Croire la plaquette : seuls la notice descriptive et le plan du lot engagent le promoteur.'],
          },
          {
            id: 'registre-visites',
            title: 'Tenir le registre des biens vus',
            kind: 'must',
            due: addDays(T, -(S.offerAccepted + 10)),
            why: 'Comparer à froid évite les achats sur un coup de cœur.',
            details: [
              'Le registre devient votre référence de prix personnelle : après une dizaine de visites, vous savez ce que valent une cuisine refaite, un 4e sans ascenseur ou un DPE E dans vos quartiers. C’est aussi ce qui permet de justifier une offre basse auprès d’un agent.',
            ],
            actions: [
              `Statut de chaque annonce à jour dans l’onglet Annonces (${c.visited} visitée${c.visited > 1 ? 's' : ''}, ${c.favourites} favori${c.favourites > 1 ? 's' : ''} à ce jour).`,
              'Noter après chaque visite : points forts, défauts, travaux estimés, prix maximal que vous paieriez.',
            ],
            proof: 'Au moins 10 biens visités et notés avant la première offre.',
            pitfalls: [],
            tab: 'listings',
          },
          {
            id: 'docs-copro',
            title: 'Exiger les documents de copropriété AVANT l’offre',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -(S.offerAccepted + 6)),
            why: 'Les gros travaux votés ou à venir changent le vrai prix du bien de plusieurs milliers d’euros.',
            details: [
              'Ces documents devront de toute façon être annexés à la promesse de vente (procès-verbaux des assemblées des 3 dernières années, charges, fiche synthétique, fonds de travaux, plan pluriannuel s’il existe) : les obtenir avant l’offre vous permet d’en tenir compte dans le prix, au lieu de les découvrir à la signature.',
              'Un fonds de travaux faible face à un plan pluriannuel chargé annonce des appels de fonds : chiffrez votre quote-part (en tantièmes) et retirez-la de votre prix plafond.',
            ],
            actions: [
              'Demander les 3 derniers procès-verbaux d’assemblée générale, le budget et les charges annuelles, le carnet d’entretien.',
              'Demander le projet de plan pluriannuel de travaux (ou le diagnostic technique global) et le montant du fonds de travaux.',
              'Vérifier l’immatriculation au registre national des copropriétés.',
              'Signaux d’alarme : ravalement ou toiture à voter, impayés importants, procédure contre la copropriété, syndic qui change souvent.',
            ],
            proof: 'Documents reçus et lus pour chaque bien sur lequel vous faites une offre.',
            pitfalls: ['Découvrir un ravalement de 8 000 € dans le PV d’AG remis le jour du compromis.'],
            links: [{ label: 'Registre des copropriétés', url: 'https://www.registre-coproprietes.gouv.fr/' }],
          },
        ],
      },
      {
        id: 'p4',
        title: 'Offre et négociation',
        window: { start: addDays(T, -(S.offerAccepted + 20)), end: addDays(T, -S.offerAccepted) },
        goal: 'Acheter au bon prix, avec des faits, sans dépasser votre plafond.',
        intro: [
          'Une offre d’achat écrite et acceptée vous engage, vous et le vendeur, sur le prix. Vous gardez le délai de rétractation de 10 jours qui suivra l’avant-contrat, mais revenir sur une offre acceptée crée des conflits : n’en faites que pour un bien que vous achèteriez vraiment à ce prix.',
          'Dans le neuf et en BRS, la négociation porte moins sur le prix affiché que sur le lot, les frais et les options. Dans tous les cas, votre prix plafond se fixe avant la visite décisive, au calme, avec le plan de financement sous les yeux.',
        ],
        steps: [
          {
            id: 'prix-plafond',
            title: 'Calculer votre prix plafond avant la contre-visite',
            kind: 'must',
            due: addDays(T, -(S.offerAccepted + 5)),
            why: 'Le prix maximal se décide au calme, pas devant le vendeur.',
            details: [
              'Le prix plafond n’est pas le budget maximal de la banque : c’est le prix au-delà duquel ce bien précis cesse d’être une bonne affaire pour vous, travaux, charges et taxe foncière compris. Il peut être bien inférieur à votre budget.',
            ],
            actions: [
              'Onglet Annonces : ouvrir le plan de financement du bien (taux d’endettement, reste à vivre, mensualité tout compris).',
              'Comparer le prix au m² aux ventes DVF de la gare : médiane, 1er et 3e quartiles.',
              'Fixer trois prix : offre d’ouverture, prix cible, prix plafond au-delà duquel vous partez.',
            ],
            proof: 'Les trois prix notés dans l’annonce.',
            pitfalls: ['Oublier les travaux et la hausse de charges dans le prix plafond.'],
            tab: 'listings',
          },
          {
            id: 'negocier-faits',
            title: 'Négocier avec des faits écrits',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -(S.offerAccepted + 2)),
            why: 'Une baisse demandée avec des preuves s’obtient ; une baisse demandée « parce que » se refuse.',
            details: [
              'Les ventes DVF publiées par l’État sont des prix réellement payés, pas des prix affichés. Comparez-vous à des ventes récentes de la même rue ou de la même résidence, à surface et étage proches.',
            ],
            actions: [
              'Joindre les ventes DVF comparables (même rue ou même résidence) depuis app.dvf.etalab.gouv.fr.',
              'DPE F ou G : joindre un devis de travaux pour gagner une classe et le déduire du prix.',
              'Signaler les travaux votés ou annoncés, la durée de mise en vente, les défauts relevés.',
              'Joindre l’attestation de financement : vous êtes l’acheteur sans risque.',
            ],
            proof: 'Offre écrite argumentée.',
            pitfalls: ['Annoncer son budget maximal à l’agent immobilier.'],
            links: [{ label: 'Ventes DVF (Etalab)', url: 'https://app.dvf.etalab.gouv.fr/' }],
          },
          {
            id: 'offre-ecrite',
            title: 'Faire une offre d’achat écrite et encadrée',
            kind: 'must',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -S.offerAccepted),
            why: 'Une offre acceptée engage les deux parties sur le prix : elle se prépare.',
            details: [
              'Aucune somme ne peut vous être demandée avec une offre d’achat : un engagement d’acheter accompagné d’un versement est nul (article 1589-1 du Code civil). Le dépôt de garantie ne se verse qu’à l’avant-contrat, au séquestre du notaire.',
            ],
            actions: [
              'Indiquer le prix, une validité courte (5 à 7 jours), la condition d’obtention du prêt et la date souhaitée de signature.',
              'Joindre l’attestation de financement de moins de 3 mois.',
              'N’envoyer une offre que pour un bien que vous achèteriez vraiment à ce prix.',
            ],
            proof: 'Offre signée par le vendeur.',
            pitfalls: [],
          },
          {
            id: 'reservation-choix',
            title: 'Choisir le lot et négocier avec le promoteur',
            kind: 'must',
            routes: ['neuf', 'brs'],
            tab: 'vefa',
            due: addDays(T, -S.offerAccepted),
            why: 'Dans le neuf, la négociation porte sur le lot, les frais et les options plus que sur le prix affiché.',
            details: [
              'Un promoteur accepte plus facilement des frais de notaire offerts, une remise sur la place de parking ou des options qu’une baisse du prix affiché, qui servirait de référence aux autres acheteurs du programme. En fin de commercialisation, les derniers lots se négocient davantage.',
            ],
            actions: [
              'Comparer 3 lots : étage, orientation, vis-à-vis, nuisances du chantier voisin.',
              'Négocier les frais de notaire offerts, une place de parking, des options (cuisine, revêtements) ou la prise en charge des intérêts intercalaires par le promoteur, à demander comme geste commercial.',
              'Vérifier que le prix entre dans votre enveloppe, frais et intérêts intercalaires compris : saisissez le prix et la date de livraison du lot dans le simulateur « Achat sur plan ».',
            ],
            proof: 'Proposition écrite du promoteur.',
            pitfalls: ['Choisir un lot au rez-de-chaussée sur rue sans l’avoir vu à l’échelle du quartier.'],
          },
        ],
      },
      {
        id: 'p5',
        title: 'Avant-contrat',
        window: { start: addDays(T, -S.offerAccepted), end: addDays(T, -(S.preContract - 10)) },
        goal: 'Un avant-contrat qui vous protège si le prêt ou le bien pose problème.',
        intro: [
          'L’avant-contrat (compromis ou promesse dans l’ancien, contrat de réservation dans le neuf et en BRS) est le document qui vous protège. Ce qui n’y est pas écrit ne vous protège pas : condition de prêt chiffrée, montant et sort du dépôt de garantie, date de signature.',
          'Vous disposez ensuite de 10 jours pour vous rétracter sans motif ni frais, à compter du lendemain de la première présentation de la lettre recommandée qui vous le notifie (ou de sa remise en main propre). Dès la signature, l’horloge du prêt démarre aussi : la condition suspensive vous laisse au moins un mois, le minimum légal, pour obtenir l’offre de prêt. Demandez 60 jours : c’est le temps de déposer les demandes, de mettre les banques en concurrence et d’intégrer les aides (chapitre suivant, « Financement »).',
        ],
        steps: [
          {
            id: 'notaire',
            title: 'Choisir votre propre notaire',
            kind: 'bold',
            due: addDays(T, -(S.preContract + 8)),
            why: 'Sans surcoût : les deux notaires se partagent les émoluments. Le vôtre défend vos intérêts et relit l’avant-contrat.',
            details: [
              'Les émoluments des notaires sont fixés par un tarif réglementé : en avoir deux ne coûte pas plus cher à l’acheteur. Le vôtre vérifie l’avant-contrat avant que vous le signiez, suit les pièces d’urbanisme et de copropriété, et coordonne la date de signature avec votre banque.',
            ],
            actions: ['Désigner votre notaire dès l’offre acceptée et lui transmettre l’offre et les documents reçus.'],
            proof: 'Coordonnées du notaire transmises au vendeur ou au promoteur.',
            pitfalls: [],
          },
          {
            id: 'conditions-suspensives',
            title: 'Verrouiller les conditions suspensives',
            kind: 'must',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -S.preContract),
            why: 'C’est votre assurance de récupérer le dépôt de garantie si la banque refuse.',
            details: [
              'Le Code de la consommation impose qu’un achat financé par un prêt soit conclu sous la condition suspensive de son obtention, pour au moins un mois. Si le prêt est refusé alors que vous avez demandé un prêt conforme à la clause, l’avant-contrat tombe et le dépôt de garantie vous est rendu.',
              'Si plusieurs prêts financent l’achat, le refus de l’un d’eux, s’il représente au moins 10 % du capital emprunté, vous dégage aussi des autres prêts déjà accordés.',
            ],
            actions: [
              `Condition de prêt : montant maximal ${fmtEur(c.routes.ancien.borrowed || R.borrowed)}, taux maximal égal au taux de votre accord de principe, actualisé au jour de la signature, + 0,30 point, durée ${c.years} ans, délai d’obtention de ${S.loanConditionDays} jours (minimum légal : 1 mois ; l’usage va de 45 à 60 jours).`,
              'Si la clause fixe un délai pour déposer les demandes de prêt, vérifier qu’il vous laisse au moins 10 jours : votre dossier est déjà prêt, il n’y manque que l’avant-contrat.',
              'Viser des prêts « auprès de tout établissement de crédit » sans nommer une banque : vous restez libre d’en changer jusqu’à l’offre.',
              'Citer explicitement le PTZ et le prêt Action Logement si votre plan en dépend.',
              'Dépôt de garantie : aucun plafond légal dans l’ancien (usage : 5 à 10 %) ; négocier 5 % au plus, versé au séquestre du notaire, jamais au vendeur.',
              'Délai de rétractation : 10 jours à compter du lendemain de la première présentation de la lettre recommandée qui vous notifie l’avant-contrat (ou de sa remise en main propre).',
            ],
            proof: 'Avant-contrat relu par votre notaire.',
            pitfalls: ['Demander un prêt différent de celui décrit dans la clause (montant plus élevé, durée plus courte) : un refus ne vous protégerait pas et le vendeur pourrait garder le dépôt.'],
          },
          {
            id: 'contrat-reservation',
            title: 'Contrat de réservation : les contrôles du neuf et du BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            tab: 'vefa',
            due: addDays(T, -S.preContract),
            why: 'Le contrat de réservation fixe le prix, la date de livraison et ce que vous recevrez.',
            details: [
              'Le dépôt de garantie est versé sur un compte spécial ouvert à votre nom (à la banque ou chez le notaire), jamais au promoteur. Vous disposez de 10 jours pour vous rétracter, sans motif ni pénalité, à compter du lendemain de la première présentation de la lettre recommandée qui vous notifie le contrat (ou de sa remise en main propre).',
              'Le dépôt vous est rendu sans retenue notamment si les prêts prévus au contrat ne sont pas obtenus ou sont accordés pour un montant inférieur de 10 % aux prévisions, si le prix de vente dépasse de plus de 5 % le prix prévisionnel révisé, ou si le logement perd plus de 10 % de sa valeur par rapport à ce qui était prévu. La restitution doit intervenir dans les 3 mois de votre demande.',
              'Pendant le chantier, vous ne remboursez pas encore le crédit : la banque verse les fonds au promoteur à chaque appel, et vous payez seulement des intérêts intercalaires sur les sommes déjà versées, plus l’assurance emprunteur. Ils sont dus dès le premier déblocage et s’arrêtent quand le remboursement commence, après la livraison. Tant que vous êtes locataire, ils s’ajoutent à votre loyer. Ils ne sont pas compris dans le TAEG de l’offre (service-public.fr) : chiffrez-les à part avec le simulateur.',
            ],
            actions: [
              'Dépôt de garantie légal : au plus 5 % du prix si l’acte de vente est signé dans l’année, 2 % s’il l’est entre 1 et 2 ans, rien au-delà.',
              'Notice descriptive et plan du lot annexés ; surface habitable ; parking inclus ou non.',
              'Date de livraison ferme ; clause pénale fixant les pénalités de retard (sans elle, aucune pénalité n’est due d’office) ; liste des causes légitimes de report.',
              'Garantie financière d’achèvement mentionnée.',
              'Appels de fonds plafonnés : 35 % aux fondations, 70 % hors d’eau, 95 % à l’achèvement, solde à la livraison.',
              'Chiffrer avec le simulateur « Achat sur plan » ce que vous paierez jusqu’aux clés : intérêts intercalaires, assurance et loyer, mois par mois.',
              'Faire écrire au contrat les prêts prévus (montants, durée, taux maximal), comme pour une condition suspensive : la demande de prêt suit aussitôt (chapitre « Financement »).',
              'BRS : agrément de l’organisme de foncier solidaire, plafonds de ressources, montant de la redevance et formule de revente.',
            ],
            proof: 'Contrat de réservation relu par votre notaire.',
            pitfalls: ['Signer sans notice descriptive détaillée.'],
            links: [
              { label: 'Contrat de réservation en VEFA (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2963' },
              { label: 'Acheter sur plan (ANIL)', url: 'https://www.anil.org/votre-besoin/acheter/types-dachat/achat-sur-plan/' },
            ],
          },
        ],
      },
      {
        id: 'p6',
        title: 'Financement',
        window: { start: addDays(T, -S.preContract), end: c.loanOfferIssued },
        goal: 'La meilleure offre de prêt, aides et assurance comprises, avant la fin de la condition suspensive.',
        intro: [
          'L’avant-contrat signé est la pièce qui manquait : les banques peuvent maintenant étudier votre projet réel (prix, bien, plan de financement) et s’engager. Le délai de la condition suspensive court depuis la signature de l’avant-contrat, sans attendre la fin de la rétractation : tout ce chapitre doit tenir dedans. D’où la règle : déposer toutes les demandes la même semaine.',
          'C’est aussi maintenant que se jouent les aides et l’assurance : le PTZ et le prêt Action Logement doivent figurer dans le plan de financement, et l’assurance déléguée être validée, avant que la banque n’émette son offre. Les ajouter après obligerait à faire réémettre l’offre et retarderait la signature.',
        ],
        steps: [
          {
            id: 'dossier-pret',
            title: 'Déposer les demandes de prêt avec l’avant-contrat, vite et avec preuve',
            kind: 'must',
            due: addDays(T, -S.loanFiled),
            why: 'En cas de refus, c’est la preuve d’une demande rapide et conforme à la clause qui vous permet de récupérer le dépôt de garantie.',
            details: [
              'L’avant-contrat est une pièce obligatoire de la demande de prêt : c’est pourquoi la demande proprement dite se fait maintenant, et non avant la recherche. Votre dossier est prêt depuis la phase Fondations ; il n’y manquait que l’avant-contrat signé.',
              'La Cour de cassation a jugé (3e chambre civile, 12 février 2014) qu’une clause imposant de déposer la demande de prêt dans les 10 jours de l’avant-contrat ajoute aux exigences légales, et qu’une demande adressée à un courtier vaut demande de prêt. Ne jouez pas pour autant avec les délais : un dépôt rapide et prouvé reste votre meilleure protection.',
            ],
            actions: [
              c.useBroker
                ? `Vérifier d’abord que votre mandat court encore jusqu’à l’offre de prêt (date de fin écrite) ; sinon, le prolonger par écrit. Puis remettre au courtier, dans la semaine, le dossier complet avec l’avant-contrat signé (courrier ci-dessous), exiger son accusé de réception daté, et déposer vous-même la même demande chez ${ref} si votre mandat vous le permet : deux circuits, les mêmes chiffres, la même semaine, et aucune banque qui reçoit le dossier deux fois.`
                : `Envoyer le même dossier, avec l’avant-contrat signé, à ${ref}, à deux autres banques et à un courtier, la même semaine : des propositions faites au même moment, sur les mêmes chiffres, sont comparables.`,
              'Demander exactement le prêt décrit dans la condition suspensive : montant au plus égal, même durée, taux au plus égal au taux maximal.',
              ...(offPlan
                ? [
                    'Achat sur plan : demander que l’apport paie les premiers appels de fonds, puis le PTZ avant le prêt principal, et le faire écrire dans l’offre.',
                    'Achat sur plan : différé total (intérêts ajoutés au capital) seulement si le loyer et les intérêts intercalaires cumulés dépassent votre budget, car il coûte plus cher au total.',
                  ]
                : []),
              'Garder la preuve de chaque dépôt (e-mail ou courrier daté) et chaque réponse écrite, accord comme refus.',
            ],
            proof: c.useBroker ? `Accusé de réception daté du courtier (et de ${ref} si vous la sollicitez).` : 'Accusés de réception datés des banques et du courtier.',
            pitfalls: [
              'Attendre la fin du délai de rétractation pour déposer : le délai de la condition suspensive court déjà depuis la signature.',
              'Demander un prêt différent de celui décrit dans la clause (montant plus élevé, durée plus courte) : un refus ne vous protégerait pas et le vendeur pourrait garder le dépôt.',
            ],
            tab: 'banks',
          },
          ...(alEligible
            ? [
                {
                  id: 'action-logement',
                  title: 'Déposer la demande de prêt Action Logement avec l’avant-contrat',
                  kind: 'must',
                  due: addDays(T, -S.loanFiled),
                  why: `Jusqu’à 30 000 € à 1 % en zone A, cumulable avec le PTZ : il remplace la partie la plus chère du prêt principal. ${R.actionLogement > 0 ? `Votre plan en piste ${R.label} en intègre ${fmtEur(R.actionLogement)}.` : P && P.actionLogement > 0 ? `Votre piste parallèle ${P.label} en intègre ${fmtEur(P.actionLogement)} ; votre piste ${R.label} n’en intègre pas.` : 'Votre plan actuel n’en intègre pas : vérifiez si votre projet y ouvre droit.'}`,
                  details: [
                    'Le prêt Action Logement est accordé par Action Logement, pas par la banque, mais il entre dans le plan de financement et dans le calcul d’endettement de la banque principale : son accord doit arriver avant que la banque n’émette son offre.',
                    'La demande se fait en ligne et se complète avec l’avant-contrat (compromis ou contrat de réservation) et le plan de financement. Action Logement demande à recevoir le dossier complet plusieurs semaines avant la signature chez le notaire (30 jours ouvrés selon sa page de présentation) : déposez-le dans la semaine de l’avant-contrat et vérifiez le délai en vigueur sur votre espace.',
                    'Ses conditions (montant, taux, entreprises éligibles, plafonds de ressources) sont fixées par Action Logement et peuvent évoluer : vérifiez-les sur votre espace le jour de la demande.',
                  ],
                  actions: [
                    'Déposer la demande en ligne dans la semaine qui suit la signature de l’avant-contrat, avec l’avant-contrat, le plan de financement et les pièces listées dans votre dossier : il doit être complet au moins 30 jours ouvrés avant la signature chez le notaire.',
                    'Si votre dossier demande une pièce établie par votre employeur, la demander dès l’ouverture du dossier : le prêt est accordé « sous réserve de l’accord éventuel de l’employeur » (page Prêt accession d’Action Logement).',
                    'Vérifier chaque pièce avant l’envoi : une fois le dossier transmis, il ne peut plus être modifié en ligne.',
                    'Transmettre l’accord écrit à la banque dès réception, avant l’émission de son offre.',
                  ],
                  proof: 'Accord écrit d’Action Logement, transmis à la banque.',
                  pitfalls: ['Attendre l’accord de la banque pour déposer : la réponse d’Action Logement arriverait après l’offre de prêt, qu’il faudrait faire réémettre.'],
                  links: [{ label: 'Prêt accession — Action Logement', url: 'https://www.actionlogement.fr/le-pret-accession' }],
                },
              ]
            : []),
          {
            id: 'concurrence-banques',
            title: c.useBroker ? `Faire jouer la concurrence par le courtier, ${ref} en point de comparaison` : 'Mettre La Banque Postale en concurrence : 2 banques + 1 courtier',
            kind: 'bold',
            due: addDays(T, -S.bankProposals),
            why: c.saving10bp > 0 ? `Chaque 0,10 point vaut ${fmtEur(c.saving10bp)} d’intérêts sur votre prêt principal.` : 'Une offre concurrente écrite est le seul levier qui fait baisser un taux.',
            details: [
              'Les conditions publiques diffèrent nettement d’un réseau à l’autre : frais de dossier de 1 % du prêt avec un minimum de 400 € au CIC, 500 € à La Banque Postale et 850 € chez LCL ; prêts jeunes à taux zéro à la Caisse d’Épargne Île-de-France et à la Banque Populaire ; garantie Crédit Logement (en partie restituée en fin de prêt) ou caution propre au réseau. L’onglet Banques résume ces différences, sources officielles à l’appui.',
              'Courtier : il doit être immatriculé à l’ORIAS et ne peut rien vous faire payer avant le versement effectif des fonds prêtés (article L519-6 du Code monétaire et financier). Ses honoraires s’ajoutent au coût du crédit : saisissez-les dans son offre pour comparer honnêtement.',
              'Faire jouer la concurrence ne vous engage à rien : une demande de prêt n’est pas un contrat, et refuser une offre de prêt ne coûte rien (ni la banque ni un intermédiaire ne peut alors vous demander de frais d’étude).',
            ],
            actions: [
              ...(c.useBroker
                ? [
                    'Demander au courtier, une semaine après le dépôt, la liste des banques sollicitées et l’état de chaque demande (courrier ci-dessous) ; exiger chaque proposition écrite et chaque refus.',
                    'Saisir chaque proposition dans l’onglet Banques avec le modèle « Offre obtenue par un courtier » : ses honoraires y sont pré-remplis et comptés dans le coût réel ; corrigez-les s’ils diffèrent de votre mandat.',
                    `Ne solliciter vous-même, en plus de ${ref}, qu’une banque absente de la liste du courtier, et le lui dire par écrit : une banque saisie par les deux canaux reçoit deux dossiers concurrents, et une offre obtenue en direct auprès d’une banque qu’il a sollicitée peut rendre ses honoraires exigibles selon votre mandat.`,
                    `Relancer ${ref} (et toute banque sollicitée vous-même) une semaine après le dépôt ; le courtier relance les siennes. Comptez 2 à 3 semaines pour une réponse écrite.`,
                  ]
                : ['Relancer chaque banque une semaine après le dépôt : comptez 2 à 3 semaines pour obtenir une réponse écrite.']),
              'Partir de l’annuaire de l’onglet Banques : pour chaque réseau, ce que disent ses grilles officielles, les questions à poser et une offre type à pré-remplir.',
              ...(c.usesPtz && under36
                ? [`Moins de 36 ans avec PTZ : demander les prêts jeunes à taux zéro — Primo Jeunes de la Caisse d’Épargne Île-de-France (jusqu’à 20 000 €, annoncé jusqu’au 31/12/2026${addDays(T, -S.loanFiled) > IDF_FIRST_BUYER_OFFERS_END ? ' : demandez s’il a été reconduit' : ''}) et PTZ+X de la Banque Populaire (jusqu’à 25 000 €, sans date de fin publiée).`]
                : []),
              'Saisir chaque proposition écrite dans l’onglet Banques : il calcule le coût réel (frais de changement compris), le verdict et le taux exact à obtenir de La Banque Postale pour égaler la meilleure offre.',
              'Suivre ensuite le chapitre « Changer de banque ? » : décision, négociation, puis changement seulement s’il vaut l’effort.',
            ],
            proof: 'Au moins 2 propositions écrites saisies dans l’onglet Banques.',
            pitfalls: ['Accepter une domiciliation des revenus ou des produits annexes sans les chiffrer.', 'Comparer des propositions sur le taux nominal au lieu du coût total.'],
            tab: 'banks',
          },
          {
            id: 'assurance-delegation',
            title: 'Faire valider une assurance emprunteur déléguée avant l’offre',
            kind: 'bold',
            due: addDays(T, -S.delegation),
            why: c.insuranceSaving > 0 ? `Écart de taux dans votre profil : au moins ${fmtEur(c.insuranceSaving)} d’économie sur la durée du prêt.` : 'L’assurance représente souvent le deuxième coût du crédit après les intérêts.',
            details: [
              'La banque peut exiger une assurance emprunteur, mais pas vous imposer la sienne : un contrat d’un autre assureur doit être accepté s’il offre des garanties équivalentes à ses critères, listés dans sa fiche standardisée d’information. Un refus doit être motivé par écrit.',
              'Comparez le coût total sur la durée, à quotité égale, et regardez comment la cotisation est calculée : sur le capital initial (montant fixe) ou sur le capital restant dû (montant qui baisse avec le temps).',
            ],
            actions: [
              'Repartir de la fiche standardisée d’information de la banque retenue : elle liste ses critères d’équivalence.',
              'Faire établir au moins deux propositions d’assurance individuelle à ces critères, au montant et à la durée exacts du prêt demandé.',
              'Loi Lemoine : pas de questionnaire de santé si votre part assurée est inférieure ou égale à 200 000 € et que le prêt se termine avant vos 60 ans.',
              'Déposer la demande auprès de la banque avant l’émission de l’offre : jusqu’à la signature de l’offre, elle ne peut pas refuser un contrat aux garanties équivalentes, doit motiver tout refus, et ne peut ni modifier le taux ou les conditions du prêt ni facturer de frais en échange (articles L313-30 et L313-32 du Code de la consommation). Si l’offre est déjà émise, elle a 10 jours ouvrés pour répondre et émettre une offre modifiée (article L313-31).',
            ],
            proof: 'Attestation d’équivalence de garanties acceptée par la banque.',
            pitfalls: [
              'Comparer des quotités différentes : à deux emprunteurs, comparez à quotité identique.',
              'Faire valider la délégation après l’émission de l’offre : l’offre devra être modifiée, ce qui retarde la signature.',
            ],
          },
        ],
      },
      {
        id: 'p6-banque',
        title: 'Changer de banque ?',
        window: { start: addDays(T, -S.bankProposals), end: switching ? addDays(T, -10) : addDays(T, -S.bankNegotiation) },
        goal: 'Décider avec des chiffres, négocier d’abord, et changer sans perdre ni temps ni aide si cela vaut l’effort.',
        intro: [
          `Rester à ${ref} n’est pas une obligation : n’importe quelle banque peut financer votre achat, et aucune ne peut vous imposer d’y transférer vos revenus sans contrepartie écrite. Ce chapitre se joue après l’avant-contrat, pendant le délai de la condition suspensive : c’est quand les banques font des propositions écrites sur votre projet réel que vous pouvez comparer, négocier, puis changer si le gain le justifie.`,
          'Le bon critère n’est pas le taux affiché mais le coût réel sur la durée pendant laquelle vous garderez le bien : intérêts, assurance, garantie (nette de ce qui est restitué), frais de dossier, frais de compte et indemnités de remboursement anticipé à la revente. L’onglet Banques fait ce calcul au centime pour chaque offre écrite.',
          bankVerdictIntro(B),
        ],
        steps: [
          {
            id: 'banque-decision',
            title: 'Trancher : rester, négocier ou changer de banque',
            kind: 'must',
            due: addDays(T, -S.bankDecision),
            why: decisionWhy,
            details: [
              'Le seuil retenu par l’application est de 0,5 % du capital emprunté, avec un minimum de 1 000 € : en dessous, le temps passé, la nouvelle garantie, l’ouverture d’un compte et le risque de retarder la vente pèsent plus lourd que le gain. Ce n’est pas une règle légale mais une marge de prudence : un gain plus faible peut valoir le changement si l’offre est aussi plus souple.',
              'La souplesse compte autant que le prix : modulation des mensualités, report d’échéances, transfert du prêt sur un futur achat, indemnités supprimées en cas de revente. L’onglet Banques compte ces clauses pour chaque offre (colonne « Souplesse ») et signale celles que vous perdriez en changeant.',
            ],
            actions: [
              'Ouvrir l’onglet Banques et vérifier que chaque offre saisie reprend une proposition écrite (offre, simulation signée ou fiche d’information standardisée européenne) : taux, assurance, garantie, frais de dossier, frais de compte, clauses.',
              'Régler la durée de détention prévue : si vous revendez avant la fin du prêt, les indemnités de remboursement anticipé et la garantie comptent autant que le taux.',
              ...(B.available ? B.details.slice(0, 4).map((d) => `Comparateur : ${d}`) : []),
              `Règle de décision : négocier d’abord avec ${ref} ; changer seulement si elle refuse de s’aligner et que le gain dépasse le seuil${B.threshold > 0 ? ` (${fmtEur(B.threshold)})` : ''}.`,
            ],
            proof: 'Verdict de l’onglet Banques fondé sur au moins deux offres écrites complètes.',
            pitfalls: [
              'Changer de banque pour quelques centièmes de point : les démarches et le risque de retard coûtent plus que le gain.',
              'Comparer une offre écrite à une simulation en ligne ou à un taux moyen : seules des offres écrites, au même montant et à la même durée, sont comparables.',
            ],
            tab: 'banks',
          },
          {
            id: 'banque-negocier',
            title: `Faire s’aligner ${ref} avec l’offre écrite`,
            kind: 'bold',
            due: addDays(T, -S.bankNegotiation),
            why: negotiable
              ? `Le comparateur calcule le taux exact à obtenir : ${fmtPct(B.breakEven)} au plus chez ${ref}, à conditions identiques, pour égaler ${best}.`
              : 'Une offre concurrente écrite est l’argument le plus efficace pour obtenir un meilleur taux ou des frais réduits, même si vous ne comptez pas changer.',
            details: [
              'Une banque n’aligne pas toujours son taux, mais elle bouge souvent sur ce qui lui coûte peu : frais de dossier, tenue de compte, indemnités en cas de revente, acceptation de la délégation d’assurance. L’onglet Banques convertit chacun de ces gestes en euros sur votre durée de détention.',
              'Si la banque propose un meilleur taux en échange de la domiciliation de vos revenus, c’est légal à condition que l’avantage individualisé soit écrit dans l’offre et que l’engagement ne dépasse pas 10 ans ; les frais du compte entrent alors dans le TAEG. Sans contrepartie, elle ne peut ni vous l’imposer ni vous pénaliser si vous refusez.',
            ],
            actions: [
              'Demander un rendez-vous consacré à votre proposition de prêt, avec l’offre concurrente écrite (ou sa fiche d’information standardisée européenne) en main.',
              negotiable
                ? `Annoncer un objectif précis : ${fmtPct(B.breakEven)} de taux nominal, ou un ensemble qui coûte autant (frais de dossier supprimés, délégation d’assurance acceptée).`
                : 'Annoncer un objectif précis : le taux et les frais de la meilleure offre concurrente.',
              'Demander aussi, par écrit : frais de dossier réduits ou supprimés, pas d’indemnités de remboursement anticipé en cas de revente, modulation et transfert du prêt prévus au contrat.',
              'Saisir la réponse dans l’onglet Banques avec le modèle « La Banque Postale — contre-offre après négociation » : le verdict se met à jour.',
              'Fixer un délai de réponse d’une semaine : au-delà, la meilleure offre devient votre plan A.',
            ],
            proof: `Contre-proposition écrite de ${ref}, saisie dans l’onglet Banques.`,
            pitfalls: [
              'Attendre la signature de l’offre pour négocier : ensuite, tout changement passe par un avenant ou une renégociation payants (La Banque Postale, tarifs 2027 : renégociation 1,5 % du capital restant dû, entre 600 et 2 500 € ; avenant 1 %, entre 250 et 500 €).',
              'Accepter un taux plus bas contre une assurance groupe plus chère ou des produits annexes non chiffrés.',
            ],
            tab: 'banks',
          },
          sw({
            id: 'banque-accord-nouvelle',
            title: `Retenir ${best} et obtenir son accord écrit sur le montage exact`,
            kind: 'must',
            due: addDays(T, -S.newBankAgreement),
            why: 'On ne change de banque qu’avec un accord écrit en main, jamais sur une simulation : c’est lui qui lance l’émission de l’offre de prêt par la nouvelle banque.',
            details: [
              `Un accord n’engage pas encore la banque : seule l’offre de prêt le fait. Tant que vous ne l’avez pas, la proposition de ${ref} reste votre solution de repli.`,
              'La garantie change souvent avec la banque. Crédit Logement intervient pour ses banques partenaires (dont La Banque Postale, BNP Paribas, Société Générale, LCL, CIC, Crédit Agricole et Crédit Mutuel) et restitue une partie de sa participation en fin de prêt ; les Caisses d’Épargne et les Banques Populaires n’en font pas partie et s’appuient sur d’autres cautions (CEGC dans l’exemple officiel de la Caisse d’Épargne Île-de-France, CASDEN pour les agents publics). Coût et part restituée diffèrent : vérifiez la garantie de chaque offre.',
            ],
            actions: [
              `Confirmer à ${best}${c.useBroker ? ' (par le courtier, si c’est lui qui vous l’a présentée)' : ''} que vous retenez sa proposition et lui demander un accord écrit sur le montage exact de votre avant-contrat, sur ${c.years} ans (selon le bien retenu : piste ${R.label}, ${montage(R)}${P && P.eligible ? ` ; piste ${P.label}, ${montage(P)}` : ''}).`,
              ...(c.usesPtz ? ['Faire confirmer par écrit qu’elle distribue le PTZ : seuls les établissements ayant signé une convention avec l’État le peuvent, et aucun n’est obligé de l’accorder.'] : []),
              'Demander quelle garantie elle prendra (Crédit Logement, caution de son réseau, hypothèque) et son coût exact, puis corriger l’offre dans l’onglet Banques si besoin.',
            ],
            proof: 'Accord écrit de la nouvelle banque sur le montage de l’avant-contrat.',
            pitfalls: [`Annoncer votre départ à ${ref} avant d’avoir l’offre de prêt de la nouvelle banque : gardez deux solutions jusqu’au bout.`],
            tab: 'banks',
          }),
          sw({
            id: 'banque-notaire',
            title: 'Prévenir le notaire du changement de banque',
            kind: 'must',
            due: addDays(T, -S.notaryUpdate),
            why: 'Le notaire doit savoir quelle banque finance l’achat : c’est elle qui lui versera les fonds, et il vérifie que le prêt obtenu correspond à la condition suspensive de l’avant-contrat.',
            details: [
              'Si la condition suspensive vise des prêts « auprès de tout établissement de crédit » (étape « Verrouiller les conditions suspensives »), changer de banque ne pose aucun problème tant que le prêt reste conforme à la clause : montant au plus égal, même durée, taux au plus égal au taux maximal. Si l’offre de la nouvelle banque risque d’arriver après l’échéance de la condition, demandez au notaire un avenant de prolongation, signé par le vendeur, avant l’expiration du délai.',
            ],
            actions: [
              `Donner au notaire les coordonnées de ${best} : c’est elle qui lui versera les fonds le jour de l’acte.`,
              'Vérifier avec lui que le prêt de la nouvelle banque respecte la clause (montant, durée, taux maximal).',
              'Si la clause ne vise qu’une banque, lui en parler tout de suite : un avenant signé par le vendeur peut être nécessaire.',
              'Lister tous les prêts du plan de financement (prêt principal, PTZ, Action Logement) avec leurs montants.',
              'Conserver chaque demande et chaque réponse écrite des banques sollicitées.',
            ],
            proof: 'Notaire informé par écrit, coordonnées de la nouvelle banque transmises.',
            pitfalls: ['Demander à la nouvelle banque un prêt différent de celui décrit dans la clause (montant plus élevé, durée plus courte) : un refus ne vous protégerait pas.'],
          }),
          ...(c.usesPtz || usesAl
            ? [
                sw({
                  id: 'banque-aides',
                  title: aidsTitle,
                  kind: 'must',
                  due: addDays(T, -S.notaryUpdate),
                  why: 'Ces prêts aidés entrent dans le plan de financement et dans le calcul d’endettement de la banque principale : un changement de banque doit les reprendre à l’identique.',
                  details: [
                    'Le PTZ est accordé par la banque, dans la limite fixée par la réglementation (coût de l’opération, zone, revenus) : son montant ne dépend pas de la banque, mais sa distribution, si. Le prêt Action Logement est accordé par Action Logement lui-même ; la banque principale l’intègre à son calcul d’endettement (35 % au plus, assurance comprise).',
                  ],
                  actions: [
                    ...(c.usesPtz ? [`PTZ : vérifier que la nouvelle banque reprend le même montant (${fmtEur(planPtz)} en piste ${R.ptz > 0 ? R.label : P.label}).`] : []),
                    ...(usesAl ? ['Action Logement : prévenir votre conseiller du changement de banque, lui transmettre le nouveau plan de financement et demander quelles pièces refaire.'] : []),
                    'Contrôler que le total des prêts et votre apport correspondent exactement au plan de financement de l’avant-contrat.',
                  ],
                  proof: 'Plan de financement de la nouvelle banque, aides comprises.',
                  pitfalls: ['Découvrir à l’offre qu’une aide a disparu du plan : l’endettement remonte et l’offre doit être refaite.'],
                }),
              ]
            : []),
          sw({
            id: 'banque-assurance',
            title: 'Faire valider l’assurance déléguée par la nouvelle banque',
            kind: 'must',
            due: addDays(T, -S.delegation),
            why: `L’équivalence de garanties s’apprécie au regard des critères de chaque banque : l’accord obtenu chez ${ref} ne vaut pas pour ${best}.`,
            details: [
              'La règle est la même partout : la banque peut exiger une assurance emprunteur, pas vous imposer son contrat. Chacune choisit ses critères d’équivalence dans une liste commune établie par le Comité consultatif du secteur financier (CCSF) et les rend publics.',
            ],
            actions: [
              'Demander à la nouvelle banque sa fiche standardisée d’information, qui liste ses critères d’équivalence.',
              'Faire établir par votre assureur une proposition à ces critères, au nouveau montant et à la nouvelle durée.',
              'Déposer la demande avant l’émission de l’offre ; la banque doit motiver un refus et, si l’offre est déjà émise, répondre sous 10 jours ouvrés avec une offre modifiée.',
            ],
            proof: 'Accord écrit de la nouvelle banque sur la délégation.',
            pitfalls: ['Faire valider la délégation après l’émission de l’offre : l’offre devra être modifiée, ce qui peut retarder la signature.'],
          }),
          sw({
            id: 'banque-offre',
            title: `Contrôler et accepter l’offre de prêt de ${best}`,
            kind: 'must',
            due: addDays(T, -S.loanOfferAccepted),
            why: 'L’offre de prêt est le seul document qui engage la banque : c’est elle, et non la simulation, qu’il faut comparer une dernière fois.',
            details: [
              'Si l’offre arrive plus tard que prévu, demandez tout de suite au notaire un avenant prolongeant la condition suspensive, avant qu’elle n’expire. Une fois acceptée, l’offre tombe si la vente n’est pas signée dans les 4 mois ; seuls des frais d’étude limités peuvent alors vous être réclamés.',
            ],
            actions: [
              'Comparer l’offre à la fiche d’information standardisée européenne et à l’accord écrit de la banque : taux, TAEG, assurance, garantie, frais, indemnités de remboursement anticipé, clauses de souplesse.',
              'Saisir les chiffres définitifs dans l’onglet Banques : le verdict doit rester « Changer ».',
              'Respecter les délais : offre maintenue 30 jours au moins, acceptation au plus tôt le 11e jour après réception.',
              `Si ${ref} vous a aussi envoyé une offre, la laisser expirer ou la refuser par écrit : aucun frais d’étude ne peut vous être demandé.`,
            ],
            proof: 'Offre de la nouvelle banque acceptée et retournée.',
            pitfalls: ['Accepter deux offres de prêt pour le même achat : chaque offre acceptée est un contrat.'],
            tab: 'banks',
          }),
          sw({
            id: 'banque-compte',
            title: 'Organiser vos comptes : nouveau compte, mobilité, clôture',
            kind: 'must',
            due: addDays(T, -10),
            why: 'La nouvelle banque vous demandera en général un compte chez elle pour prélever les mensualités ; y transférer vos revenus est une autre question, qui se négocie.',
            details: [
              'La mobilité bancaire est gratuite. Avec votre accord écrit, la nouvelle banque obtient de l’ancienne la liste de vos prélèvements et virements récurrents, puis prévient elle-même les organismes concernés. Les livrets et comptes à terme ne sont pas concernés : ils peuvent rester où ils sont.',
              'Si vous demandez la clôture, l’ancien compte ne peut être fermé que s’il n’est pas à découvert ; pendant 13 mois, l’ancienne banque doit ensuite vous signaler gratuitement toute opération présentée sur le compte clos.',
            ],
            actions: [
              'Ouvrir le compte demandé et vérifier que ses frais de tenue de compte sont ceux saisis dans l’onglet Banques.',
              'Domiciliation des salaires : refusez-la si aucun avantage écrit n’y est attaché ; si vous l’acceptez, vérifiez que l’avantage figure dans l’offre et que l’engagement ne dépasse pas 10 ans.',
              'Si vous transférez tout : signer le mandat de mobilité bancaire auprès de la nouvelle banque ; les deux banques ont alors 22 jours ouvrés pour faire les démarches.',
              `Garder votre compte chez ${ref} ouvert et approvisionné jusqu’au dernier prélèvement ou chèque en cours, puis décider de le clôturer ou non.`,
            ],
            proof: 'Compte ouvert, coordonnées transmises au notaire, mandat de mobilité signé si vous transférez.',
            pitfalls: ['Clôturer l’ancien compte trop tôt : un prélèvement rejeté le mois de l’achat coûte des frais et fait mauvais effet.'],
            links: [{ label: 'Mobilité bancaire (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F33881' }],
          }),
        ],
      },
      {
        id: 'p7',
        title: 'Offre de prêt et acte',
        window: { start: addDays(T, -S.loanOfferIssued), end: T },
        goal: 'Signer sans mauvaise surprise.',
        intro: [
          'L’offre de prêt est le vrai contrat de crédit. La banque doit la maintenir au moins 30 jours après sa réception, et vous ne pouvez l’accepter qu’à partir du 11e jour (délai de réflexion de 10 jours, sans dérogation possible). Elle est accompagnée ou précédée de la fiche d’information standardisée européenne (FISE), qui présente le coût du crédit sous le même format dans toutes les banques.',
          'Si la vente n’est pas signée dans les 4 mois qui suivent votre acceptation, l’offre peut tomber ; seuls des frais d’étude limités peuvent alors vous être réclamés. Le jour de l’acte, le notaire reçoit les fonds de la banque et votre apport, paie le vendeur et vous remet les clés.',
        ],
        steps: [
          {
            id: 'offre-pret',
            title: 'Contrôler l’offre de prêt ligne par ligne',
            kind: 'must',
            due: addDays(T, -S.loanOfferAccepted),
            why: 'Une fois acceptée, l’offre fixe vos conditions pour 20 ou 25 ans.',
            details: [
              'Toute différence avec la proposition écrite que vous avez retenue se signale avant l’acceptation : après, il faudra un avenant, souvent payant (La Banque Postale, tarifs 2027 : 1 % du capital restant dû, entre 250 et 500 €).',
              'Indemnités de remboursement anticipé : la loi les plafonne à 6 mois d’intérêts et à 3 % du capital restant dû (le plus faible des deux s’applique). Elles ne sont pas dues si vous vendez à la suite d’un changement de lieu de travail, d’une cessation forcée d’activité ou d’un décès, de vous ou de votre conjoint. Le contrat peut refuser un remboursement partiel inférieur à 10 % du montant initial, sauf s’il solde le prêt.',
            ],
            actions: [
              'TAEG inférieur au taux d’usure du trimestre en cours.',
              'Assurance : celle que vous avez choisie (délégation), à la quotité prévue.',
              'Garantie, frais de dossier, indemnités de remboursement anticipé, modulation : conformes à l’accord.',
              ...(offPlan ? ['Achat sur plan : ordre de déblocage (apport, puis PTZ, puis prêt principal) écrit dans l’offre, et durée maximale de préfinancement couvrant la date de livraison avec une marge pour un retard.'] : []),
              'Délai de réflexion : acceptation par écrit au plus tôt le 11e jour après réception.',
              'Prévenir le notaire dès que vous avez une offre conforme à la condition suspensive : la condition de prêt est remplie et la date de l’acte peut être fixée. Si l’offre risque d’arriver après l’échéance de la condition, lui demander avant cette date un avenant de prolongation, signé par le vendeur.',
            ],
            proof: 'Offre acceptée et retournée, copie transmise au notaire.',
            pitfalls: ['Accepter une assurance groupe ajoutée « par défaut » après avoir obtenu la délégation.'],
            links: [{ label: 'Remboursement anticipé (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F1669' }],
          },
          {
            id: 'preparer-signature',
            title: 'Préparer la signature',
            kind: 'must',
            due: addDays(T, -5),
            why: 'Les fonds, l’assurance habitation et la visite de contrôle doivent être prêts avant le rendez-vous.',
            details: [
              'Le notaire ne signe qu’une fois tous les fonds reçus sur son compte. Les sommes de plus de 3 000 € qui lui sont versées doivent l’être par virement : prévoyez-le quelques jours avant, pas un chèque de dernière minute. La banque, elle, verse les fonds du prêt directement au notaire.',
            ],
            actions: [
              offPlan
                ? 'Demander le projet d’acte au notaire et le relire. Achat sur plan : il doit vous avoir été notifié au moins un mois avant la signature (article R261-30 du Code de la construction et de l’habitation) ; comparez-le au contrat de réservation (prix, surface, notice descriptive, date de livraison).'
                : 'Demander le projet d’acte au notaire 5 jours avant et le relire.',
              'Virer l’apport et les frais au notaire par virement, 2 à 3 jours ouvrés avant.',
              'Souscrire l’assurance habitation effective le jour de la signature.',
              'Visite de contrôle la veille ou le matin même (ancien) : état, équipements prévus, compteurs.',
            ],
            proof: 'Attestation d’assurance habitation et confirmation de réception des fonds par le notaire.',
            pitfalls: [],
          },
          ...(c.useBroker
            ? [
                {
                  id: 'courtier-honoraires',
                  title: 'Régler les honoraires du courtier après le versement des fonds',
                  kind: 'check',
                  due: T,
                  why: 'Le courtier ne peut rien encaisser avant le versement effectif des fonds prêtés : sa facture se règle le jour de l’acte ou après.',
                  details: [
                    'Les honoraires figurent dans le TAEG de l’offre et dans le décompte de votre projet. S’ils sont payés par le notaire avec les fonds, vérifiez qu’ils apparaissent dans son décompte ; sinon, réglez la facture vous-même après la signature.',
                  ],
                  actions: [
                    `Vérifier que la facture correspond au mandat (${c.brokerFee > 0 ? fmtEur(c.brokerFee) : 'montant du mandat'}) et qu’elle est datée au plus tôt du versement des fonds.`,
                    'Si un règlement vous est demandé avant, répondre avec le courrier ci-dessous.',
                  ],
                  proof: 'Facture acquittée, datée après le versement des fonds.',
                  pitfalls: ['Payer un acompte « pour lancer le dossier » : c’est interdit.'],
                },
              ]
            : []),
          {
            id: 'signature',
            title: 'Signer l’acte et récupérer les clés',
            kind: 'must',
            due: T,
            why: 'Le jour J.',
            details: [
              'L’acte authentique vous rend propriétaire. Le notaire vous remet une attestation de propriété le jour même ; le titre définitif arrive après sa publication au service de la publicité foncière, plusieurs semaines ou mois plus tard, avec le décompte définitif des frais.',
            ],
            actions: ['Relever les compteurs, récupérer tous les jeux de clés et badges, noter les numéros de compteurs pour les abonnements.'],
            proof: 'Attestation de propriété remise par le notaire.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p8',
        title: 'La première année',
        window: { start: T, end: addDays(T, 365) },
        goal: 'Protéger votre achat et vos aides.',
        intro: [
          'Une fois propriétaire, trois sujets restent ouverts : les réserves et garanties de construction si vous achetez neuf, les obligations attachées aux aides (PTZ, BRS), et le coût de votre crédit, que vous pouvez encore réduire en changeant d’assurance à tout moment.',
        ],
        steps: [
          {
            id: 'livraison-reserves',
            title: 'Livraison : noter toutes les réserves',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'À la livraison',
            why: 'Ce qui n’est pas noté à la livraison est beaucoup plus difficile à faire reprendre ensuite.',
            details: [
              'Vous disposez encore d’un mois après la livraison pour signaler par lettre recommandée avec avis de réception les défauts apparents non relevés le jour de la visite. Le promoteur doit ensuite les reprendre ; à défaut, vous devez agir en justice contre le vendeur dans l’année qui suit l’expiration de ce mois, soit 13 mois après la prise de possession (ou 1 an après la réception des travaux, si elle est plus tardive).',
              'Si vos réserves portent sur la conformité du logement, vous pouvez consigner le solde de 5 % du prix au lieu de le verser au promoteur, jusqu’à leur levée.',
            ],
            actions: [
              'Venir avec un expert ou un commissaire de justice, une lampe et un niveau.',
              'Noter chaque défaut sur le procès-verbal de livraison ; en cas de réserves sur la conformité, consigner le solde de 5 % (au lieu de le verser au promoteur) jusqu’à leur levée.',
              'Garanties : parfait achèvement 1 an, bon fonctionnement des équipements 2 ans, décennale 10 ans.',
            ],
            proof: 'PV de livraison signé avec la liste des réserves.',
            pitfalls: [],
          },
          {
            id: 'taxe-fonciere-h1',
            title: 'Déclarer l’achèvement pour l’exonération de taxe foncière',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'Dans les 90 jours suivant l’achèvement',
            why: 'Les logements neufs peuvent être exonérés 2 ans (taux fixé par la commune), à condition de déclarer à temps.',
            details: [
              'L’exonération de deux ans des constructions neuves dépend de la décision de la commune, qui peut la limiter : renseignez-vous en mairie pour connaître le taux appliqué et budgéter la taxe foncière des années suivantes.',
            ],
            actions: ['Déclarer le logement (modèle H2 pour un appartement) sur votre espace Finances publiques, rubrique « Biens immobiliers », au plus tard 90 jours après l’achèvement. En achat sur plan, c’est à vous, propriétaire, de le faire.'],
            proof: 'Accusé de dépôt de la déclaration.',
            pitfalls: ['Laisser passer les 90 jours : le logement n’est alors exonéré que pour la période restant à courir après le 31 décembre de l’année qui suit la déclaration, ce qui fait perdre une année d’exonération, voire les deux.'],
            links: [
              { label: 'Déclaration d’un appartement neuf ou acheté sur plan (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/R1253' },
              { label: 'Taxe foncière (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F59' },
              { label: 'Déclaration hors délai : durée et portée de l’exonération (BOFiP)', url: 'https://bofip.impots.gouv.fr/bofip/5137-PGP.html/identifiant=BOI-IF-TFB-10-60-20-20211220' },
              { label: 'impots.gouv.fr', url: 'https://www.impots.gouv.fr/' },
            ],
          },
          {
            id: 'obligations-aides',
            title: 'Respecter les obligations du PTZ et du BRS',
            kind: 'check',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'Pendant toute la durée',
            why: 'Un manquement peut rendre le PTZ immédiatement exigible.',
            details: [
              'Une résidence principale est un logement occupé au moins 8 mois par an. Si vous revendez pour racheter, vous pouvez demander le transfert du PTZ sur le nouveau logement.',
            ],
            actions: [
              'PTZ : le logement reste votre résidence principale pendant 6 ans à compter du déblocage ; location possible seulement dans les cas prévus par les textes, banque informée.',
              'BRS : résidence principale pendant toute la durée du bail ; revente encadrée par l’organisme de foncier solidaire.',
            ],
            proof: '',
            pitfalls: [],
            links: [{ label: 'PTZ — service-public.fr', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F10871' }],
          },
          {
            id: 'revue-annuelle',
            title: 'Revoir l’assurance et le taux chaque année',
            kind: 'bold',
            due: addDays(T, 365),
            why: 'La loi Lemoine permet de changer d’assurance emprunteur à tout moment, et les taux bougent.',
            details: [
              'La banque doit accepter une nouvelle assurance dont les garanties sont équivalentes, répondre sous 10 jours ouvrés et ne peut pas modifier le taux du prêt en échange.',
              'Un rachat de crédit ou une renégociation ne vaut que si l’économie dépasse les frais : indemnités de remboursement anticipé, nouvelle garantie, frais de dossier. À La Banque Postale, la renégociation est facturée 1,5 % du capital restant dû, entre 600 et 2 500 € (tarifs 2027).',
            ],
            actions: [
              'Faire chiffrer chaque année une assurance concurrente à garanties équivalentes.',
              'Si les taux baissent nettement, faire chiffrer un rachat de crédit tous frais compris (remboursement anticipé, garantie, dossier).',
            ],
            proof: 'Comparatif annuel noté ici.',
            pitfalls: [],
          },
        ],
      },
    ];
  }

  /* ------------------------------------------------------------------ rendu HTML */

  /**
   * Texte affiché : échappé, avec une espace insécable dans les milliers (« 2 500 ») et entre un nombre et son
   * unité (« 3 % », « 22 jours »), pour qu'une ligne ne se coupe jamais au milieu d'un montant.
   */
  function nbsp(raw) {
    return String(raw ?? '')
      .replace(/\u202f/g, '\u00a0')
      .replace(/(\d) (?=\d{3}(?!\d))/g, '$1\u00a0')
      .replace(/(\d) (?=(?:€|%|m²|mois|ans|jours|j)(?![\p{L}\d]))/gu, '$1\u00a0');
  }

  function txt(raw) {
    return esc(nbsp(raw));
  }

  const KIND_LABEL = { must: 'Indispensable', bold: 'Audacieux', check: 'À vérifier', option: 'Si vous changez' };

  function dueChip(step, today) {
    if (step.done) return `<span class="rm-chip rm-chip-done">Fait${step.doneAt ? ` le ${txt(fmtDate(step.doneAt, { short: true }))}` : ''}</span>`;
    if (!step.due) return step.dueLabel ? `<span class="rm-chip">${txt(step.dueLabel)}</span>` : '';
    if (step.optional) return `<span class="rm-chip rm-chip-optional" title="Facultative : ne compte ni dans l’avancement ni dans les retards">Facultative · vers le ${txt(fmtDate(step.due, { short: true }))}</span>`;
    const d = daysBetween(today, step.due);
    const cls = d < 0 ? 'rm-chip-late' : d <= 7 ? 'rm-chip-soon' : '';
    const rel = d < 0 ? `en retard de ${-d} j` : d === 0 ? 'aujourd’hui' : `dans ${d} j`;
    return `<span class="rm-chip ${cls}">${txt(fmtDate(step.due, { short: true }))} · ${txt(rel)}</span>`;
  }

  /**
   * Texte saisi (courrier, note) tel que le serveur l'accepte : retire les caractères de contrôle (hors saut de
   * ligne et tabulation), les marques de sens d'écriture (U+200E, U+200F, U+202A à U+202E, U+2066 à U+2069) et
   * les demi-paires UTF-16 isolées, que le serveur refuse ; un seul de ces caractères, collé depuis une date
   * Windows par exemple, faisait échouer tout l'enregistrement de la feuille de route. Limite comptée en
   * caractères, comme le serveur, sans couper un emoji en deux.
   */
  function cleanUserText(raw, max) {
    const s = String(raw ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
    const chars = Array.from(s);
    return chars.length > max ? chars.slice(0, max).join('') : s;
  }

  /** Nombre de passages encore entre crochets (« [date] », « [montant] € »…) dans un courrier. */
  function placeholderCount(text) {
    return (String(text ?? '').match(/\[[^\]\n]{1,120}\]/g) || []).length;
  }

  /** Courriers types d'une étape : zone de texte modifiable, préremplie avec l'exemple, copiable et réinitialisable. */
  function renderLetters(step) {
    const letters = step.letters || [];
    if (!letters.length) return '';
    const blocks = letters.map((l) => {
      const domId = `rm-letter-${step.id}-${l.id}`;
      const lines = String(l.body).split('\n').length;
      const rows = Math.max(8, Math.min(22, lines + 1));
      const left = placeholderCount(l.body);
      // Le navigateur ignore le saut de ligne qui suit <textarea> : celui ajouté préserve un saut de ligne initial du texte
      return `
        <section class="rm-letter ${l.edited ? 'is-edited' : ''}" aria-labelledby="${txt(domId)}-title">
          <div class="rm-letter-head">
            <h4 class="rm-letter-title" id="${txt(domId)}-title">${txt(l.title)}</h4>
            <span class="rm-letter-status">${l.edited ? 'Modifié par vous' : 'Exemple à adapter'}</span>
          </div>
          <p class="rm-letter-meta"><span><strong>À :</strong> ${txt(l.to)}</span><span><strong>Envoi :</strong> ${txt(l.channel)}</span></p>
          <label class="rm-visually-hidden" for="${txt(domId)}">Texte de la demande : ${txt(l.title)}</label>
          <textarea id="${txt(domId)}" class="rm-letter-text" data-rm-letter="${txt(step.id)}" data-rm-letter-id="${txt(l.id)}" rows="${rows}" maxlength="8000" spellcheck="true">
${esc(l.body)}</textarea>
          <div class="rm-letter-actions">
            <button type="button" class="btn btn-secondary btn-sm" data-rm-letter-copy="${txt(step.id)}" data-rm-letter-id="${txt(l.id)}">Copier le texte</button>
            <button type="button" class="btn btn-secondary btn-sm" data-rm-letter-reset="${txt(step.id)}" data-rm-letter-id="${txt(l.id)}" ${l.edited ? '' : 'disabled'}>Revenir à l’exemple</button>
            <span class="rm-letter-left">${left ? `${left} passage${left > 1 ? 's' : ''} entre [crochets] à compléter` : 'Aucun passage entre crochets à compléter'}</span>
          </div>
        </section>`;
    });
    return `
      <div class="rm-letters">
        <p class="rm-letters-intro"><strong>Demande${letters.length > 1 ? 's' : ''} écrite${letters.length > 1 ? 's' : ''} à faire.</strong> Le texte est un exemple préparé avec vos chiffres : complétez les passages entre [crochets], relisez, puis copiez-le dans votre e-mail ou votre courrier. Vos modifications sont enregistrées avec la feuille de route ; « Revenir à l’exemple » les efface.</p>
        ${blocks.join('')}
      </div>`;
  }

  const NOTE_LABEL = { ok: 'Conforme', info: 'À savoir', warn: 'Attention', lock: 'Onglet Crédit' };

  function renderFactNotes(notes) {
    if (!notes || !notes.length) return '';
    return `<ul class="rm-fact-notes">${notes
      .map((n) => `<li class="rm-fact-note rm-fact-note-${txt(n.tone)}"><strong>${txt(NOTE_LABEL[n.tone] || '')} :</strong> ${txt(n.text)}${
        n.action && n.action.kind === 'target'
          ? ` <button type="button" class="btn-link-xs" data-rm-use-target="${txt(n.action.value)}">${txt(n.action.label)}</button>`
          : ''
      }</li>`)
      .join('')}</ul>`;
  }

  /** Champ de saisie d'une information, selon sa nature (date, mois, montant, taux, liste…). */
  function factInput(step, f, domId, describedBy) {
    const common = `id="${txt(domId)}" data-rm-fact="${txt(f.id)}" data-rm-fact-step="${txt(step.id)}" aria-describedby="${txt(describedBy)}"`;
    switch (f.kind) {
      case 'Date':
        return `<input type="date" ${common} value="${txt(f.input)}" min="2024-01-01" max="2040-12-31" />`;
      case 'Month':
        return `<input type="month" ${common} value="${txt(f.input)}" min="2024-01" max="2040-12" placeholder="aaaa-mm" />`;
      case 'Choice':
        return `<select ${common}><option value="">Pas encore reçu</option>${f.choices
          .map((ch) => `<option value="${txt(ch.value)}" ${ch.value === f.value ? 'selected' : ''}>${txt(ch.label)}</option>`)
          .join('')}</select>`;
      case 'Amount':
      case 'Rate':
      case 'Years': {
        const unit = f.kind === 'Amount' ? '€' : f.kind === 'Rate' ? '%' : 'ans';
        return `<span class="rm-fact-unit-wrap"><input type="text" inputmode="decimal" autocomplete="off" spellcheck="false" ${common} value="${txt(f.input)}" maxlength="24" /><span class="rm-fact-unit" aria-hidden="true">${unit}</span></span>`;
      }
      case 'Orias':
        return `<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" ${common} value="${txt(f.input)}" maxlength="14" placeholder="12 345 678" />`;
      default:
        return `<input type="text" autocomplete="off" ${common} value="${txt(f.input)}" maxlength="${FACT_BY_ID[f.id].maxChars || 200}" />`;
    }
  }

  /**
   * « Informations reçues » d'une étape, juste après ses courriers : ce que la réponse vous apprend. Chaque valeur
   * est reprise en lecture seule dans l'onglet Crédit ; celles qui remplacent une hypothèse y verrouillent le champ.
   */
  /** Effet d'une information encore vide, quand il dépend d'une autre réponse. */
  const FACT_HINTS = {
    'loan-offer-rate': 'Si l’offre vient de votre banque de référence, remplacera dans l’onglet Crédit : Taux nominal LBP.',
    'bank-aligned-rate': 'Remplacera dans l’onglet Crédit : Taux nominal LBP (jusqu’à l’offre de prêt de votre banque de référence).',
    'delegation-rate': 'Remplacera dans l’onglet Crédit : Délégation Loi Lemoine ; et Assurance groupe CNP, une fois la délégation acceptée par écrit.',
    'al-granted-amount': 'Remplacera dans vos budgets neuf et BRS l’estimation du prêt Action Logement.',
  };

  function renderFacts(step) {
    const facts = step.facts || [];
    if (!facts.length) return '';
    const got = facts.filter((f) => f.value != null).length;
    const titleId = `rm-facts-${step.id}-title`;
    const rows = facts.map((f) => {
      const domId = `rm-fact-${step.id}-${f.id}`;
      const def = FACT_BY_ID[f.id];
      const replaces = (def.locks || []).map((field) => LOCKED_FIELD_LABELS[field]);
      const locked = f.notes.some((n) => n.tone === 'lock');
      let hint;
      if (f.value == null) {
        hint = FACT_HINTS[f.id]
          || (replaces.length ? `Remplacera dans l’onglet Crédit : ${replaces.join(' ; ')}.` : 'Sera reprise dans l’onglet Crédit, en lecture seule.');
      } else {
        hint = locked ? '' : 'Reprise dans l’onglet Crédit, en lecture seule.';
      }
      const describedBy = hint ? `${domId}-hint ${domId}-error` : `${domId}-error`;
      return `
        <div class="rm-fact ${f.value != null ? 'has-value' : ''}">
          <label class="rm-fact-label" for="${txt(domId)}">${txt(f.label)}</label>
          ${factInput(step, f, domId, describedBy)}
          ${hint ? `<small class="rm-fact-hint" id="${txt(domId)}-hint">${txt(hint)}</small>` : ''}
          <p class="rm-fact-error" id="${txt(domId)}-error" data-rm-fact-error="${txt(f.id)}" role="alert" hidden></p>
          ${renderFactNotes(f.notes)}
        </div>`;
    });
    return `
      <section class="rm-facts" aria-labelledby="${txt(titleId)}">
        <div class="rm-facts-head">
          <h4 class="rm-facts-title" id="${txt(titleId)}">Informations reçues</h4>
          <span class="rm-facts-count">${got}/${facts.length} notée${got > 1 ? 's' : ''}</span>
        </div>
        <p class="rm-facts-intro">Notez ici ce que la réponse vous apprend (e-mail, courrier, rendez-vous), telle qu’elle est écrite. Chaque valeur est enregistrée dès que vous quittez le champ, puis reprise en lecture seule dans l’onglet Crédit &amp; Dossier LBP ; videz un champ pour l’effacer.</p>
        <div class="rm-fact-grid">${rows.join('')}</div>
      </section>`;
  }

  /** Étape où saisir une information, pour l'onglet Crédit : titre, chapitre, échéance. */
  function factStepLine(st) {
    if (!st) return '';
    const when = st.done ? 'étape faite' : st.due ? `avant le ${fmtDate(st.due, { short: true })}` : st.dueLabel || '';
    return `« ${st.title} »${when ? ` (${when})` : ''}`;
  }

  /**
   * Panneau de l'onglet Crédit & Dossier LBP : toutes les informations recueillies dans la feuille de route, en
   * lecture seule, groupées par interlocuteur, avec celles encore attendues et l'étape où les saisir.
   */
  function renderCollectedPanelHtml(model, opts = {}) {
    const col = model && model.collected;
    if (!col) return '';
    const openGroups = opts.openGroups || null;
    const groups = col.groups
      .map((g) => {
        const got = g.items.filter((it) => it.value != null);
        const open = openGroups && openGroups.has(g.id) ? openGroups.get(g.id) : got.length > 0;
        const rows = g.items
          .map((it) => {
            const st = it.steps[0] || null;
            const go = st ? `<button type="button" class="btn-link-xs" data-rm-goto="${txt(st.id)}" data-rm-goto-fact="${txt(it.id)}">${it.value != null ? 'Modifier dans la feuille de route' : 'Saisir dans la feuille de route'} →</button>` : '';
            const replaces = it.replaces.length
              ? `<small class="cf-replaces">Remplace dans cet onglet : ${txt(it.replaces.join(' ; '))}.</small>`
              : '';
            const warn = it.notes.filter((n) => n.tone === 'warn');
            const warnHtml = warn.length ? `<ul class="cf-warn">${warn.map((n) => `<li>${txt(n.text)}</li>`).join('')}</ul>` : '';
            if (it.value != null) {
              const where = st ? `<small class="cf-where">Saisie à l’étape ${txt(factStepLine(st))}.</small>` : `<small class="cf-where">Étape masquée avec vos réglages actuels (piste, mode courtier ou Action Logement) : la valeur reste ${it.replaces.length ? 'appliquée' : 'notée'}. Réaffichez l’étape pour la modifier ou l’effacer.</small>`;
              return `<div class="cf-row is-received">
                <dt>${txt(it.label)}</dt>
                <dd><strong class="cf-value">${txt(it.display)}</strong>${replaces}${warnHtml}${where}${go}</dd>
              </div>`;
            }
            return `<div class="cf-row is-pending">
              <dt>${txt(it.label)}</dt>
              <dd><span class="cf-pending">En attente · étape ${txt(factStepLine(st))}</span>${it.mayReplace.length ? `<small class="cf-replaces-later">Remplacera dans cet onglet : ${txt(it.mayReplace.join(' ; '))}.</small>` : ''}${go}</dd>
            </div>`;
          })
          .join('');
        return `<details class="cf-group" data-cf-group="${txt(g.id)}" ${open ? 'open' : ''}>
          <summary><span class="cf-group-title">${txt(g.title)}</span><span class="cf-group-count">${got.length}/${g.items.length} reçue${got.length > 1 ? 's' : ''}</span></summary>
          <dl class="cf-list">${rows}</dl>
        </details>`;
      })
      .join('');
    const lockCount = col.locks.profile.length + col.locks.vefa.length;
    return `
      <div class="panel-head">
        <div>
          <h2 id="collected-title">Informations recueillies dans la feuille de route</h2>
          <p class="panel-sub">${col.received}/${col.expected} reçue${col.received > 1 ? 's' : ''} · Lecture seule : elles se saisissent dans la feuille de route, à l’étape où la réponse arrive (sous le courrier type).${lockCount ? ' Les champs ci-dessous qu’elles remplacent sont verrouillés et marqués « Reçu ».' : ' Tant qu’aucune n’est notée, vos hypothèses ci-dessous servent aux calculs.'}</p>
        </div>
      </div>
      ${groups ? `<div class="cf-groups">${groups}</div>` : '<p class="rm-muted">Aucune information attendue avec vos réglages actuels.</p>'}`;
  }

  function renderStep(step, today, openIds) {
    const open = openIds && openIds.has(step.id);
    const list = (items, cls = '') => (items && items.length ? `<ul class="rm-list ${cls}">${items.map((x) => `<li>${txt(x)}</li>`).join('')}</ul>` : '');
    const tabButton = step.tab && STEP_TABS[step.tab]
      ? `<button type="button" class="btn-link-xs" data-rm-view="${txt(step.tab)}">${txt(STEP_TABS[step.tab])} →</button>`
      : '';
    const links = [
      tabButton,
      ...(step.links || []).map((l) => `<button type="button" class="btn-link-xs" data-rm-link="${txt(l.url)}">${txt(l.label)} ↗</button>`),
    ]
      .filter(Boolean)
      .join(' ');
    const details = step.details && step.details.length
      ? `<div class="rm-details"><strong>Pour comprendre</strong>${step.details.map((p) => `<p>${txt(p)}</p>`).join('')}</div>`
      : '';
    return `
      <article class="rm-step ${step.done ? 'is-done' : ''} ${step.overdue ? 'is-late' : ''} ${step.optional ? 'is-optional' : ''}" data-rm-step="${txt(step.id)}">
        <div class="rm-step-head">
          <label class="rm-check" title="Marquer comme fait">
            <input type="checkbox" data-rm-toggle="${txt(step.id)}" ${step.done ? 'checked' : ''} aria-label="Étape faite : ${txt(step.title)}" />
          </label>
          <button type="button" class="rm-step-title" data-rm-expand="${txt(step.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span>${txt(step.title)}</span>
            <span class="rm-kind rm-kind-${txt(step.kind)}">${txt(KIND_LABEL[step.kind] || '')}</span>
          </button>
          ${dueChip(step, today)}
        </div>
        <div class="rm-step-body" ${open ? '' : 'hidden'}>
          <p class="rm-why">${txt(step.why)}</p>
          ${details}
          ${step.actions && step.actions.length ? `<ol class="rm-list rm-actions">${step.actions.map((a) => `<li>${txt(a)}</li>`).join('')}</ol>` : ''}
          ${step.proof ? `<p class="rm-proof"><strong>Preuve que c’est fait :</strong> ${txt(step.proof)}</p>` : ''}
          ${step.pitfalls && step.pitfalls.length ? `<div class="rm-pitfalls"><strong>Piège à éviter</strong>${list(step.pitfalls)}</div>` : ''}
          ${links ? `<div class="rm-links">${links}</div>` : ''}
          ${renderLetters(step)}
          ${renderFacts(step)}
          <label class="rm-note-label">Vos notes
            <textarea class="rm-note" data-rm-note="${txt(step.id)}" rows="2" maxlength="4000" placeholder="Taux obtenu, contact, date de rendez-vous…">
${esc(step.note)}</textarea>
          </label>
        </div>
      </article>`;
  }

  function renderRoadmapHtml(model, opts = {}) {
    const openIds = opts.openIds || new Set();
    const m = model.money;
    const R = model.routes[model.route];
    const P = model.parallel ? model.routes[model.parallel] : null;
    const next = model.stats.next;

    const routeRows = Object.values(model.routes)
      .map((r) => {
        const isPrimary = r.key === model.route;
        const isParallel = r.key === model.parallel;
        const role = isPrimary ? '<span class="rm-role rm-role-primary">Principale</span>' : isParallel ? '<span class="rm-role">Parallèle</span>' : '';
        return `<tr class="${isPrimary ? 'is-primary' : ''}">
          <th scope="row">${txt(r.long)} ${role}</th>
          <td>${r.eligible ? txt(fmtEur(r.maxPrice)) + (r.maxPriceTva55 && r.maxPriceTva55 > r.maxPrice ? `<br><small>${txt(fmtEur(r.maxPriceTva55))} à TVA 5,5 %</small>` : '') : `<span class="rm-muted">Non finançable</span>${r.reason ? `<br><small>${txt(r.reason)}</small>` : ''}`}</td>
          <td>${r.eligible ? txt(fmtEur(r.ptz)) : '—'}</td>
          <td>${r.eligible ? txt(fmtEur(r.actionLogement)) : '—'}</td>
          <td>${r.eligible ? txt(fmtEur(r.monthly)) + (r.brsFee ? `<br><small>+ ${txt(fmtEur(r.brsFee))} de redevance</small>` : '') : '—'}</td>
          <td>${r.medianM2Top10 != null ? txt(fmtM2(r.medianM2Top10)) : '—'}</td>
          <td>${txt(String(r.accessibleCount))}</td>
        </tr>`;
      })
      .join('');

    const keyDates = model.keyDates
      .map(
        (d) => `<li class="rm-date rm-date-${txt(d.kind)}">
          <span class="rm-date-when">${txt(fmtDate(d.date, { short: true }))}</span>
          <span class="rm-date-what"><strong>${txt(d.label)}</strong><small>${txt(d.detail)}</small></span>
        </li>`
      )
      .join('');

    const phases = model.phases
      .map((ph) => {
        const counted = ph.steps.filter((s) => !s.optional || s.done);
        const done = counted.filter((s) => s.done).length;
        const optionalLeft = ph.steps.length - counted.length;
        const intro = ph.intro && ph.intro.length ? `<div class="rm-phase-intro">${ph.intro.map((p) => `<p>${txt(p)}</p>`).join('')}</div>` : '';
        return `<section class="rm-phase" data-rm-phase="${txt(ph.id)}">
          <header class="rm-phase-head">
            <div>
              <h3>${txt(ph.title)}</h3>
              <p>${txt(ph.goal)}</p>
            </div>
            <div class="rm-phase-meta">
              <span class="rm-phase-window">${txt(fmtDate(ph.window.start, { short: true }))} → ${txt(fmtDate(ph.window.end, { short: true }))}</span>
              <span class="rm-phase-count">${done}/${counted.length}${optionalLeft ? ` <small>+ ${optionalLeft} facultative${optionalLeft > 1 ? 's' : ''}</small>` : ''}</span>
            </div>
          </header>
          ${intro}
          ${ph.steps.map((s) => renderStep(s, model.today, openIds)).join('')}
        </section>`;
      })
      .join('');

    const bold = model.boldMoves
      .map(
        (b) => `<article class="rm-bold">
          <h4>${txt(b.title)}</h4>
          <p>${txt(b.pitch)}</p>
          <p class="rm-bold-risk"><strong>Risque :</strong> ${txt(b.risk)}</p>
        </article>`
      )
      .join('');

    return `
      <div class="rm-top">
        <div class="rm-progress panel">
          <div class="rm-progress-figure">
            <strong>${model.stats.pct} %</strong>
            <span>${model.stats.done}/${model.stats.total} étapes</span>
          </div>
          <div class="rm-progress-track" role="progressbar" aria-label="Avancement de la feuille de route" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${model.stats.pct}"><div style="width:${model.stats.pct}%"></div></div>
          ${model.stats.overdue ? `<p class="rm-late-note">${model.stats.overdue} étape${model.stats.overdue > 1 ? 's' : ''} en retard.</p>` : ''}
          <div class="rm-settings">
            <label>Signature visée
              <input type="date" id="rm-target-date" value="${txt(model.target)}" min="${txt(model.today)}" max="2035-12-31" />
            </label>
            <label>Piste
              <select id="rm-route">
                <option value="auto" ${model.routeChoice === 'auto' ? 'selected' : ''}>Automatique (recommandée)</option>
                <option value="ancien" ${model.routeChoice === 'ancien' ? 'selected' : ''}>Ancien</option>
                <option value="neuf" ${model.routeChoice === 'neuf' ? 'selected' : ''}>Neuf + PTZ</option>
                <option value="brs" ${model.routeChoice === 'brs' ? 'selected' : ''}>BRS + PTZ</option>
              </select>
            </label>
          </div>
          ${model.targetIsDefault ? '<p class="rm-muted rm-small">Date calculée à 7 mois : ajustez-la à votre projet.</p>' : ''}
        </div>
        <div class="rm-next panel">
          <div class="section-label">Prochaine action</div>
          ${
            next
              ? `<h3>${txt(next.title)}</h3>
                 <p class="rm-muted">${txt(next.phaseTitle)} · ${next.due ? `à faire avant le ${txt(fmtDate(next.due))}` : txt(next.dueLabel || '')}</p>
                 <p>${txt(next.why)}</p>
                 <button type="button" class="btn btn-primary btn-sm" data-rm-jump="${txt(next.id)}">Ouvrir l’étape</button>`
              : '<h3>Tout est fait.</h3><p>Félicitations, et bienvenue chez vous.</p>'
          }
        </div>
      </div>

      ${model.warnings.length ? `<div class="rm-warnings" role="alert">${model.warnings.map((w) => `<p>${txt(w)}</p>`).join('')}</div>` : ''}

      <section class="panel rm-strategy">
        <div class="panel-head">
          <div>
            <h2>Votre stratégie : ${txt(R.long)}${P ? ` + en parallèle ${txt(P.label)}` : ''}</h2>
            <p class="panel-sub">${txt(model.routeReason)}</p>
          </div>
        </div>
        <div class="rm-money">
          <div class="stat-box"><span>Apport mobilisable</span><strong>${txt(fmtEur(m.apport))}</strong></div>
          <div class="stat-box"><span>Matelas conservé</span><strong>${txt(fmtEur(m.cushion))}</strong></div>
          <div class="stat-box"><span>Logement aujourd’hui</span><strong>${txt(fmtEur(m.housingNow))}/mois</strong></div>
          <div class="stat-box"><span>Logement après achat</span><strong>${txt(fmtEur(m.housingAfter))}/mois</strong></div>
        </div>
        ${
          model.useBroker
            ? `<p class="rm-broker-line"><strong>Mode courtier :</strong> ${txt(
                m.brokerFee > 0
                  ? `${fmtEur(m.brokerFee)} d’honoraires inclus dans les budgets ci-dessous${m.brokerBreakEven != null ? `, rentables si le courtier obtient au moins ${fmtPts(m.brokerBreakEven)} de taux de moins que votre banque` : ''}. Payables seulement au versement des fonds.`
                  : 'aucun honoraire tant que le plan ne comporte pas de prêt.'
              )}</p>`
            : ''
        }
        <div class="rm-table-wrap">
          <table class="rm-table">
            <thead><tr><th scope="col">Piste</th><th scope="col">Budget max</th><th scope="col">PTZ</th><th scope="col">Action Logement</th><th scope="col">Mensualité</th><th scope="col">Surface médiane*</th><th scope="col">Gares accessibles</th></tr></thead>
            <tbody>${routeRows}</tbody>
          </table>
          <p class="rm-muted rm-small">* Surface achetable médiane sur vos 10 gares les mieux notées, d’après les ventes DVF 2024-2025.</p>
        </div>
      </section>

      <div class="rm-grid">
        <section class="rm-phases">${phases}</section>
        <aside class="rm-side">
          <section class="panel">
            <div class="section-label">Dates clés</div>
            <ol class="rm-dates">${keyDates}</ol>
          </section>
          <section class="panel">
            <div class="section-label">Règles d’or</div>
            <ul class="rm-list rm-guardrails">${model.guardrails.map((g) => `<li>${txt(g)}</li>`).join('')}</ul>
          </section>
        </aside>
      </div>

      <section class="rm-bold-wrap">
        <h2>Coups audacieux</h2>
        <p class="panel-sub">Des leviers que peu d’acheteurs utilisent. Chacun a un risque, écrit noir sur blanc.</p>
        <div class="rm-bold-grid">${bold}</div>
      </section>`;
  }

  const api = {
    buildRoadmap,
    renderRoadmapHtml,
    summariseBank,
    nbsp,
    placeholderCount,
    cleanUserText,
    renderCollectedPanelHtml,
    facts: { FACTS, FACT_GROUPS, LOCKED_FIELD_LABELS, parseFact, formatFact, factNotes, collectedLocks, knownFacts },
    constants: { PTZ_OFFER_DEADLINE, ECO_PTZ_OFFER_DEADLINE, M15_SUD_OPENING, DEFAULT_LEAD_DAYS, MIN_LEAD_DAYS, SCHEDULE, PRE_SEARCH_DUE, BROKER_DUE, IDF_FIRST_BUYER_OFFERS_END, TARIFFS_2027, STEP_TABS },
    utils: { addDays, addMonths, daysBetween, parseIso, isoDate, totalInterest, nextQuarterStart, median, fmtEur, minIso, frenchHolidays, subtractWorkingDays, extendToWorkingDay },
  };
  root.MaxenceRoadmap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
