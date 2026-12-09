/*
 * Mode courtier de Maxence-Immo : guide détaillé (déroulement, choix, services, coût et rentabilité) et chiffres
 * personnalisés, partagés par les onglets Banques, Crédit et la feuille de route. Module sans dépendance, testé par
 * scripts/tests/broker.test.mjs.
 *
 * Règles retenues (vérifiées le 08/12/2026, textes relus sur Légifrance lors de l'audit du mode courtier) :
 *  - Le courtier en crédit est un intermédiaire en opérations de banque et en services de paiement (IOBSP), immatriculé
 *    au registre de l'ORIAS et contrôlé par l'ACPR ; il agit en vertu d'un mandat (Banque de France, fiche 221).
 *  - Le mandat de courtage est écrit et fixe le champ d'intervention ; honoraires « autour de 1 % du montant emprunté »,
 *    forfait chez certains (Caisse d'Épargne, page « Courtier en prêt immobilier »).
 *  - La rémunération du courtier fait partie du montant total à financer (service-public.fr F16123) et entre dans le TAEG
 *    (« frais payés ou dus à des intermédiaires », service-public.fr F2456).
 *  - Aucune somme ne peut être exigée avant le versement effectif des fonds prêtés (Code monétaire et financier,
 *    art. L519-6, version en vigueur depuis le 20/11/2026 après l'ordonnance n° 2025-880 : interdiction maintenue).
 *  - Exception : le conseil indépendant peut être rémunéré par le client (art. L519-6-1 CMF) ; il n'est indépendant
 *    que s'il porte sur un nombre suffisant de contrats du marché et n'est payé que par l'emprunteur, jamais par un
 *    prêteur (Code de la consommation, art. L313-14 et L313-15).
 *  - Avant tout travail préparatoire, l'intermédiaire convient avec le client, par écrit ou sur un autre support
 *    durable, de ses frais et de sa rémunération ; en crédit immobilier, il précise s'il est payé par le prêteur et
 *    combien (ou le mode de calcul), et rappelle l'art. L519-6 (art. R519-26 CMF).
 *  - Une demande de prêt adressée à un courtier vaut demande de prêt (Cass. 3e civ., 12/02/2014, ANIL).
 *  - L'offre de prêt ne peut être acceptée que 10 jours après sa réception ; elle est maintenue au moins 30 jours
 *    (Code de la consommation, art. L313-34).
 */
(function (root) {
  'use strict';

  const CHECKED_ON = '08/12/2026';

  const SOURCES = {
    bdf: {
      label: 'Banque de France — Les établissements du secteur bancaire (fiche 221, § 11 : intermédiaires)',
      url: 'https://www.banque-france.fr/system/files/2024-04/823415%20Fiche-221.pdf',
    },
    spCredit: {
      label: 'Service-public.fr — Je veux obtenir un crédit immobilier (F16123)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F16123',
    },
    spTaeg: {
      label: 'Service-public.fr — Qu’est-ce que le TAEG ? (F2456)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2456',
    },
    caisseEpargne: {
      label: 'Caisse d’Épargne — Courtier en prêt immobilier : utile ?',
      url: 'https://www.caisse-epargne.fr/emprunter/credit-immobilier/courtier-pret-immobilier/',
    },
    anilBroker: {
      label: 'ANIL — Cass. 3e civ., 12/02/2014 : demande de prêt auprès d’un courtier',
      url: 'https://www.anil.org/documentation-experte/analyses-juridiques-jurisprudence/jurisprudence/jurisprudence-2014/condition-suspensive-dobtention-dun-pret/depot-dune-demande-de-pret-dans-un-delai-de-dix-jours/demande-de-pret-aupres-dun-courtier/',
    },
    dgccrf: {
      label: 'DGCCRF — Crédit immobilier : lisez attentivement les documents remis',
      url: 'https://www.economie.gouv.fr/dgccrf/les-fiches-pratiques-et-les-faq/credit-immobilier-lisez-attentivement-les-documents-remis',
    },
    orias: { label: 'ORIAS — registre des intermédiaires (recherche par nom ou numéro)', url: 'https://www.orias.fr/' },
    cmf: {
      label: 'Code monétaire et financier, art. L519-6 (rien avant le versement des fonds)',
      url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000022436309',
    },
    cmfConseil: {
      label: 'Code monétaire et financier, art. L519-6-1 (conseil indépendant)',
      url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032298066',
    },
    cmfFrais: {
      label: 'Code monétaire et financier, art. R519-26 (frais convenus par écrit, rémunération par la banque)',
      url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039324564',
    },
    consoCredit: {
      label: 'Code de la consommation, crédit immobilier (art. L313-14, L313-15 et L313-34)',
      url: 'https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006069565/LEGISCTA000032222201/',
    },
  };

  /* ------------------------------------------------------------------ utilitaires */

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/\u202f/g, '\u00a0');
  }

  function fmtEur(v) {
    return `${frNum(Math.round(num(v)))}\u00a0€`;
  }

  function fmtPct(v, digits = 2) {
    return `${frNum(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0%`;
  }

  function fmtPts(v) {
    return `${frNum(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0point`;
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

  /** Espaces insécables dans les montants et entre un nombre et son unité, puis échappement. */
  function txt(raw) {
    return esc(
      String(raw ?? '')
        .replace(/\u202f/g, '\u00a0')
        .replace(/(\d) (?=\d{3}(?!\d))/g, '$1\u00a0')
        .replace(/(\d) (?=(?:€|%|m²|mois|ans|jours|j|point)(?![\p{L}\d]))/gu, '$1\u00a0')
    );
  }

  /** Intérêts totaux d'un prêt amortissable à mensualités constantes. */
  function totalInterest(principal, annualRatePct, years) {
    const p = num(principal);
    const n = Math.round(num(years) * 12);
    const r = num(annualRatePct) / 100 / 12;
    if (p <= 0 || n <= 0 || r <= 0) return 0;
    const payment = (p * r) / (1 - Math.pow(1 + r, -n));
    return payment * n - p;
  }

  /** Estimation des barèmes : % du montant total emprunté, borné (même règle que le moteur Rust `broker_fees`). */
  function estimateFee(borrowed, baremes) {
    const b = baremes || {};
    if (num(borrowed) <= 0) return 0;
    const pct = b.broker_fee_pct == null ? 1 : Math.max(0, num(b.broker_fee_pct));
    const min = b.broker_fee_min_eur == null ? 1500 : Math.max(0, num(b.broker_fee_min_eur));
    const max = Math.max(min, b.broker_fee_max_eur == null ? 5000 : num(b.broker_fee_max_eur));
    const raw = Math.round(num(borrowed) * pct) / 100;
    return Math.min(max, Math.max(min, raw));
  }

  /**
   * Chiffres du mode courtier pour une enveloppe : honoraires (ceux du moteur en mode courtier, sinon l'estimation
   * qu'il appliquerait), valeur de 0,10 point sur le prêt principal et gain de taux qui rembourse les honoraires.
   */
  function brokerFigures(input) {
    const profile = (input && input.profile) || {};
    const env = (input && input.envelope) || null;
    const baremes = (input && input.baremes) || {};
    const active = Boolean(profile.use_broker);
    const negotiated = Boolean(profile.broker_fees_negotiated);
    const borrowed = env ? num(env.total_borrowed) : 0;
    const mainLoan = env ? Math.max(0, borrowed - num(env.ptz_amount) - num(env.action_logement_amount)) : 0;
    const rate = num(profile.lbp_nominal_rate_pct);
    const years = num(profile.target_duration_years) || 25;
    let fee;
    if (active && env && num(env.broker_fees) > 0) fee = num(env.broker_fees);
    else if (negotiated) fee = borrowed > 0 ? Math.max(0, num(profile.broker_fees_eur)) : 0;
    else fee = estimateFee(borrowed, baremes);
    const saving10bp = rate > 0.1 ? totalInterest(mainLoan, rate, years) - totalInterest(mainLoan, rate - 0.1, years) : 0;
    // Arrondi au centième supérieur : en dessous, les honoraires ne sont pas remboursés.
    const breakEvenPts = saving10bp > 0 && fee > 0 ? Math.ceil((fee / saving10bp) * 0.1 * 100 - 1e-9) / 100 : null;
    const min = baremes.broker_fee_min_eur == null ? 1500 : num(baremes.broker_fee_min_eur);
    return {
      active,
      negotiated,
      fee,
      feeSource: negotiated ? 'mandat' : 'estimation',
      feeRule: `${fmtPct(baremes.broker_fee_pct == null ? 1 : baremes.broker_fee_pct)} du montant total emprunté, minimum ${fmtEur(min)}, maximum ${fmtEur(Math.max(min, baremes.broker_fee_max_eur == null ? 5000 : num(baremes.broker_fee_max_eur)))}`,
      borrowed,
      mainLoan,
      rate,
      years,
      saving10bp,
      breakEvenPts,
      envelopeTitle: env ? String(env.title || '') : '',
    };
  }

  /* ------------------------------------------------------------------ guide */

  function buildBrokerGuide(input) {
    const f = brokerFigures(input);
    const bankName = (input && input.bankName) || 'La Banque Postale';
    let feeLine;
    if (f.fee > 0) {
      feeLine = f.negotiated
        ? `Honoraires de votre mandat : ${fmtEur(f.fee)}.`
        : `Honoraires estimés : ${fmtEur(f.fee)} (${f.feeRule}). C’est une estimation prudente tirée des repères publics, pas un tarif : remplacez-la par le montant de votre mandat dans le profil (onglet Crédit).`;
    } else if (f.borrowed <= 0) {
      feeLine = 'Aucun prêt dans le plan affiché : pas d’honoraires de courtier.';
    } else if (f.negotiated) {
      feeLine = `Honoraires de votre mandat : ${fmtEur(0)}. Vérifiez ce montant dans le profil (onglet Crédit) : un courtier qui ne vous facture rien est payé par les banques, et doit vous dire par écrit combien (article R519-26 du Code monétaire et financier).`;
    } else {
      feeLine = `Honoraires estimés : ${fmtEur(0)} (${f.feeRule}). Vérifiez l’estimation dans l’onglet Barèmes, ou saisissez le montant de votre mandat dans le profil.`;
    }
    const valueLines = [];
    if (f.fee > 0 && f.saving10bp > 0) {
      valueLines.push(
        `Sur votre prêt principal (${fmtEur(f.mainLoan)} sur ${f.years} ans à ${fmtPct(f.rate)}), chaque 0,10 point de taux vaut ${fmtEur(f.saving10bp)} d’intérêts sur toute la durée.`,
        `Les honoraires (${fmtEur(f.fee)}) sont donc remboursés si le courtier obtient au moins ${fmtPts(f.breakEvenPts)} de taux de moins que ${bankName}, à conditions égales, ou l’équivalent en frais de dossier supprimés, en garantie moins chère ou en assurance déléguée acceptée.`,
        'Ce seuil vaut si vous gardez le prêt jusqu’au bout. Si vous revendez plus tôt, le gain de taux s’accumule moins longtemps alors que les honoraires sont payés en entier dès le départ : le comparateur de l’onglet Banques fait le calcul exact à votre durée de détention, une fois les honoraires saisis dans l’offre du courtier.'
      );
    } else if (f.fee > 0) {
      valueLines.push('Renseignez votre taux nominal dans le profil pour calculer le gain de taux qui rembourse les honoraires.');
    }
    valueLines.push(
      'Ce qui ne se chiffre pas : le temps gagné (un seul dossier au lieu de cinq), l’accès à des banques que vous n’auriez pas sollicitées, et la défense d’un dossier à plusieurs prêts (PTZ, Action Logement, achat sur plan) devant des banques qui ne le comprennent pas toutes.'
    );

    return {
      checkedOn: CHECKED_ON,
      figures: f,
      feeLine,
      sections: [
        {
          id: 'quoi',
          title: 'Ce qu’est un courtier en crédit, légalement',
          paragraphs: [
            'Le courtier en crédit immobilier est un intermédiaire en opérations de banque et en services de paiement (IOBSP) : il met en rapport un emprunteur et des banques, contre une rémunération. Il doit être immatriculé au registre unique des intermédiaires tenu par l’ORIAS, et son activité est contrôlée par l’Autorité de contrôle prudentiel et de résolution (ACPR, adossée à la Banque de France).',
            'Il agit en vertu d’un mandat : vous signez un mandat de courtage (on dit aussi « mandat de recherche de capitaux ») qui l’autorise à présenter votre dossier aux banques, à leur transmettre vos documents et qui fixe sa rémunération. La loi impose que ses frais et sa rémunération soient convenus avec vous par écrit (ou sur un autre support durable) avant qu’il ne commence à travailler sur votre dossier (article R519-26 du Code monétaire et financier) : ne laissez rien commencer sans ce document signé.',
            'Il ne prête pas et ne décide pas : seule une banque peut émettre une offre de prêt, à votre nom. C’est vous qui l’acceptez, au plus tôt le 11e jour après l’avoir reçue (article L313-34 du Code de la consommation), et c’est votre signature qui vous engage, pas celle du courtier.',
          ],
          sources: [SOURCES.bdf, SOURCES.cmfFrais, SOURCES.consoCredit, SOURCES.caisseEpargne],
        },
        {
          id: 'deroulement',
          title: 'Le déroulement avec un courtier, étape par étape',
          paragraphs: [
            'Le courtier ne change pas l’ordre légal de l’achat : budget validé avant la recherche, offre d’achat acceptée, avant-contrat signé, puis seulement la demande de prêt, dont l’avant-contrat est une pièce obligatoire. Il prend en charge la partie « banques » de ce chemin ; le reste vous appartient.',
          ],
          steps: [
            ['Avant la recherche : votre banque d’abord (semaines 1 à 4)', 'Vous obtenez vous-même l’accord de principe de votre banque : il fixe votre budget et l’objectif que le courtier devra battre. Pendant qu’elle étudie votre dossier, vous interrogez 2 ou 3 courtiers par écrit (questions toutes prêtes dans la feuille de route), vérifiez leur immatriculation à l’ORIAS et comparez leurs réponses.'],
            ['Signature du mandat', 'Vous le signez une fois l’accord de principe de votre banque en main, et seulement quand il dit noir sur blanc : le montant des honoraires et sur quelle base ils sont calculés, à quel moment ils sont dus, l’exclusivité éventuelle, la possibilité de résilier et la durée. Celle-ci doit couvrir votre calendrier jusqu’à l’offre de prêt, puisque le courtier ne dépose rien avant l’avant-contrat : un mandat de 3 mois signé avant la recherche peut expirer avant. Le courtier ne commence pas avant la signature : ses frais doivent être convenus par écrit avant tout travail sur votre dossier.'],
            ['Étude de faisabilité', 'Le courtier calcule votre capacité d’emprunt et peut vous remettre une attestation de faisabilité à joindre à vos offres d’achat. Comme l’attestation d’une banque, elle n’engage aucun prêteur.'],
            ['Recherche et offre d’achat', 'Vous cherchez, visitez et négociez le bien : c’est votre rôle, pas le sien. Joignez à chaque offre une seule attestation, au montant de l’offre plutôt qu’à votre plafond : celle de votre banque, ou celle du courtier si votre banque ne réédite pas la sienne.'],
            ['Avant-contrat signé : dépôt du dossier', 'Dans la semaine, vous lui remettez le dossier complet avec l’avant-contrat. Une demande de prêt adressée à un courtier vaut demande de prêt (Cour de cassation, 12 février 2014) : exigez un accusé de réception daté, c’est votre preuve si la condition suspensive doit jouer.'],
            ['Mise en concurrence', 'Il présente le dossier à plusieurs banques, négocie le taux, les frais de dossier, la garantie, les indemnités de remboursement anticipé et la souplesse (modulation, transfert), puis vous transmet les propositions écrites et sa recommandation. Comptez 2 à 3 semaines.'],
            ['Pendant ce temps, vous', 'Vous déposez vous-même la demande de prêt Action Logement (en ligne, à votre nom) si votre plan en compte un, et vous faites valider l’assurance déléguée (le courtier peut s’en charger s’il est aussi courtier en assurance). Vous déposez aussi votre demande chez votre banque, en direct, si votre mandat vous le permet, et vous donnez au courtier la liste des banques que vous gardez, pour qu’aucune ne reçoive votre dossier deux fois.'],
            ['Choix de la banque et offre de prêt', 'Vous retenez une proposition ; la banque instruit (elle peut redemander des pièces), puis vous adresse l’offre de prêt. Délai de réflexion de 10 jours, acceptation au plus tôt le 11e jour, offre maintenue au moins 30 jours. Vous prévenez le notaire.'],
            ['Signature chez le notaire, puis facture', 'Le jour de l’acte, la banque verse les fonds au notaire. C’est seulement à partir de ce versement que le courtier peut être payé : aucune somme ne peut être exigée avant (article L519-6 du Code monétaire et financier).'],
          ],
          sources: [SOURCES.anilBroker, SOURCES.cmf, SOURCES.cmfFrais, SOURCES.consoCredit],
        },
        {
          id: 'choisir',
          title: 'Choisir son courtier : la grille à remplir',
          paragraphs: [
            'Ne choisissez pas sur un taux « à partir de » publié sur un site : il ne dit rien de votre dossier. Choisissez sur des réponses écrites aux mêmes questions, posées à 2 ou 3 courtiers.',
          ],
          checklist: [
            'Immatriculation ORIAS : numéro et catégorie « courtier en opérations de banque et en services de paiement » (COBSP), vérifiés vous-même sur orias.fr. Sans immatriculation, n’allez pas plus loin.',
            'Banques partenaires : combien, lesquelles en Île-de-France, et votre banque actuelle en fait-elle partie ? Celles qui distribuent le PTZ, celles qui financent l’achat sur plan (VEFA) et le bail réel solidaire (BRS), si votre piste en dépend.',
            'Honoraires : forfait ou pourcentage, et sur quelle base (prêt principal seul, ou montant total avec PTZ et prêt Action Logement). Ils se négocient avant la signature.',
            'Moment où ils sont dus : seulement si un prêt est effectivement versé grâce à lui ? Et si vous obtenez vous-même une offre pendant le mandat, ou si vous refusez une offre conforme qu’il a obtenue ? Ces clauses existent : faites-les préciser avant de signer.',
            'Durée et exclusivité : une durée qui couvre votre calendrier jusqu’à l’offre de prêt (le courtier ne dépose rien avant l’avant-contrat), sans reconduction tacite et résiliable ; plus elle est longue, moins elle doit être exclusive. Gardez le droit de solliciter vous-même votre banque.',
            'Rémunération versée par les banques : il doit vous dire par écrit s’il en perçoit une pour votre prêt, et son montant ou son mode de calcul (article R519-26 du Code monétaire et financier). Elle n’est pas illégale, mais c’est un intérêt à connaître quand il vous recommande une banque.',
            'Assurance emprunteur : est-il aussi courtier en assurance ? Comment est-il alors rémunéré (commission de l’assureur) ?',
            'Suivi : un interlocuteur nommé, des délais annoncés, la transmission de chaque proposition écrite et de chaque refus.',
            'En ligne ou en agence : le courtier en ligne affiche parfois des frais plus bas ; l’agence offre un interlocuteur que vous rencontrez. Le service attendu, lui, est le même.',
          ],
          sources: [SOURCES.orias, SOURCES.cmfFrais, SOURCES.dgccrf, SOURCES.caisseEpargne],
        },
        {
          id: 'services',
          title: 'Les services possibles, et ce qui reste à votre charge',
          table: [
            ['Étude de capacité et attestation de faisabilité', 'Calcule votre budget et vous remet une attestation pour vos offres d’achat.', 'Garder aussi l’accord de principe de votre banque pour comparer.'],
            ['Montage du dossier', 'Vérifie les pièces, présente le dossier aux banques sous son meilleur jour.', 'Fournir des pièces exactes et à jour : c’est vous qui signez la demande.'],
            ['Mise en concurrence et négociation', 'Sollicite plusieurs banques, négocie taux, frais de dossier, garantie, indemnités et souplesse.', 'Exiger chaque proposition écrite et la saisir dans l’onglet Banques avec ses honoraires.'],
            ['Plan avec aides (PTZ, Action Logement)', 'Intègre le PTZ (distribué par la banque) et le prêt Action Logement au plan de financement.', 'Déposer vous-même la demande Action Logement, en ligne et à votre nom.'],
            ['Assurance emprunteur déléguée', 'S’il est aussi courtier en assurance : propose un contrat à garanties équivalentes et le fait valider.', 'Comparer à quotité égale et vérifier l’acceptation écrite avant l’offre.'],
            ['Garantie', 'Compare Crédit Logement, caution du réseau ou hypothèque selon la banque.', 'Vérifier le coût net (part restituée en fin de prêt).'],
            ['Suivi jusqu’à l’offre', 'Relance les banques, fait le lien avec le notaire.', 'Accepter l’offre vous-même au plus tôt le 11e jour et prévenir le notaire.'],
            ['Après l’achat', 'Peut proposer une renégociation, un rachat ou un changement d’assurance (loi Lemoine).', 'Chiffrer tous frais compris avant de signer un nouveau mandat.'],
          ],
          tableHead: ['Service', 'Ce que fait le courtier', 'Ce qui reste à vous'],
          sources: [SOURCES.caisseEpargne],
        },
        {
          id: 'valeur',
          title: 'Ce que ça coûte, ce que ça vaut : vos chiffres',
          paragraphs: [
            feeLine,
            'Les honoraires s’ajoutent au coût de votre projet (comme les frais de notaire) et entrent dans le TAEG des offres : quand le mode courtier est activé dans votre profil, toutes les enveloppes, plans de financement, contrôles d’usure et simulations d’achat sur plan de l’application les incluent déjà.',
            ...valueLines,
          ],
          sources: [SOURCES.spCredit, SOURCES.spTaeg, SOURCES.caisseEpargne],
        },
        {
          id: 'regles',
          title: 'Les règles qui vous protègent',
          checklist: [
            'Rien à payer avant le versement effectif des fonds prêtés (article L519-6 du Code monétaire et financier, règle maintenue par la réforme du crédit entrée en vigueur le 20 novembre 2026). Si un courtier vous demande un acompte ou des « frais de dossier » avant, refusez : la feuille de route contient un courrier prêt à l’emploi.',
            'Seule exception : un service de conseil indépendant peut vous être facturé directement (article L519-6-1). Il n’est indépendant que s’il compare un nombre suffisant de crédits du marché et n’est payé que par vous, jamais par une banque (articles L313-14 et L313-15 du Code de la consommation), et son prix doit vous être indiqué par écrit avant de le commander. Un courtier payé aussi par les banques ne fait pas de conseil indépendant.',
            'Avant qu’il ne commence à travailler sur votre dossier, le courtier doit convenir avec vous, par écrit ou sur un autre support durable, de ses frais et de sa rémunération. Il doit aussi vous dire s’il est payé par la banque pour votre prêt, et combien (ou selon quel calcul), et vous rappeler la règle du versement des fonds (article R519-26 du Code monétaire et financier).',
            'Ses honoraires entrent dans le TAEG de l’offre : le taux d’usure s’applique honoraires compris.',
            'Votre demande déposée auprès du courtier vaut demande de prêt pour la condition suspensive : gardez l’accusé de réception daté.',
            'Une demande de prêt n’est pas un contrat : vous pouvez refuser les propositions et les offres. Lisez seulement, dans le mandat, la clause qui dit quand les honoraires sont dus.',
          ],
          sources: [SOURCES.cmf, SOURCES.cmfConseil, SOURCES.cmfFrais, SOURCES.consoCredit, SOURCES.spTaeg, SOURCES.anilBroker, SOURCES.dgccrf],
        },
        {
          id: 'utile',
          title: 'Quand c’est utile, quand ce n’est pas la peine',
          paragraphs: [
            'Utile : vous manquez de temps pour solliciter plusieurs banques ; votre plan combine plusieurs prêts (PTZ, Action Logement, achat sur plan ou BRS) que toutes les banques ne financent pas ; votre banque est nettement au-dessus du marché ; vous voulez une négociation menée par quelqu’un qui connaît les grilles du moment.',
            'Pas la peine : votre banque s’aligne déjà sur la meilleure offre que vous avez obtenue vous-même ; votre dossier est simple et vous avez le temps de faire deux ou trois demandes. Un courtier n’est pas toujours rentable : la Caisse d’Épargne le rappelle elle-même. Le chiffre ci-dessus vous dit à partir de quel gain il l’est pour vous.',
          ],
          sources: [SOURCES.caisseEpargne],
        },
      ],
      sources: Object.values(SOURCES),
    };
  }

  /* ------------------------------------------------------------------ rendu */

  function sourceLinks(sources) {
    return (sources || [])
      .map((s) =>
        s.url
          ? `<button type="button" class="btn-link-xs" data-broker-link="${esc(s.url)}">${txt(s.label)} ↗</button>`
          : `<span class="rm-muted rm-small">${txt(s.label)}</span>`
      )
      .join(' ');
  }

  function renderSection(s) {
    const paragraphs = (s.paragraphs || []).map((p) => `<p>${txt(p)}</p>`).join('');
    const steps = s.steps
      ? `<ol class="br-steps">${s.steps.map(([t, d]) => `<li><strong>${txt(t)}</strong><span>${txt(d)}</span></li>`).join('')}</ol>`
      : '';
    const checklist = s.checklist ? `<ul class="rm-list br-checklist">${s.checklist.map((c) => `<li>${txt(c)}</li>`).join('')}</ul>` : '';
    const table = s.table
      ? `<div class="rm-table-wrap" role="region" aria-label="${txt(s.title)}"><table class="rm-table br-table">
          <thead><tr>${s.tableHead.map((h) => `<th scope="col">${txt(h)}</th>`).join('')}</tr></thead>
          <tbody>${s.table.map(([a, b, c]) => `<tr><th scope="row">${txt(a)}</th><td>${txt(b)}</td><td>${txt(c)}</td></tr>`).join('')}</tbody>
        </table></div>`
      : '';
    return `<section class="br-section" data-broker-section="${esc(s.id)}">
        <h3>${txt(s.title)}</h3>
        ${paragraphs}${steps}${checklist}${table}
        ${s.sources && s.sources.length ? `<div class="bk-sources">${sourceLinks(s.sources)}</div>` : ''}
      </section>`;
  }

  /**
   * Guide complet. `opts.open` : déplié d'office (mode courtier actif) ; `opts.idPrefix` : préfixe d'identifiant
   * unique par onglet.
   */
  function renderBrokerGuideHtml(guide, opts = {}) {
    const f = guide.figures;
    const status = f.active
      ? `<span class="tag tag-ok">Mode courtier activé</span>`
      : `<span class="tag tag-info">Mode courtier désactivé</span>`;
    const summary = f.active
      ? `Vos budgets incluent ${fmtEur(f.fee)} d’honoraires${f.negotiated ? ' (montant du mandat)' : ' (estimation)'}.${f.breakEvenPts != null ? ` Rentable à partir de ${fmtPts(f.breakEvenPts)} de taux gagné.` : ''}`
      : `Activez-le dans votre profil (onglet Crédit) pour l’intégrer à tous vos calculs.${f.fee > 0 ? ` Coût estimé pour votre plan : ${fmtEur(f.fee)}${f.breakEvenPts != null ? `, rentable à partir de ${fmtPts(f.breakEvenPts)} de taux gagné` : ''}.` : ''}`;
    return `<details class="panel br-guide" data-broker-guide="${esc(opts.idPrefix || 'guide')}" ${opts.open ? 'open' : ''}>
        <summary>
          <span class="br-guide-title">Passer par un courtier : déroulement, choix, services et ce que ça vaut</span>
          ${status}
          <span class="br-guide-summary">${txt(summary)}</span>
        </summary>
        <div class="br-guide-body">
          ${guide.sections.map(renderSection).join('')}
          <p class="rm-muted rm-small">Règles vérifiées le ${esc(guide.checkedOn)} sur les sources citées sous chaque partie. Les montants d’honoraires sont des repères publics, pas un tarif réglementé : seul votre mandat fait foi.</p>
        </div>
      </details>`;
  }

  const api = { buildBrokerGuide, renderBrokerGuideHtml, brokerFigures, estimateFee, SOURCES, CHECKED_ON };
  root.MaxenceBroker = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
