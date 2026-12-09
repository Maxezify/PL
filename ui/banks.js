/*
 * Comparateur d'offres bancaires — onglet « Comparer les banques ».
 *
 * Le calcul (échéanciers au centime, TAEG, usure, 35 %, indemnités, taux d'équilibre, souplesse) est fait par le
 * moteur Rust (crates/finance/src/bank_compare.rs) via /api/bank-comparison. Ce module ne fait que :
 *  - afficher le verdict, les offres, le tableau comparatif et l'annuaire des banques (`renderBanksHtml`) ;
 *  - lire et normaliser les saisies (`parseDecimalInput`, `readOfferForm`) ;
 *  - proposer des modèles d'offres préremplis à partir des grilles publiées (`offerTemplates`).
 *
 * Toutes les données de l'annuaire viennent de pages ou de grilles tarifaires officielles consultées le
 * 02/12/2026 (liens affichés). Ce qui n'est pas publié est écrit « à demander », jamais estimé en silence.
 * Testé par scripts/tests/banks.test.mjs.
 */
(function (root) {
  'use strict';

  const CHECKED_ON = '09/12/2026';

  const DECISION = {
    incomplete: { cls: 'bk-verdict-neutral', label: 'À compléter' },
    stay: { cls: 'bk-verdict-stay', label: 'Rester' },
    negotiate: { cls: 'bk-verdict-negotiate', label: 'Négocier' },
    switch: { cls: 'bk-verdict-switch', label: 'Changer' },
  };

  const ENVELOPES = [
    ['ancien_primo', 'Ancien'],
    ['neuf_vefa', 'Neuf VEFA + PTZ'],
    ['neuf_tva55', 'Neuf TVA 5,5 %'],
    ['neuf_brs', 'BRS + PTZ'],
  ];

  /** Organismes de garantie (valeurs identiques à l'énumération `GuaranteeKind` du moteur). */
  const GUARANTEE_KINDS = [
    ['unknown', 'À préciser'],
    ['credit_logement', 'Crédit Logement (Classic)'],
    ['credit_logement_initio', 'Crédit Logement Initio'],
    ['cegc', 'CEGC (Caisse d’Épargne, Banque Populaire)'],
    ['camca', 'CAMCA (Crédit Agricole)'],
    ['hypotheque', 'Hypothèque'],
    ['none', 'Aucune garantie'],
    ['other', 'Autre caution'],
  ];

  /** Clauses de souplesse suivies (valeurs identiques à `ClauseStatus`). */
  const CLAUSES = [
    ['modulation', 'Modulation des échéances'],
    ['payment_deferral', 'Report d’échéances'],
    ['transferable', 'Transfert du prêt'],
  ];
  const CLAUSE_VALUES = [
    ['unknown', 'À vérifier'],
    ['yes', 'Oui'],
    ['no', 'Non'],
  ];

  /* ------------------------------------------------------------------ sources officielles */

  const SRC = {
    lbpProduct: {
      label: 'La Banque Postale — Prêt habitat à taux fixe',
      url: 'https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-habitat-taux-fixe.html',
    },
    lbp2026: {
      label: 'La Banque Postale — tarifs particuliers 2026 (PDF)',
      url: 'https://www.labanquepostale.fr/content/dam/lbp/documents/tarifs/2026/tarifs-particuliers-2026.pdf',
    },
    lbp2027: {
      label: 'La Banque Postale — tarifs particuliers 2027 (PDF)',
      url: 'https://www.labanquepostale.fr/content/dam/lbp/documents/tarifs/2027/tarifs-particuliers-2027.pdf',
    },
    ceIdf: {
      label: 'Caisse d’Épargne Île-de-France — offres jeunes (page du 24/02/2026)',
      url: 'https://www.caisse-epargne.fr/ile-de-france/aidons-les-jeunes-a-devenir-proprietaire/',
    },
    bp: {
      label: 'Banque Populaire — PTZ+X',
      url: 'https://www.banquepopulaire.fr/conseils/nouveau-dispositif-ptz-primo-accedants/',
    },
    casden: {
      label: 'CASDEN — prêt à taux zéro et PTZ+X (conditions au 01/01/2026)',
      url: 'https://www.casden.fr/produits/pret-immobilier-a-taux-zero/',
    },
    caIdf: {
      label: 'Crédit Agricole d’Île-de-France — prêt immobilier',
      url: 'https://www.ca-paris.fr/particuliers/pret-immobilier.html',
    },
    lcl: { label: 'LCL — guides tarifaires 2026 et 2027', url: 'https://www.lcl.fr/tarifs' },
    cic: {
      label: 'CIC — tarifs particuliers au 01/01/2026 (PDF)',
      url: 'https://www.cic.fr/telechargements/tarifs/Tarifs_CIC_Particuliers.pdf',
    },
    sg: {
      label: 'Société Générale — évolution des tarifs au 01/04/2026 (PDF)',
      url: 'https://particuliers.sg.fr/static/Particuliers/Medias/Home/Tous-nos-tarifs/evolution-tarifs-particuliers-04-2026.pdf',
    },
    clPartners: {
      label: 'Crédit Logement — liste des banques partenaires',
      url: 'https://www.creditlogement.fr/particuliers/banques-partenaires/',
    },
    clRefund: {
      label: 'Crédit Logement — restitution en fin de prêt',
      url: 'https://www.creditlogement.fr/particuliers/restitution/',
    },
    clInitio: {
      label: 'Crédit Logement — formule Initio',
      url: 'https://www.creditlogement.fr/particuliers/tarification-initio/',
    },
    spCredit: {
      label: 'Service-public.fr — Crédit immobilier (F16123)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F16123',
    },
    spIra: {
      label: 'Service-public.fr — Remboursement anticipé (F1669)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F1669',
    },
    spMobility: {
      label: 'Service-public.fr — Mobilité bancaire (F33881)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F33881',
    },
    anilContract: {
      label: 'ANIL — Le contrat de crédit immobilier',
      url: 'https://www.anil.org/votre-besoin/acheter/financement/contrat-de-credit-immobilier/',
    },
    anilBroker: {
      label: 'ANIL — Cass. 3e civ., 12/02/2014 (demande de prêt via un courtier)',
      url: 'https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/jurisprudence/jurisprudence-2014/condition-suspensive-dobtention-dun-pret/depot-dune-demande-de-pret-dans-un-delai-de-dix-jours/demande-de-pret-aupres-dun-courtier/',
    },
    bdf: {
      label: 'Banque de France — Crédit immobilier',
      url: 'https://www.banque-france.fr/fr/a-votre-service/particuliers/connaitre-pratiques-bancaires-assurance/credit/credit-immobilier',
    },
    cmf: {
      label: 'Code monétaire et financier, art. L519-6 (rien avant le versement des fonds)',
      url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000022436309',
    },
    cmfFrais: {
      label: 'Code monétaire et financier, art. R519-26 (frais convenus par écrit)',
      url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039324564',
    },
    caisseEpargne: {
      label: 'Caisse d’Épargne — Courtier en prêt immobilier : utile ?',
      url: 'https://www.caisse-epargne.fr/emprunter/credit-immobilier/courtier-pret-immobilier/',
    },
    orias: { label: 'ORIAS — registre des intermédiaires', url: 'https://www.orias.fr/' },
    lemoine: { label: 'Code de la consommation, art. L313-30 et L313-31 (loi Lemoine)', url: null },
    observatoire: { label: 'Observatoire Crédit Logement/CSA (taux des prêts accordés)', url: null },
  };

  /* ------------------------------------------------------------------ utilitaires */

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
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

  /**
   * Texte affiché : échappé, avec une espace insécable dans les milliers (« 2 500 ») et entre un nombre et son
   * unité (« 3 % », « 22 jours »). Réservé aux textes affichés, jamais aux valeurs des champs de saisie.
   */
  function txt(raw) {
    return esc(
      String(raw ?? '')
        .replace(/\u202f/g, '\u00a0')
        .replace(/(\d) (?=\d{3}(?!\d))/g, '$1\u00a0')
        .replace(/(\d) (?=(?:€|%|m²|mois|ans|jours|j)(?![\p{L}\d]))/gu, '$1\u00a0')
    );
  }

  /** Format français avec une espace insécable classique (l'espace fine U+202F manque dans certaines polices). */
  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/ /g, ' ');
  }

  function fmtEur(v, digits = 0) {
    return `${frNum(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })} €`;
  }

  function fmtSignedEur(v) {
    const n = Math.round(num(v));
    if (n === 0) return '0 €';
    return `${n > 0 ? '+' : '−'}${frNum(Math.abs(n))} €`;
  }

  function fmtPct(v) {
    return `${frNum(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
  }

  /** Arrondi au centime. */
  function cents(v) {
    return Math.round(num(v) * 100) / 100;
  }

  /**
   * Lit un nombre saisi à la française (« 3,15 », « 20 000 », « 1 500,50 € ») ; null si vide ou invalide.
   */
  function parseDecimalInput(raw) {
    const s = String(raw ?? '')
      .replace(/[\s  €%]/g, '')
      .replace(',', '.');
    if (s === '') return null;
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  let offerIdCounter = 0;
  /** Identifiant unique (horodatage + compteur + aléa cryptographique), conforme au format exigé par le serveur. */
  function newOfferId() {
    offerIdCounter = (offerIdCounter + 1) % 1296;
    let rand = '';
    try {
      const a = new Uint32Array(2);
      root.crypto.getRandomValues(a);
      rand = a[0].toString(36) + a[1].toString(36);
    } catch (_) {
      rand = Math.random().toString(36).slice(2, 12);
    }
    return `o-${Date.now().toString(36)}-${offerIdCounter.toString(36)}${rand}`.slice(0, 40);
  }

  /* ------------------------------------------------------------------ annuaire des banques */

  /** Questions à poser à chaque banque, dans cet ordre, en demandant une réponse écrite (FISE ou courriel). */
  const ASK_EVERY_BANK = [
    'Taux nominal, TAEG et coût total, avec mon assurance déléguée (fiche d’information standardisée européenne).',
    'Frais de dossier : montant exact, et peuvent-ils être supprimés ?',
    'Garantie : quel organisme, quel coût, quelle part restituée en fin de prêt ?',
    'Domiciliation des revenus : demandée ? pendant combien d’années, contre quel avantage écrit dans l’offre ?',
    'Compte et carte : quels frais annuels si j’ouvre un compte chez vous ?',
    'Indemnités de remboursement anticipé : supprimées en cas de vente du logement ?',
    'Modulation, report d’échéances, transfert du prêt sur un futur logement : possibles, à quelles conditions et à quel prix ?',
    'Intégrez-vous mon PTZ et mon prêt Action Logement au plan de financement, et en combien de jours émettez-vous l’offre ?',
  ];

  /**
   * Fiches des banques. `facts` : [libellé, texte] ; `confidence` : 'official' (grille ou page officielle
   * récente) ou 'partial' (informations officielles incomplètes : le reste est à demander).
   */
  const DIRECTORY = [
    {
      key: 'lbp',
      name: 'La Banque Postale',
      role: 'Votre banque : la référence à battre',
      confidence: 'official',
      facts: [
        ['Prêt', 'Prêt habitat à taux fixe de 24 à 300 mois, à partir de 1 500 €.'],
        ['Frais de dossier', '1 % du prêt, minimum 500 € (grilles 2026 et 2027). PTZ, PEL et Éco-PTZ : gratuits. Prêt à l’accession sociale : 1 %, de 300 à 500 €.'],
        ['Garantie', 'Caution Crédit Logement (La Banque Postale figure parmi ses banques partenaires) : une partie est restituée en fin de prêt, même après un remboursement anticipé.'],
        ['Souplesse', 'Modulation sans frais, 12 mois au moins entre deux modulations : hausse de 5 à 30 % de l’échéance, baisse jusqu’à 10 % (15 € minimum). Transfert du prêt possible : 2 % du capital restant dû (250 à 2 000 €).'],
        ['Autres frais', 'Renégociation interne : 1,5 % du capital restant dû (600 à 2 500 €). Avis de valeur : 290 €. Substitution d’assurance : non facturée. Tenue de compte : 2,10 € par mois en 2026, 2,15 € par mois en 2027.'],
        ['Indemnités', 'Remboursement anticipé : « conditions du contrat », dans les plafonds légaux.'],
      ],
      ask: [
        'Quel taux pouvez-vous proposer face à cette offre concurrente écrite ?',
        'Les frais de dossier (1 %, minimum 500 €) peuvent-ils être supprimés ?',
        'Les indemnités de remboursement anticipé peuvent-elles être supprimées en cas de vente ?',
      ],
      sources: [SRC.lbpProduct, SRC.lbp2026, SRC.lbp2027, SRC.clPartners],
      template: 'lbp-counter',
    },
    {
      key: 'ce-idf',
      name: 'Caisse d’Épargne Île-de-France',
      role: 'Prêt à 0 % pour les moins de 36 ans éligibles au PTZ',
      confidence: 'official',
      facts: [
        ['Offre jeunes', 'Prêt Primo Jeunes : jusqu’à 20 000 € à 0 %, dans la limite de 10 % des financements totaux, pour les moins de 36 ans éligibles au PTZ, sur 20 ans au plus, sans frais de dossier. Offre valable jusqu’au 31/12/2026.'],
        ['Prêt principal', 'Prêt Primo+ : jusqu’à 30 ans pour les moins de 36 ans, échéances ajustables chaque année dans les limites de l’offre. Prêt évolutif Grandioz (moins de 35 ans) : échéances de départ plus faibles, jusqu’à 25 ans.'],
        ['Exemple officiel', '200 000 € à 3,50 % sur 20 ans : 2 000 € de frais de dossier (1 %), 2 500 € de caution CEGC (1,25 %), 0 € de tenue de compte, TAEG 4,29 % assurance comprise.'],
        ['Garantie', 'Caution CEGC (SACCEF). La Caisse d’Épargne ne figure pas parmi les partenaires de Crédit Logement et l’exemple officiel ne mentionne aucune restitution : le modèle compte la caution comme un coût définitif.'],
      ],
      ask: [
        'Le Prêt Primo Jeunes reste-t-il accordé si l’offre est émise après le 31/12/2026 ?',
        'Une partie de la caution CEGC est-elle restituée en fin de prêt ?',
        'La domiciliation des revenus est-elle demandée, et contre quel avantage écrit ?',
      ],
      sources: [SRC.ceIdf, SRC.clPartners],
      template: 'ce-primo',
    },
    {
      key: 'bp',
      name: 'Banque Populaire (BRED, Rives de Paris) et CASDEN',
      role: 'PTZ+X : un second prêt à 0 % pour les moins de 36 ans',
      confidence: 'partial',
      facts: [
        ['Offre jeunes', 'PTZ+X, dans les Banques Populaires qui participent à l’offre : double le montant de votre PTZ, jusqu’à 25 000 € à 0 %, pour les moins de 36 ans, sur 25 ans au plus, sans frais de dossier sur ce prêt. Aucune date de fin publiée (le PTZ lui-même est ouvert aux offres émises jusqu’au 31/12/2027).'],
        ['Fonction publique', 'Agents de moins de 36 ans : PTZ+X cumulable avec le prêt Starden Immobilier de la CASDEN (taux fixe, sans frais de garantie, jusqu’à 25 ans). La CASDEN ne demande pas de garantie dans la plupart des cas.'],
        ['Non publié', 'Frais de dossier du prêt principal, caution et frais de compte : à demander. La Banque Populaire ne figure pas parmi les partenaires de Crédit Logement : le modèle ne compte aucune restitution de garantie.'],
      ],
      ask: [
        'Quel montant de PTZ+X pour mon PTZ, et sur quelle durée ?',
        'Quelle caution pour le prêt principal, à quel coût, avec quelle restitution ?',
        'Quels frais de dossier sur le prêt principal ?',
      ],
      sources: [SRC.bp, SRC.casden, SRC.clPartners],
      template: 'bp-ptzx',
    },
    {
      key: 'lcl',
      name: 'LCL',
      role: 'Grille complète publiée',
      confidence: 'official',
      facts: [
        ['Prêt', 'Solution Projet Immo : taux fixe, de 2 à 25 ans.'],
        ['Frais de dossier', '1 % du montant emprunté, minimum 850 € (2026 et 2027). PTZ : gratuit.'],
        ['Compte', 'Tenue de compte offerte si vous domiciliez vos revenus chez LCL, sinon 10 € par trimestre.'],
        ['Autres frais', 'Renégociation : 1,20 % du capital renégocié, minimum 850 €.'],
        ['Garantie', 'LCL figure parmi les partenaires de Crédit Logement : demandez si c’est la caution proposée.'],
      ],
      ask: ['Modulation, report et transfert sont-ils prévus dans l’offre ?', 'Les frais de dossier minimum de 850 € sont-ils négociables ?'],
      sources: [SRC.lcl, SRC.clPartners],
      template: 'lcl',
    },
    {
      key: 'cic',
      name: 'CIC',
      role: 'Grille complète publiée',
      confidence: 'official',
      facts: [
        ['Frais de dossier', '1 % du prêt, minimum 400 € (tarifs au 01/01/2026).'],
        ['Indemnités', 'Un semestre d’intérêts, au plus 3 % du capital restant dû (le plafond légal).'],
        ['Souplesse', 'Modulation et retour à taux fixe : 15 € par opération. Autre avenant : 300 €, gratuit pour une substitution d’assurance.'],
        ['Autres frais', 'Renégociation : 1,5 %, minimum 900 €. Tenue de compte : 2,25 € par mois. Service de mobilité bancaire « Transfert Facile » : gratuit.'],
        ['Garantie', 'Le CIC figure parmi les partenaires de Crédit Logement : demandez si c’est la caution proposée.'],
      ],
      ask: ['Le transfert du prêt et le report d’échéances sont-ils prévus ?', 'Les indemnités peuvent-elles être supprimées en cas de vente ?'],
      sources: [SRC.cic, SRC.clPartners],
      template: 'cic',
    },
    {
      key: 'sg',
      name: 'Société Générale',
      role: 'Souplesse gratuite, frais de dossier non publiés',
      confidence: 'partial',
      facts: [
        ['Souplesse', 'Modularité des prêts à taux fixe gratuite, dans les limites du contrat. Avenant ou offre modificative, y compris pour un transfert : 1 % du capital dû, minimum 500 €. Aucun frais pour une délégation d’assurance.'],
        ['Compte', 'Tenue de compte : 7,65 € par trimestre (exonérations, notamment pour les moins de 25 ans).'],
        ['Non publié', 'Frais de dossier du prêt immobilier : absents du document consulté, à demander.'],
        ['Garantie', 'Société Générale figure parmi les partenaires de Crédit Logement.'],
      ],
      ask: ['Quels frais de dossier ?', 'Les indemnités peuvent-elles être supprimées en cas de vente ?'],
      sources: [SRC.sg, SRC.clPartners],
      template: 'sg',
    },
    {
      key: 'ca-idf',
      name: 'Crédit Agricole d’Île-de-France',
      role: 'Taux réduit pour un premier achat jusqu’au 31/12/2026',
      confidence: 'partial',
      facts: [
        ['Offre premier achat', 'Taux réduit annoncé pour un premier achat immobilier, jusqu’au 31/12/2026 inclus. Le montant de la réduction n’est pas publié.'],
        ['Non publié', 'Grille actuelle des frais de dossier non trouvée en ligne : à demander.'],
        ['Garantie', 'Le Crédit Agricole figure parmi les partenaires de Crédit Logement ; le groupe dispose aussi de sa propre caution (CAMCA). Demandez laquelle s’applique et ce qui est restitué.'],
      ],
      ask: ['De combien le taux est-il réduit, et l’offre doit-elle être émise avant le 31/12/2026 ?', 'Quels frais de dossier et quelle caution ?'],
      sources: [SRC.caIdf, SRC.clPartners],
      template: 'ca-idf',
    },
    {
      key: 'online',
      name: 'Banques en ligne et autres réseaux',
      role: 'BoursoBank, Fortuneo, BforBank, Monabanq, BNP Paribas, Crédit Mutuel…',
      confidence: 'partial',
      facts: [
        ['Garantie', 'Toutes ces banques figurent parmi les partenaires de Crédit Logement (liste consultée le 02/12/2026).'],
        ['À savoir', 'Les banques en ligne affichent souvent des conditions d’accès strictes (revenus, apport) et négocient peu. Leurs grilles de frais de crédit immobilier n’ont pas été vérifiées ici : demandez-les par écrit.'],
      ],
      ask: ['Mon dossier entre-t-il dans vos critères (revenus, apport, type de bien, VEFA) ?', 'Frais de dossier, caution et frais de compte ?'],
      sources: [SRC.clPartners],
      template: 'online',
    },
    {
      key: 'broker',
      name: 'Courtier en crédit',
      role: 'Une seule demande, plusieurs banques consultées',
      confidence: 'official',
      facts: [
        ['Statut', 'Intermédiaire en opérations de banque immatriculé à l’ORIAS, contrôlé par l’ACPR ; il agit en vertu d’un mandat. Ses frais et sa rémunération sont convenus par écrit avant tout travail sur votre dossier, et il doit dire s’il est payé par la banque, et combien (art. R519-26 du Code monétaire et financier).'],
        ['Paiement', 'Aucune somme ne peut être exigée avant le versement effectif des fonds prêtés. Ses honoraires entrent dans le TAEG et dans le coût du projet.'],
        ['Montant', 'Libre et fixé par le mandat : autour de 1 % du montant emprunté, ou un forfait (repère publié par la Caisse d’Épargne). Il se négocie avant la signature.'],
        ['Condition suspensive', 'Une demande de prêt déposée par un courtier vaut demande de prêt (Cour de cassation, 12/02/2014) : gardez la preuve de la date de dépôt.'],
      ],
      ask: ['Quelles banques consultez-vous, et lesquelles acceptent la VEFA ou le BRS ?', 'Vos honoraires sont-ils dus si je signe une offre que j’ai obtenue seul ?', 'Percevez-vous une rémunération des banques, et laquelle ?'],
      sources: [SRC.cmf, SRC.cmfFrais, SRC.anilBroker, SRC.spCredit, SRC.caisseEpargne, SRC.orias],
      template: 'broker',
    },
  ];

  /* ------------------------------------------------------------------ repères vérifiés */

  /** Repères vérifiés le 02/12/2026 (sources affichées et cliquables dans l'onglet). */
  const KNOWLEDGE = [
    {
      title: 'Les prêts « jeunes » à 0 % : l’argument le plus fort pour changer',
      text: 'Caisse d’Épargne Île-de-France : Prêt Primo Jeunes, jusqu’à 20 000 € à 0 % (10 % des financements totaux au plus, moins de 36 ans éligibles au PTZ, 20 ans au plus), offre valable jusqu’au 31/12/2026. Banque Populaire : PTZ+X, dans les Banques Populaires qui participent à l’offre, double votre PTZ jusqu’à 25 000 € à 0 % (moins de 36 ans, 25 ans au plus), sans date de fin publiée. Ces prêts remplacent une partie du prêt principal : à taux principal égal, ils font baisser le coût total. Comparez-les toujours avec la caution et les frais de chaque banque.',
      sources: [SRC.ceIdf, SRC.bp, SRC.casden],
    },
    {
      title: 'Comparer au bon endroit : la FISE et le TAEG',
      text: 'Chaque banque doit vous remettre une fiche d’information standardisée européenne (FISE), au plus tard avec l’offre. Le TAEG comprend les intérêts, l’assurance exigée, la garantie, les frais de dossier, les frais d’intermédiaire et les frais de compte imposés : comparez les TAEG pour un même montant et une même assurance. En VEFA, les intérêts intercalaires ne sont pas dans le TAEG : demandez-les à part.',
      sources: [SRC.spCredit],
    },
    {
      title: 'L’offre écrite : délais à connaître',
      text: 'La banque maintient son offre au moins 30 jours. Vous disposez de 10 jours calendaires de réflexion, sans réduction possible : l’acceptation se fait au plus tôt le 11e jour (offre reçue le 1er février : acceptation le 12). Si la vente n’est pas conclue dans les 4 mois qui suivent l’acceptation, l’offre peut devenir caduque. Prêts liés : si l’un des prêts prévus, représentant au moins 10 % du crédit total, vous est refusé, vous êtes dégagé des autres prêts déjà accordés.',
      sources: [SRC.spCredit, SRC.anilContract],
    },
    {
      title: 'La domiciliation des revenus',
      text: 'Une banque ne peut pas vous imposer de domicilier vos revenus chez elle, ni vous pénaliser si vous les gardez ailleurs. Elle peut vous le proposer en échange d’un avantage individualisé (taux, frais) : l’offre doit alors le dire, préciser l’avantage et la durée (10 ans au plus), et les frais du compte entrent dans le TAEG. Saisissez cette durée et le surcoût annuel du compte dans l’offre concernée.',
      sources: [SRC.spCredit, SRC.anilContract, SRC.bdf],
    },
    {
      title: 'La garantie : comparer le coût net',
      text: 'Crédit Logement restitue une partie de la somme versée au fonds mutuel de garantie quand le prêt est remboursé, même par anticipation : dernier taux appliqué 70,38 %, variable et sans engagement (l’application retient 65 % par prudence). La formule Initio (moins de 37 ans) reporte la commission en fin de prêt. Les autres cautions (CEGC, CAMCA) n’annoncent pas de restitution : comparez le coût net, pas le montant versé.',
      sources: [SRC.clRefund, SRC.clInitio, SRC.clPartners],
    },
    {
      title: 'Les frais publiés, banque par banque',
      text: 'Frais de dossier : La Banque Postale 1 % (minimum 500 €), LCL 1 % (minimum 850 €), CIC 1 % (minimum 400 €), Caisse d’Épargne Île-de-France 1 % dans son exemple officiel. PTZ sans frais partout. Tenue de compte : 2,15 € par mois à La Banque Postale en 2027, 2,25 € au CIC, 7,65 € par trimestre à la Société Générale, offerte chez LCL si vos revenus y sont domiciliés (sinon 10 € par trimestre). Tout se négocie : demandez la suppression des frais de dossier en présentant l’offre concurrente.',
      sources: [SRC.lbp2027, SRC.lcl, SRC.cic, SRC.sg, SRC.ceIdf],
    },
    {
      title: 'L’assurance ne justifie pas, seule, de changer de banque',
      text: 'La banque peut exiger une assurance et fixer les garanties, mais pas vous imposer l’assureur. Depuis la loi Lemoine, vous pouvez changer d’assurance à tout moment : la banque répond sous 10 jours ouvrés et ne peut pas modifier le taux du prêt en contrepartie. La Banque Postale, la Société Générale et le CIC ne facturent pas l’avenant de substitution. Comparez donc les offres à assurance identique, puis déléguez.',
      sources: [SRC.spCredit, SRC.lemoine, SRC.lbp2027],
    },
    {
      title: 'Remboursement anticipé et revente',
      text: 'Indemnités au plus égales à 6 mois d’intérêts au taux moyen du prêt sur la somme remboursée, dans la limite de 3 % du capital restant dû. Aucune indemnité si le remboursement suit la vente du logement à cause d’un changement de lieu de travail, d’une cessation forcée d’activité (licenciement notamment) ou d’un décès, de vous ou de votre conjoint. Le contrat peut imposer qu’un remboursement partiel dépasse 10 % du montant initial, sauf s’il solde le prêt. Négociez leur suppression en cas de revente : vous revendrez probablement avant la fin du prêt.',
      sources: [SRC.spIra, SRC.bdf],
    },
    {
      title: 'Changer de banque concrètement',
      text: 'Le service d’aide à la mobilité bancaire est gratuit : vous donnez votre accord écrit à la nouvelle banque, puis les deux banques ont 22 jours ouvrés pour reporter vos prélèvements et virements réguliers. Il ne concerne que le compte courant : livrets et comptes à terme sont exclus et se transfèrent à part. Vous choisissez de clôturer ou non l’ancien compte (impossible s’il est à découvert). Si aucune domiciliation n’est demandée, vous pouvez garder La Banque Postale et n’ouvrir le nouveau compte que pour rembourser le prêt.',
      sources: [SRC.spMobility],
    },
    {
      // Taux et source lus dans les barèmes au moment du rendu (marketKnowledge) : rien d'écrit en dur ici.
      title: 'Les taux du marché',
      text: 'Taux moyens des prêts accordés, hors assurance : voir l’onglet Barèmes. Ce sont des moyennes : seule une offre écrite permet de décider, et c’est aussi le meilleur levier pour faire baisser le taux de votre banque.',
      sources: [SRC.observatoire],
    },
  ];

  /* ------------------------------------------------------------------ modèles d'offres */

  /**
   * Modèles d'offres préremplis à partir des grilles publiées. Chacun part des conditions de l'offre de référence
   * (même durée, même assurance) pour ne changer que ce que la banque publie ; ce qui n'est pas publié reprend la
   * valeur de la référence (comparaison neutre) et la note le dit. Le taux reste toujours à saisir.
   */
  /**
   * Modèles d'offre pré-remplis. `opts.brokerFee` : honoraires du mode courtier (montant du mandat ou estimation du
   * moteur) repris dans le modèle « courtier » ; sans lui, même estimation que le moteur par défaut (1 % du montant
   * total emprunté, entre 1 500 et 5 000 €).
   */
  function offerTemplates(reference, comparison, opts = {}) {
    const ref = reference || {};
    const principal = num(comparison && comparison.principal);
    const ptz = num(comparison && comparison.ptz_amount);
    const al = num(comparison && comparison.action_logement_amount);
    const years = Math.min(30, Math.max(5, num(ref.duration_years) || 25));
    const refIsCreditLogement = ref.guarantee_kind === 'credit_logement' || ref.guarantee_kind === 'credit_logement_initio';
    const refDossier = Math.min(20000, num(ref.dossier_fees_eur));
    const refUpfront = Math.min(50000, num(ref.guarantee_upfront_eur));
    const refRefund = Math.min(refUpfront, num(ref.guarantee_refund_eur));
    // Grille « % du prêt, minimum » plafonnée à la borne du serveur
    const grid = (pct, min) => Math.min(20000, principal > 0 ? Math.max(min, cents((principal * pct) / 100)) : min);
    // Caution Crédit Logement : même tarif quelle que soit la banque partenaire (calcul prêt par prêt)
    const creditLogement = refIsCreditLogement
      ? { guarantee_kind: ref.guarantee_kind, guarantee_upfront_eur: refUpfront, guarantee_refund_eur: refRefund }
      : { guarantee_kind: 'unknown', guarantee_upfront_eur: refUpfront, guarantee_refund_eur: refRefund };
    // Honoraires de courtier : ceux du mode courtier, sinon l'estimation par défaut du moteur (montant total emprunté)
    const givenFee = num(opts && opts.brokerFee);
    const totalBorrowed = principal + ptz + al;
    const brokerFee = Math.min(20000, givenFee > 0 ? cents(givenFee) : totalBorrowed > 0 ? Math.min(5000, Math.max(1500, cents(totalBorrowed / 100))) : 1500);
    const feeRule = givenFee > 0 && opts.brokerFeeRule ? String(opts.brokerFeeRule) : '1 % du montant total emprunté, entre 1 500 et 5 000 €';
    const brokerFeeNote = givenFee > 0 && opts.brokerFeeSource === 'mandat'
      ? 'Honoraires : montant de votre mandat (profil). Rien n’est dû avant le versement effectif des fonds.'
      : `Honoraires estimés (${feeRule}) : remplacez-les par le montant exact du mandat. Rien n’est dû avant le versement effectif des fonds.`;
    // Le taux reste à saisir : recopier celui de la référence ferait croire à une offre identique
    const base = {
      bank_name: '',
      is_reference: false,
      nominal_rate_pct: 0,
      duration_years: years,
      insurance_rate_pct: num(ref.insurance_rate_pct),
      insurance_basis: ref.insurance_basis || 'initial_capital',
      dossier_fees_eur: refDossier,
      guarantee_kind: 'unknown',
      guarantee_upfront_eur: refUpfront,
      guarantee_refund_eur: refRefund,
      broker_fees_eur: 0,
      account_fees_annual_eur: 0,
      domiciliation_years: 0,
      extra_loan_amount_eur: 0,
      extra_loan_rate_pct: 0,
      extra_loan_months: 0,
      ira_waived_on_sale: false,
      modulation: 'unknown',
      payment_deferral: 'unknown',
      transferable: 'unknown',
      offer_date: null,
      notes: '',
    };

    // Caisse d'Épargne IDF : Primo Jeunes ≤ 20 000 € et ≤ 10 % des financements totaux, réservé aux éligibles au PTZ
    const totalFinancing = principal + ptz + al;
    const primo = ptz > 0 && principal > 0 ? Math.min(20000, Math.floor(totalFinancing * 0.1), principal) : 0;
    const ceMain = Math.max(0, principal - primo);
    // Banque Populaire : PTZ+X = montant du PTZ, 25 000 € au plus
    const ptzx = ptz > 0 && principal > 0 ? Math.min(25000, ptz, principal) : 0;

    return [
      {
        key: 'blank',
        label: 'Offre concurrente (à remplir)',
        offer: { ...base, bank_name: 'Nouvelle banque', notes: 'Recopiez chaque valeur de l’offre écrite. Frais et garantie : valeurs de la référence en attendant.' },
      },
      {
        key: 'lbp-counter',
        label: 'La Banque Postale — contre-offre après négociation',
        offer: {
          ...base,
          bank_name: 'La Banque Postale (contre-offre)',
          guarantee_kind: ref.guarantee_kind || 'unknown',
          modulation: ref.modulation || 'unknown',
          payment_deferral: ref.payment_deferral || 'unknown',
          transferable: ref.transferable || 'unknown',
          ira_waived_on_sale: Boolean(ref.ira_waived_on_sale),
          notes: 'Contre-offre de votre banque après présentation d’une offre concurrente : saisissez le nouveau taux et les frais renégociés (frais de dossier supprimés, indemnités en cas de vente…).',
        },
      },
      {
        key: 'ce-primo',
        label: 'Caisse d’Épargne IDF — Primo+ et Primo Jeunes à 0 %',
        offer: {
          ...base,
          bank_name: 'Caisse d’Épargne Île-de-France',
          // Exemple officiel : frais de dossier 1 % sur le prêt principal, Primo Jeunes sans frais ; caution CEGC 1,25 %
          dossier_fees_eur: Math.min(20000, cents(ceMain * 0.01)),
          guarantee_kind: 'cegc',
          guarantee_upfront_eur: Math.min(50000, cents(principal * 0.0125)),
          guarantee_refund_eur: 0,
          extra_loan_amount_eur: primo,
          extra_loan_rate_pct: 0,
          extra_loan_months: primo > 0 ? Math.min(240, years * 12) : 0,
          modulation: 'yes',
          notes: primo > 0
            ? 'D’après la page officielle (24/02/2026) : Primo Jeunes à 0 % sans frais de dossier, 10 % des financements au plus, jusqu’au 31/12/2026 ; frais de dossier 1 % et caution CEGC 1,25 % sans restitution, comme dans l’exemple officiel ; Primo+ ajustable chaque année. Saisissez le taux et les conditions de l’offre écrite.'
            : 'Sans PTZ dans votre plan, le Prêt Primo Jeunes (réservé aux éligibles au PTZ) n’est pas compté. Frais de dossier 1 % et caution CEGC 1,25 % sans restitution, comme dans l’exemple officiel. Saisissez le taux de l’offre écrite.',
        },
      },
      {
        key: 'bp-ptzx',
        label: 'Banque Populaire — PTZ+X à 0 %',
        offer: {
          ...base,
          bank_name: 'Banque Populaire',
          guarantee_kind: 'unknown',
          guarantee_refund_eur: 0,
          extra_loan_amount_eur: ptzx,
          extra_loan_rate_pct: 0,
          extra_loan_months: ptzx > 0 ? Math.min(300, years * 12) : 0,
          notes: ptzx > 0
            ? 'PTZ+X : le montant de votre PTZ, 25 000 € au plus, à 0 % sur 25 ans au plus, sans frais de dossier. Frais de dossier et caution du prêt principal non publiés : valeurs de la référence, sans restitution (Banque Populaire n’est pas partenaire de Crédit Logement). Remplacez par l’offre écrite.'
            : 'Sans PTZ dans votre plan, le PTZ+X (qui double le PTZ) n’est pas compté. Frais de dossier et caution non publiés : valeurs de la référence, sans restitution. Remplacez par l’offre écrite.',
        },
      },
      {
        key: 'lcl',
        label: 'LCL — grille 2027',
        offer: {
          ...base,
          ...creditLogement,
          bank_name: 'LCL',
          dossier_fees_eur: grid(1, 850),
          account_fees_annual_eur: 40,
          notes: 'Frais de dossier : 1 %, minimum 850 € (grille 2027). Compte : 10 € par trimestre comptés ici, offert si vous domiciliez vos revenus chez LCL. Caution Crédit Logement supposée (LCL est partenaire) : à confirmer.',
        },
      },
      {
        key: 'cic',
        label: 'CIC — grille 2026',
        offer: {
          ...base,
          ...creditLogement,
          bank_name: 'CIC',
          dossier_fees_eur: grid(1, 400),
          account_fees_annual_eur: 27,
          modulation: 'yes',
          notes: 'Frais de dossier : 1 %, minimum 400 € (tarifs au 01/01/2026). Compte : 2,25 € par mois. Modulation : 15 € par opération. Caution Crédit Logement supposée (le CIC est partenaire) : à confirmer.',
        },
      },
      {
        key: 'sg',
        label: 'Société Générale — souplesse gratuite',
        offer: {
          ...base,
          ...creditLogement,
          bank_name: 'Société Générale',
          account_fees_annual_eur: 30.6,
          modulation: 'yes',
          transferable: 'yes',
          notes: 'Modularité gratuite ; transfert par offre modificative : 1 % du capital dû, minimum 500 €. Compte : 7,65 € par trimestre. Frais de dossier non publiés : valeur de la référence. Caution Crédit Logement supposée (partenaire) : à confirmer.',
        },
      },
      {
        key: 'ca-idf',
        label: 'Crédit Agricole IDF — taux réduit premier achat',
        offer: {
          ...base,
          bank_name: 'Crédit Agricole d’Île-de-France',
          notes: 'Taux réduit pour un premier achat jusqu’au 31/12/2026 inclus (montant non publié). Frais de dossier et caution (Crédit Logement ou CAMCA) non publiés : valeurs de la référence en attendant l’offre écrite.',
        },
      },
      {
        key: 'online',
        label: 'Banque en ligne',
        offer: {
          ...base,
          ...creditLogement,
          bank_name: 'Banque en ligne',
          notes: 'Conditions d’accès souvent strictes, peu de négociation. Frais non vérifiés : valeurs de la référence en attendant l’offre écrite.',
        },
      },
      {
        key: 'broker',
        label: 'Offre obtenue par un courtier',
        offer: {
          ...base,
          ...creditLogement,
          bank_name: 'Banque (via courtier)',
          broker_fees_eur: brokerFee,
          notes: brokerFeeNote,
        },
      },
    ];
  }

  /* ------------------------------------------------------------------ lecture du formulaire */

  const OFFER_FIELDS = [
    ['bank_name', 'text'],
    ['offer_date', 'date'],
    ['nominal_rate_pct', 'number'],
    ['duration_years', 'int'],
    ['insurance_rate_pct', 'number'],
    ['insurance_basis', 'select'],
    ['dossier_fees_eur', 'number'],
    ['guarantee_kind', 'guarantee'],
    ['guarantee_upfront_eur', 'number'],
    ['guarantee_refund_eur', 'number'],
    ['broker_fees_eur', 'number'],
    ['account_fees_annual_eur', 'number'],
    ['domiciliation_years', 'int'],
    ['extra_loan_amount_eur', 'number'],
    ['extra_loan_rate_pct', 'number'],
    ['extra_loan_months', 'int'],
    ['ira_waived_on_sale', 'checkbox'],
    ['modulation', 'clause'],
    ['payment_deferral', 'clause'],
    ['transferable', 'clause'],
    ['notes', 'text'],
  ];

  const GUARANTEE_KEYS = GUARANTEE_KINDS.map(([k]) => k);
  const CLAUSE_KEYS = CLAUSE_VALUES.map(([k]) => k);

  /**
   * Lit une offre depuis ses champs (`get(name)` renvoie la valeur brute ou un booléen pour les cases).
   * Renvoie { offer, errors } : les champs numériques invalides sont signalés, jamais remplacés en silence.
   */
  function readOfferForm(get, previous) {
    const offer = { ...previous };
    const errors = [];
    for (const [name, type] of OFFER_FIELDS) {
      const raw = get(name);
      if (raw === undefined) continue;
      if (type === 'checkbox') {
        offer[name] = Boolean(raw);
      } else if (type === 'number' || type === 'int') {
        const v = parseDecimalInput(raw);
        if (v === null) {
          if (String(raw ?? '').trim() === '') {
            offer[name] = 0;
          } else {
            errors.push(name);
          }
        } else {
          offer[name] = type === 'int' ? Math.round(v) : Math.round(v * 10000) / 10000;
        }
      } else if (type === 'date') {
        offer[name] = /^\d{4}-\d{2}-\d{2}$/.test(String(raw || '')) ? raw : null;
      } else if (type === 'guarantee') {
        if (GUARANTEE_KEYS.includes(raw)) offer[name] = raw;
        else errors.push(name);
      } else if (type === 'clause') {
        if (CLAUSE_KEYS.includes(raw)) offer[name] = raw;
        else errors.push(name);
      } else {
        offer[name] = String(raw ?? '');
      }
    }
    return { offer, errors };
  }

  /* ------------------------------------------------------------------ rendu */

  function field(offerId, name, label, value, opts = {}) {
    const id = `bk-${offerId}-${name}`;
    const suffix = opts.suffix ? `<span class="bk-suffix">${esc(opts.suffix)}</span>` : '';
    const hint = opts.hint ? `<small>${esc(opts.hint)}</small>` : '';
    return `<label class="bk-field" for="${esc(id)}"><span>${esc(label)}</span>
      <span class="bk-input-wrap"><input id="${esc(id)}" data-bk-offer="${esc(offerId)}" data-bk-field="${esc(name)}"
        type="text" inputmode="decimal" value="${esc(value)}" autocomplete="off" />${suffix}</span>${hint}</label>`;
  }

  function selectField(offerId, name, label, options, value) {
    const id = `bk-${offerId}-${name}`;
    const current = options.some(([k]) => k === value) ? value : options[0][0];
    return `<label class="bk-field" for="${esc(id)}"><span>${esc(label)}</span>
      <select id="${esc(id)}" data-bk-offer="${esc(offerId)}" data-bk-field="${esc(name)}">${options
        .map(([k, l]) => `<option value="${esc(k)}" ${k === current ? 'selected' : ''}>${esc(l)}</option>`)
        .join('')}</select></label>`;
  }

  function fmtInput(v) {
    if (v === null || v === undefined || v === '') return '';
    const n = num(v);
    return String(n).replace('.', ',');
  }

  function guaranteeLabel(kind) {
    const g = GUARANTEE_KINDS.find(([k]) => k === kind);
    return g ? g[1] : GUARANTEE_KINDS[0][1];
  }

  /** « 2/4 » + mention des clauses à vérifier. */
  function flexibilityText(result) {
    const yes = num(result && result.flexibility_yes);
    const unknown = num(result && result.flexibility_unknown);
    return `${yes}/4${unknown ? ` · ${unknown} à vérifier` : ''}`;
  }

  function sourceLinks(sources) {
    return (sources || [])
      .map((s) =>
        s.url
          ? `<button type="button" class="btn-link-xs" data-bk-link="${esc(s.url)}">${esc(s.label)} ↗</button>`
          : `<span class="bk-source-text">${esc(s.label)}</span>`
      )
      .join('');
  }

  function renderOffer(offer, result, comparison, detailsState) {
    const id = offer.id;
    const isBest = comparison.best_id === id && !offer.is_reference;
    const issues = (result && result.issues) || [];
    const res = result && !result.complete
      ? `<p class="bk-pending">À compléter : saisissez le taux nominal${num(offer.extra_loan_amount_eur) && !num(offer.extra_loan_months) ? ' et la durée du prêt complémentaire' : ''} de l’offre écrite pour la comparer.</p>`
      : result
      ? `<div class="bk-result">
          <div class="bk-kpi"><span>Mensualité (1er mois)</span><strong>${esc(fmtEur(result.monthly_total, 2))}</strong>
            <small>prêt ${esc(fmtEur(result.monthly_main, 2))} · assurance ${esc(fmtEur(result.monthly_insurance, 2))}${num(result.monthly_extra) ? ` · complémentaire ${esc(fmtEur(result.monthly_extra, 2))}` : ''}</small></div>
          <div class="bk-kpi"><span>TAEG</span><strong>${esc(fmtPct(result.taeg_pct))}</strong>
            <small class="${result.usury_ok ? 'bk-ok' : 'bk-ko'}">${result.usury_ok ? 'sous' : 'au-dessus de'} l’usure (${esc(fmtPct(result.usury_cap_pct))})</small></div>
          <div class="bk-kpi"><span>Coût sur ${esc(String(comparison.horizon_years))} ans</span><strong>${esc(fmtEur(result.cost_at_horizon))}</strong>
            <small>dont ${esc(fmtEur(result.ira_at_horizon))} d’indemnités à la revente</small></div>
          <div class="bk-kpi"><span>Coût total du crédit</span><strong>${esc(fmtEur(result.total_cost))}</strong>
            <small>intérêts ${esc(fmtEur(result.total_interest))} · assurance ${esc(fmtEur(result.total_insurance))}</small></div>
          ${
            offer.is_reference
              ? ''
              : `<div class="bk-kpi ${num(result.gain_vs_reference_at_horizon) > 0 ? 'bk-gain' : 'bk-loss'}"><span>Écart avec la référence</span>
                  <strong>${esc(fmtSignedEur(result.gain_vs_reference_at_horizon))}</strong>
                  <small>sur ${esc(String(comparison.horizon_years))} ans (${esc(fmtSignedEur(result.gain_vs_reference))} sur toute la durée)</small></div>`
          }
          <div class="bk-kpi"><span>À mensualité égale</span><strong>${esc(fmtEur(result.borrowing_capacity_same_monthly))}</strong>
            <small>empruntables (capacité)</small></div>
          <div class="bk-kpi"><span>Souplesse</span><strong>${esc(flexibilityText(result))}</strong>
            <small>modulation, report, transfert, indemnités en cas de vente · garantie : ${esc(guaranteeLabel(offer.guarantee_kind))}</small></div>
        </div>
        ${issues.length ? `<ul class="bk-issues">${issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}`
      : '';
    // L'état choisi par l'utilisateur prime ; à défaut, la fiche est ouverte si elle reste à compléter
    const remembered = detailsState && detailsState.get(id);
    const open = remembered !== undefined ? remembered : offer.is_reference || !result || !result.complete;
    return `<article class="bk-offer ${offer.is_reference ? 'is-reference' : ''} ${isBest ? 'is-best' : ''}" data-bk-card="${esc(id)}">
      <header class="bk-offer-head">
        <input class="bk-bank-name" data-bk-offer="${esc(id)}" data-bk-field="bank_name" value="${esc(offer.bank_name)}" maxlength="80" aria-label="Nom de la banque" />
        <div class="bk-offer-badges">
          ${offer.is_reference ? '<span class="bk-badge bk-badge-ref">Référence</span>' : ''}
          ${isBest ? '<span class="bk-badge bk-badge-best">Meilleure offre</span>' : ''}
        </div>
        <div class="bk-offer-actions">
          ${offer.is_reference ? '' : `<button type="button" class="btn-link-xs" data-bk-make-ref="${esc(id)}">En faire la référence</button>`}
          <button type="button" class="btn-link-xs bk-danger" data-bk-delete="${esc(id)}">Supprimer</button>
        </div>
      </header>
      ${res}
      <details class="bk-details" data-bk-details="${esc(id)}" ${open ? 'open' : ''}>
        <summary>Conditions de l’offre</summary>
        <div class="bk-grid">
          ${field(id, 'nominal_rate_pct', 'Taux nominal', fmtInput(offer.nominal_rate_pct), { suffix: '%' })}
          ${field(id, 'duration_years', 'Durée', fmtInput(offer.duration_years), { suffix: 'ans' })}
          ${field(id, 'insurance_rate_pct', 'Assurance emprunteur', fmtInput(offer.insurance_rate_pct), { suffix: '%/an' })}
          ${selectField(id, 'insurance_basis', 'Calculée sur', [['initial_capital', 'le capital initial'], ['remaining_capital', 'le capital restant dû']], offer.insurance_basis)}
          ${field(id, 'dossier_fees_eur', 'Frais de dossier', fmtInput(offer.dossier_fees_eur), { suffix: '€' })}
          ${selectField(id, 'guarantee_kind', 'Garantie', GUARANTEE_KINDS, offer.guarantee_kind)}
          ${field(id, 'guarantee_upfront_eur', 'Garantie versée', fmtInput(offer.guarantee_upfront_eur), { suffix: '€' })}
          ${field(id, 'guarantee_refund_eur', 'dont restitué en fin de prêt', fmtInput(offer.guarantee_refund_eur), { suffix: '€' })}
          ${field(id, 'broker_fees_eur', 'Honoraires de courtier', fmtInput(offer.broker_fees_eur), { suffix: '€' })}
          ${field(id, 'account_fees_annual_eur', 'Surcoût du compte', fmtInput(offer.account_fees_annual_eur), { suffix: '€/an', hint: 'par rapport à votre compte actuel' })}
          ${field(id, 'domiciliation_years', 'Domiciliation demandée', fmtInput(offer.domiciliation_years), { suffix: 'ans', hint: '10 ans au plus, contre un avantage écrit' })}
          ${field(id, 'extra_loan_amount_eur', 'Prêt complémentaire', fmtInput(offer.extra_loan_amount_eur), { suffix: '€', hint: 'remplace une partie du prêt principal' })}
          ${field(id, 'extra_loan_rate_pct', 'à un taux de', fmtInput(offer.extra_loan_rate_pct), { suffix: '%' })}
          ${field(id, 'extra_loan_months', 'sur', fmtInput(offer.extra_loan_months), { suffix: 'mois' })}
          ${CLAUSES.map(([k, l]) => selectField(id, k, l, CLAUSE_VALUES, offer[k])).join('')}
          <label class="bk-field" for="bk-${esc(id)}-offer_date"><span>Date de l’offre</span>
            <input id="bk-${esc(id)}-offer_date" type="date" data-bk-offer="${esc(id)}" data-bk-field="offer_date" value="${esc(offer.offer_date || '')}" /></label>
          <label class="bk-check"><input type="checkbox" data-bk-offer="${esc(id)}" data-bk-field="ira_waived_on_sale" ${offer.ira_waived_on_sale ? 'checked' : ''} />
            Indemnités de remboursement anticipé supprimées en cas de vente</label>
        </div>
        <label class="bk-field bk-notes" for="bk-${esc(id)}-notes"><span>Notes</span>
          <textarea id="bk-${esc(id)}-notes" data-bk-offer="${esc(id)}" data-bk-field="notes" rows="2" maxlength="1000">${esc(offer.notes)}</textarea></label>
      </details>
    </article>`;
  }

  function renderDirectory(canAdd) {
    const cards = DIRECTORY.map(
      (d) => `<article class="bk-bank" data-bk-bank="${esc(d.key)}">
        <header class="bk-bank-head">
          <div><h3>${esc(d.name)}</h3><p>${txt(d.role)}</p></div>
          <span class="bk-conf ${d.confidence === 'official' ? 'bk-conf-official' : 'bk-conf-partial'}">${d.confidence === 'official' ? 'Grille officielle' : 'Partiel : à compléter'}</span>
        </header>
        <dl class="bk-facts">${d.facts.map(([k, v]) => `<dt>${txt(k)}</dt><dd>${txt(v)}</dd>`).join('')}</dl>
        <div class="bk-ask"><strong>À lui demander</strong><ul>${d.ask.map((q) => `<li>${txt(q)}</li>`).join('')}</ul></div>
        <div class="bk-sources">${sourceLinks(d.sources)}</div>
        ${d.template ? `<button type="button" class="btn btn-sm" data-bk-add-template="${esc(d.template)}" ${canAdd ? '' : 'disabled'}>Ajouter au comparatif</button>` : ''}
      </article>`
    ).join('');
    return `<section class="bk-directory">
      <h2>Annuaire des banques</h2>
      <p class="rm-muted rm-small">Ce que chaque banque publie officiellement (pages et grilles consultées le ${esc(CHECKED_ON)}). Ce qui n’est pas publié est indiqué « à demander ». « Ajouter au comparatif » préremplit une offre avec ces éléments : vous n’aurez plus qu’à saisir le taux et à corriger d’après l’offre écrite.</p>
      <div class="bk-ask-all"><strong>Les 8 questions à poser à chaque banque, réponse écrite à l’appui</strong>
        <ol>${ASK_EVERY_BANK.map((q) => `<li>${txt(q)}</li>`).join('')}</ol></div>
      <div class="bk-bank-grid">${cards}</div>
    </section>`;
  }

  /**
   * Carte « Les taux du marché » : taux à 20 et 25 ans et source lus dans les barèmes (mis à jour avec eux),
   * jamais écrits en dur. Sans barèmes valides, la carte renvoie à l'onglet Barèmes.
   */
  function marketKnowledge(card, baremes) {
    if (card.title !== 'Les taux du marché' || !baremes) return card;
    const r20 = Number(baremes.market_rate_20y_pct);
    const r25 = Number(baremes.market_rate_25y_pct);
    const source = String(baremes.market_rate_source || '').trim();
    if (!(r20 > 0) || !(r25 > 0) || !source) return card;
    return {
      ...card,
      text: `Taux moyens des prêts accordés, hors assurance : ${fmtPct(r20)} sur 20 ans, ${fmtPct(r25)} sur 25 ans (onglet Barèmes). Ce sont des moyennes : seule une offre écrite permet de décider, et c’est aussi le meilleur levier pour faire baisser le taux de votre banque.`,
      sources: [{ label: source, url: null }],
    };
  }

  function renderBanksHtml(data, opts = {}) {
    const book = (data && data.book) || { offers: [] };
    const cmp = (data && data.comparison) || null;
    if (!cmp) return '<p class="rm-muted">Chargement de la comparaison…</p>';
    const byId = new Map((cmp.results || []).map((r) => [r.id, r]));
    const decision = DECISION[cmp.recommendation.decision] || DECISION.incomplete;
    const best = cmp.best_id ? byId.get(cmp.best_id) : null;
    const reference = cmp.reference_id ? byId.get(cmp.reference_id) : null;
    const envelopes = opts.envelopes || [];
    const canAdd = book.offers.length < 12;
    const envOptions = ENVELOPES.filter(([k]) => !envelopes.length || envelopes.some((e) => e.kind === k))
      .map(([k, label]) => {
        const env = envelopes.find((e) => e.kind === k);
        const off = env && !env.eligible ? ' (non finançable)' : '';
        return `<option value="${esc(k)}" ${cmp.envelope_kind === k ? 'selected' : ''}>${esc(label + off)}</option>`;
      })
      .join('');

    const market = cmp.market
      ? `<div class="bk-market">
          <div><span>Moyenne du marché à ${esc(String(cmp.market.market_duration_years))} ans</span><strong>${esc(fmtPct(cmp.market.market_rate_pct))}</strong></div>
          <div><span>Votre taux de référence</span><strong>${esc(fmtPct(cmp.market.reference_rate_pct))}</strong></div>
          <div><span>Écart</span><strong class="${num(cmp.market.reference_gap_pts) > 0.15 ? 'bk-ko' : num(cmp.market.reference_gap_pts) < -0.15 ? 'bk-ok' : ''}">${num(cmp.market.reference_gap_pts) > 0 ? '+' : ''}${esc(frNum(cmp.market.reference_gap_pts, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} pt</strong></div>
          <p class="rm-muted rm-small">${esc(cmp.market.source)}. Repère indicatif : seules des offres écrites permettent de décider.</p>
        </div>`
      : '';

    const rows = (cmp.results || [])
      .map((r) => {
        const o = book.offers.find((x) => x.id === r.id) || {};
        if (!r.complete) {
          return `<tr class="is-pending"><th scope="row">${esc(r.bank_name)}${r.is_reference ? ' <small>(référence)</small>' : ''}</th>
            <td colspan="7" class="rm-muted">Taux à saisir</td><td><span class="bk-pending-tag">À compléter</span></td></tr>`;
        }
        const status = !r.usury_ok ? '<span class="bk-ko">Usure</span>' : !r.hcsf_ok ? '<span class="bk-ko">35 % dépassés</span>' : '<span class="bk-ok">Conforme</span>';
        return `<tr class="${r.id === cmp.best_id ? 'is-best' : ''} ${r.is_reference ? 'is-reference' : ''}">
          <th scope="row">${esc(r.bank_name)}${r.is_reference ? ' <small>(référence)</small>' : ''}</th>
          <td>${esc(fmtPct(o.nominal_rate_pct))}</td>
          <td>${esc(fmtEur(r.monthly_total, 2))}</td>
          <td>${esc(fmtPct(r.taeg_pct))}</td>
          <td>${esc(fmtEur(r.cost_at_horizon))}</td>
          <td>${esc(fmtEur(r.total_cost))}</td>
          <td class="${num(r.gain_vs_reference_at_horizon) > 0 ? 'bk-ok' : num(r.gain_vs_reference_at_horizon) < 0 ? 'bk-ko' : ''}">${r.is_reference ? '—' : esc(fmtSignedEur(r.gain_vs_reference_at_horizon))}</td>
          <td>${esc(flexibilityText(r))}</td>
          <td>${status}</td>
        </tr>`;
      })
      .join('');

    const templates = offerTemplates(book.offers.find((o) => o.is_reference) || book.offers[0], cmp, opts)
      .map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`)
      .join('');

    return `
      <section class="bk-verdict ${decision.cls}" aria-live="polite">
        <div class="bk-verdict-tag">${esc(decision.label)}</div>
        <div class="bk-verdict-body">
          <h2>${txt(cmp.recommendation.title)}</h2>
          <ul>${cmp.recommendation.details.map((d) => `<li>${txt(d)}</li>`).join('')}</ul>
        </div>
        ${
          cmp.break_even_reference_rate_pct != null && reference
            ? `<div class="bk-breakeven"><span>Taux à obtenir de ${esc(reference.bank_name)}</span><strong>${esc(fmtPct(cmp.break_even_reference_rate_pct))}</strong><small>pour égaler ${esc(best ? best.bank_name : 'la meilleure offre')}</small></div>`
            : ''
        }
      </section>

      <div class="bk-top">
        <section class="panel bk-settings">
          <div class="section-label">Base de comparaison</div>
          <p class="rm-muted rm-small">Toutes les offres financent le même besoin : le prêt principal de votre plan. Le PTZ (${esc(fmtEur(cmp.ptz_amount))}) et le prêt Action Logement (${esc(fmtEur(cmp.action_logement_amount))}) sont identiques dans toutes les banques.</p>
          <div class="bk-grid bk-grid-3">
            <label class="bk-field" for="bk-envelope"><span>Plan de financement</span>
              <select id="bk-envelope">${envOptions}</select></label>
            <label class="bk-field" for="bk-principal"><span>Besoin financé par le prêt</span>
              <span class="bk-input-wrap"><input id="bk-principal" type="text" inputmode="decimal" value="${esc(book.principal_override_eur != null ? fmtInput(book.principal_override_eur) : '')}" placeholder="${esc(fmtInput(Math.round(num(cmp.principal))))}" /><span class="bk-suffix">€</span></span>
              <small>vide = celui du plan (${esc(fmtEur(cmp.principal))})</small></label>
            <label class="bk-field" for="bk-horizon"><span>Revente envisagée après</span>
              <span class="bk-input-wrap"><input id="bk-horizon" type="text" inputmode="numeric" value="${esc(String(cmp.horizon_years))}" /><span class="bk-suffix">ans</span></span>
              <small>la plupart des primo-accédants revendent avant la fin du prêt</small></label>
          </div>
        </section>
        <section class="panel bk-market-wrap">
          <div class="section-label">Votre taux face au marché</div>
          ${market}
        </section>
      </div>

      <section class="panel">
        <div class="panel-head">
          <div>
            <h2>Comparatif</h2>
            <p class="panel-sub">Calcul exact au centime, mois par mois · Écart positif = moins cher que la référence · Seuil pour changer de banque : ${esc(fmtEur(cmp.switch_threshold_eur))} · Souplesse : clauses obtenues sur 4</p>
          </div>
        </div>
        <div class="rm-table-wrap" role="region" aria-label="Comparatif des offres de prêt">
          <table class="rm-table bk-table">
            <thead><tr><th scope="col">Banque</th><th scope="col">Taux</th><th scope="col">Mensualité</th><th scope="col">TAEG</th><th scope="col">Coût sur ${esc(String(cmp.horizon_years))} ans</th><th scope="col">Coût total</th><th scope="col">Écart sur ${esc(String(cmp.horizon_years))} ans</th><th scope="col">Souplesse</th><th scope="col">Statut</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>

      <div class="bk-add">
        <label for="bk-template">Ajouter une offre</label>
        <select id="bk-template">${templates}</select>
        <button type="button" class="btn btn-primary btn-sm" id="bk-add-offer" ${canAdd ? '' : 'disabled'}>Ajouter</button>
        <span class="rm-muted rm-small">${book.offers.length}/12 offres · enregistrement automatique</span>
      </div>

      <div class="bk-offers">${book.offers.map((o) => renderOffer(o, byId.get(o.id), cmp, opts.detailsState)).join('')}</div>

      ${opts.brokerGuideHtml || ''}

      ${renderDirectory(canAdd)}

      <section class="bk-knowledge">
        <h2>Ce qu’il faut savoir avant de changer de banque</h2>
        <p class="rm-muted rm-small">Règles et chiffres vérifiés le ${esc(CHECKED_ON)} sur les sources officielles indiquées sous chaque carte.</p>
        <div class="rm-bold-grid">${KNOWLEDGE.map((k) => marketKnowledge(k, opts.baremes)).map(
          (k) => `<article class="rm-bold"><h4>${txt(k.title)}</h4><p>${txt(k.text)}</p><div class="bk-sources">${sourceLinks(k.sources)}</div></article>`
        ).join('')}</div>
      </section>`;
  }

  const api = {
    renderBanksHtml,
    offerTemplates,
    readOfferForm,
    parseDecimalInput,
    newOfferId,
    KNOWLEDGE,
    DIRECTORY,
    ASK_EVERY_BANK,
    OFFER_FIELDS,
    GUARANTEE_KINDS,
    CLAUSE_VALUES,
    CHECKED_ON,
  };
  root.MaxenceBanks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
