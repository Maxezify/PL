/*
 * Simulateur d'achat sur plan (VEFA) — onglet Finances, section « Achat sur plan ».
 *
 * Le calcul (appels de fonds, déblocages, intérêts intercalaires, assurance, loyers, comparaisons) est fait par le
 * moteur Rust (crates/finance/src/vefa.rs) via /api/vefa, avec le même montage que l'onglet Finances. Ce module :
 *  - affiche le formulaire, les chiffres clés, les leviers, le graphique et le tableau mois par mois ;
 *  - lit les saisies (`readVefaForm`) ;
 *  - rédige les explications détaillées, personnalisées avec les chiffres de la simulation (`explanationChapters`).
 *
 * Règles vérifiées le 03/12/2026 sur service-public.fr (F39743, F2963, F2961, F2956, F2958, F1168, F59) et
 * anil.org (« Acheter sur plan », « Contrat de crédit immobilier »). Testé par scripts/tests/vefa.test.mjs.
 */
(function (root) {
  'use strict';

  const CHECKED_ON = '03/12/2026';

  const SRC = {
    spVefa: {
      label: 'Service-public.fr — Vente en l’état futur d’achèvement (F39743)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F39743',
    },
    spReservation: {
      label: 'Service-public.fr — Contrat de réservation en VEFA (F2963)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2963',
    },
    spActe: {
      label: 'Service-public.fr — Acte de vente en VEFA (F2961)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2961',
    },
    spLivraison: {
      label: 'Service-public.fr — Livraison d’un logement en VEFA (F2956)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2956',
    },
    spGaranties: {
      label: 'Service-public.fr — Garanties après la réception des travaux (F2958)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2958',
    },
    spPreavis: {
      label: 'Service-public.fr — Préavis du locataire (F1168)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F1168',
    },
    spTaxeFonciere: {
      label: 'Service-public.fr — Taxe foncière (F59)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F59',
    },
    spCredit: {
      label: 'Service-public.fr — Crédit immobilier (F16123)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F16123',
    },
    spZonesTendues: {
      label: 'Service-public.fr — Simulateur : zone tendue et délai de préavis',
      url: 'https://www.service-public.gouv.fr/simulateur/calcul/zones-tendues',
    },
    spDeclarationH2: {
      label: 'Service-public.fr — Déclaration d’un appartement neuf ou acheté sur plan (R1253)',
      url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/R1253',
    },
    anilPlan: {
      label: 'ANIL — Acheter sur plan',
      url: 'https://www.anil.org/votre-besoin/acheter/types-dachat/achat-sur-plan/',
    },
    hcsf: {
      label: 'Haut Conseil de stabilité financière — Mesure relative à l’octroi de crédits immobiliers',
      url: 'https://www.economie.gouv.fr/hcsf/mesures/mesure-relative-loctroi-de-credits-immobiliers',
    },
    anilCredit: {
      label: 'ANIL — Contrat de crédit immobilier',
      url: 'https://www.anil.org/votre-besoin/acheter/financement/contrat-de-credit-immobilier/',
    },
    lbpEtapes: {
      label: 'La Banque Postale — Obtenir un prêt immobilier en 6 étapes (versement des fonds)',
      url: 'https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/guide-immobilier/etapes.html',
    },
    lbpPtz: {
      label: 'La Banque Postale — Le prêt à taux zéro (PTZ)',
      url: 'https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-a-taux-zero-ptz.html',
    },
    bofipTaxeFonciere: {
      label: 'BOFiP — Taxe foncière : durée et portée de l’exonération de 2 ans (BOI-IF-TFB-10-60-20)',
      url: 'https://bofip.impots.gouv.fr/bofip/5137-PGP.html/identifiant=BOI-IF-TFB-10-60-20-20211220',
    },
    cch: { label: 'Code de la construction et de l’habitation, art. R261-14 et R261-28', url: null },
  };

  const STAGES = [
    ['not_started', 'Chantier pas encore aux fondations'],
    ['foundations', 'Fondations achevées'],
    ['hors_d_eau', 'Immeuble hors d’eau (toiture posée)'],
  ];
  const ORDERS = [
    ['apport_then_prorata', 'Apport d’abord, puis les prêts ensemble'],
    ['apport_then_aided_loans', 'Apport, puis PTZ et Action Logement, puis prêt principal'],
    ['loans_first', 'Prêts d’abord, apport en dernier'],
  ];
  const DEFERRALS = [
    ['partial', 'Différé partiel : je paie les intérêts chaque mois'],
    ['total', 'Différé total : intérêts ajoutés au capital'],
  ];
  const INSURANCE_BASES = [
    ['total_borrowed', 'Sur tout le capital emprunté (prudent)'],
    ['disbursed', 'Sur les sommes débloquées seulement'],
  ];

  /** Séries du graphique, dans l'ordre fixe de la palette (couleurs : variables CSS --vf-s1 à --vf-s5). */
  const SERIES = [
    { key: 'rent', label: 'Loyer', color: 'var(--vf-s1)' },
    { key: 'interest_paid', label: 'Intérêts intercalaires', color: 'var(--vf-s2)' },
    { key: 'insurance', label: 'Assurance emprunteur', color: 'var(--vf-s3)' },
    { key: 'loan_payment', label: 'Mensualité du crédit', color: 'var(--vf-s4)' },
    { key: 'owner_charges', label: 'Charges de propriétaire', color: 'var(--vf-s5)' },
  ];

  const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const MONTHS_LONG = [
    'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
  ];

  /* ------------------------------------------------------------------ utilitaires */

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function esc(raw) {
    return String(raw ?? '')
      .replace(/ /g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Texte affiché : échappé, espaces insécables dans les milliers et avant les unités. */
  function txt(raw) {
    return esc(
      String(raw ?? '')
        .replace(/ /g, ' ')
        .replace(/(\d) (?=\d{3}(?!\d))/g, '$1 ')
        .replace(/(\d) (?=(?:€|%|m²|mois|ans|jours|j)(?![\p{L}\d]))/gu, '$1 ')
    );
  }

  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/[  ]/g, ' ');
  }

  function fmtEur(v) {
    return `${frNum(Math.round(num(v)))} €`;
  }

  function fmtPct(v, digits = 2) {
    const n = num(v);
    const d = Number.isInteger(n) ? 0 : digits;
    return `${frNum(n, { minimumFractionDigits: d, maximumFractionDigits: d })} %`;
  }

  /** « 2027-04 » → « avril 2027 » (ou « avr. 27 » en court). */
  function monthLabel(ym, short = false) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return String(ym || '');
    const idx = Number(m[2]) - 1;
    if (idx < 0 || idx > 11) return String(ym);
    return short ? `${MONTHS_SHORT[idx]} ${m[1].slice(2)}` : `${MONTHS_LONG[idx]} ${m[1]}`;
  }

  function monthIndex(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
  }

  function plural(n, one, many) {
    return `${n} ${Math.abs(n) >= 2 ? many : one}`;
  }

  /** Lit un nombre saisi à la française (« 3,15 », « 250 000 », « 1 500,50 € ») ; null si vide ou invalide. */
  function parseDecimalInput(raw) {
    const s = String(raw ?? '')
      .replace(/[\s  €%]/g, '')
      .replace(',', '.');
    if (s === '') return null;
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
  }

  function options(list, current) {
    return list
      .map(([v, label]) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(label)}</option>`)
      .join('');
  }

  function sourceLinks(keys) {
    return (keys || [])
      .map((k) => SRC[k])
      .filter(Boolean)
      .map((s) =>
        s.url
          ? `<button type="button" class="btn-link-xs" data-vf-link="${esc(s.url)}">${esc(s.label)} ↗</button>`
          : `<span class="bk-source-text">${esc(s.label)}</span>`
      )
      .join('');
  }

  /* ------------------------------------------------------------------ explications personnalisées */

  /**
   * Chapitres d'explication, chiffrés avec la simulation en cours. Chaque chapitre : titre, paragraphes, liste
   * éventuelle, sources. Les règles citées sont celles des pages officielles listées en sources.
   */
  function explanationChapters(sim, settings) {
    const s = sim && sim.available ? sim : null;
    const set = settings || {};
    const rows = s ? s.rows || [] : [];
    const chantier = rows.filter((r) => r.phase === 'chantier' || r.phase === 'livraison');
    const firstPaid = chantier.find((r) => num(r.interest_paid) + num(r.insurance) > 0);
    const gap =
      monthIndex(set.acte_month) !== null && monthIndex(set.reservation_month) !== null
        ? monthIndex(set.acte_month) - monthIndex(set.reservation_month)
        : null;
    const waitMonths =
      s && monthIndex(s.delivery_month_effective) !== null && monthIndex(set.acte_month) !== null
        ? monthIndex(s.delivery_month_effective) - monthIndex(set.acte_month)
        : null;
    const total = s ? num(s.total_interest_paid) + num(s.total_interest_capitalized) : 0;

    return [
      {
        id: 'principe',
        title: 'Acheter sur plan : vous payez au rythme du chantier',
        paragraphs: [
          'En VEFA (vente en l’état futur d’achèvement), vous achetez un logement qui n’est pas encore construit. Le prix est fixé à la signature de l’acte chez le notaire, mais vous ne le payez pas en une fois : le promoteur vous adresse des appels de fonds à chaque étape du chantier, et la banque lui verse alors la part correspondante de vos prêts.',
          'La loi plafonne ce que le promoteur peut vous demander, en cumul, à chaque étape (article R261-14 du Code de la construction et de l’habitation) :',
        ],
        bullets: [
          '35 % du prix quand les fondations sont achevées ;',
          '70 % quand l’immeuble est mis hors d’eau (gros œuvre et toiture terminés) ;',
          '95 % à l’achèvement de l’immeuble ;',
          'les 5 % restants à la livraison, avec la remise des clés. Si vous émettez des réserves sur la conformité du logement, vous pouvez consigner ce solde (le déposer à la Caisse des dépôts ou chez le notaire) au lieu de le verser au promoteur.',
        ],
        after: [
          'Entre ces paliers, le contrat peut prévoir des étapes intermédiaires (hors d’air, cloisons…), toujours sous ces plafonds. Chaque programme a son propre échéancier, écrit dans le contrat de réservation : c’est lui qu’il faut saisir ci-dessus dès que vous l’avez.',
          'Le promoteur doit aussi vous fournir une garantie financière d’achèvement : s’il fait défaut, l’immeuble est quand même terminé. Cette garantie prend fin à l’achèvement de l’immeuble.',
        ],
        sources: ['spVefa', 'anilPlan', 'cch'],
      },
      {
        id: 'depot',
        title: 'Le dépôt de garantie : 5 % au plus, sur un compte à votre nom',
        paragraphs: [
          'À la signature du contrat de réservation, le promoteur peut demander un dépôt de garantie. Son plafond dépend du délai prévu jusqu’à l’acte de vente : 5 % du prix si l’acte est signé dans l’année, 2 % s’il l’est entre 1 et 2 ans, et aucun dépôt au-delà de 2 ans (article R261-28).',
          'Ce dépôt n’est jamais remis au promoteur : il est bloqué sur un compte spécial ouvert à votre nom, à la banque ou chez le notaire. À l’acte, il est imputé sur le prix ; dans la simulation, il couvre le premier appel de fonds.',
          'Il vous est rendu sans retenue, dans les 3 mois de votre demande (lettre recommandée avec avis de réception au promoteur et au dépositaire du dépôt), dans les cas prévus par la loi :',
        ],
        bullets: [
          'la vente n’est pas conclue du fait du promoteur dans le délai prévu au contrat de réservation ;',
          'le prix de vente dépasse de plus de 5 % le prix prévisionnel révisé, même si la hausse vient d’une modification ou d’une amélioration de l’immeuble ;',
          'le prêt prévu au contrat de réservation est refusé par la banque ;',
          'un ou plusieurs équipements annoncés au contrat ne sont pas réalisés ;',
          'le logement présente, dans sa consistance ou dans la qualité des ouvrages, une réduction de valeur de plus de 10 %.',
        ],
        after: [
          'Vous pouvez aussi vous rétracter sans motif ni frais pendant 10 jours, à compter du lendemain de la première présentation de la lettre recommandée qui vous notifie le contrat de réservation (ou de sa remise en main propre). Le projet d’acte de vente doit ensuite vous être notifié au moins un mois avant la signature : faites-le relire par votre notaire pendant ce délai.',
          s
            ? `Dans votre simulation : ${gap !== null ? plural(gap, 'mois', 'mois') : '?'} entre la réservation et l’acte, soit un plafond de ${fmtPct(s.deposit_cap_pct)} ; dépôt simulé de ${fmtEur(s.deposit_amount)}.`
            : '',
        ].filter(Boolean),
        sources: ['spReservation', 'spActe', 'anilPlan', 'cch'],
      },
      {
        id: 'intercalaires',
        title: 'Rembourser le crédit pendant le chantier ? Non : seulement des intérêts',
        paragraphs: [
          'C’est la question clé. Si vous signez l’acte début 2027 pour une livraison au 3e trimestre 2028, vous ne remboursez pas votre crédit pendant le chantier : le remboursement du capital (l’amortissement) commence après la livraison, une fois tous les fonds versés.',
          'En revanche, dès que la banque verse une première somme au promoteur, elle vous facture des intérêts sur les sommes déjà versées : ce sont les intérêts intercalaires. Ils sont dus dès le premier déblocage et s’arrêtent quand le remboursement commence. S’y ajoute l’assurance emprunteur. Selon le contrat, elle est calculée sur tout le capital emprunté ou sur les seules sommes débloquées : le simulateur retient par prudence tout le capital dès le premier déblocage, réglage modifiable ci-dessus.',
          'Leur montant grossit à chaque appel de fonds : faible au début, il atteint son maximum juste avant la livraison, quand 95 % du prix ont été versés. Ces intérêts ne remboursent aucun capital : ils s’ajoutent au coût de l’achat. La période pendant laquelle ils courent s’appelle le préfinancement. L’offre de prêt peut lui fixer une durée maximale : si le chantier la dépasse, le remboursement peut commencer avant la remise des clés. Faites préciser cette durée par écrit.',
          'La norme du Haut Conseil de stabilité financière limite un crédit immobilier à 25 ans de remboursement, plus 2 ans de différé au plus quand l’entrée dans le logement suit l’octroi du crédit, comme en achat sur plan : 27 ans au total. Avec un prêt de 25 ans, un préfinancement de plus de 2 ans dépasse cette limite, et la banque ne peut l’accorder que sur sa marge de dérogation. Le simulateur vous prévient dans ce cas.',
          'Attention en comparant les offres : service-public.fr précise que les intérêts intercalaires ne sont pas pris en compte dans le calcul du TAEG. Le coût affiché par l’offre ne les contient donc pas ; ce simulateur les chiffre à part.',
          s && firstPaid
            ? `Dans votre simulation : premier déblocage en ${monthLabel(s.first_disbursement_month)}, ${plural(num(s.prefinancing_months), 'mois', 'mois')} de préfinancement. Intérêts et assurance : ${fmtEur(num(firstPaid.interest_paid) + num(firstPaid.interest_capitalized) + num(firstPaid.insurance))} le premier mois, jusqu’à ${fmtEur(s.peak_monthly_interest_and_insurance)} par mois avant la livraison ; au total ${fmtEur(total)} d’intérêts et ${fmtEur(s.total_insurance)} d’assurance.`
            : '',
        ].filter(Boolean),
        sources: ['anilCredit', 'spCredit', 'spLivraison', 'hcsf'],
      },
      {
        id: 'differe',
        title: 'Différé partiel ou différé total',
        paragraphs: ['L’offre de prêt peut prévoir un différé d’amortissement pendant le chantier, de deux façons :'],
        bullets: [
          'Différé partiel : vous payez chaque mois les intérêts intercalaires et l’assurance. C’est la moins chère des deux.',
          'Différé total : vous ne payez que l’assurance ; les intérêts sont ajoutés au capital (« capitalisés »). Ils produisent à leur tour des intérêts, et vous les remboursez ensuite avec le reste du prêt, pendant toute sa durée.',
        ],
        after: [
          s
            ? `Dans votre simulation, le différé total coûterait ${fmtEur(s.extra_cost_of_total_deferral)} de plus au total (somme des paiements, sans actualisation)${num(s.extra_monthly_from_capitalization) > 0 ? ` et ajoute ${fmtEur(s.extra_monthly_from_capitalization)} à chaque mensualité après la livraison` : ''}. Il ne se justifie que si le cumul du loyer et des intérêts pendant le chantier dépasse vraiment votre budget.`
            : 'Le différé total ne se justifie que si le cumul du loyer et des intérêts pendant le chantier dépasse vraiment votre budget.',
        ],
        sources: ['anilCredit'],
      },
      {
        id: 'apport',
        title: 'L’apport peut-il réduire ces intérêts ? Oui',
        paragraphs: [
          'Oui, et c’est le levier le plus simple. Tant que votre apport paie les appels de fonds, la banque ne débloque rien : elle ne facture donc pas d’intérêts sur ces sommes (et, dans la simulation, l’assurance ne démarre qu’au premier déblocage). Utiliser l’apport en premier, après les frais de notaire, de garantie et de dossier payés à l’acte, retarde le premier déblocage des prêts.',
          s
            ? `Dans votre simulation, payer les appels avec l’apport avant les prêts plutôt qu’après fait économiser ${fmtEur(s.savings_from_apport_first)} d’intérêts et d’assurance.`
            : '',
          s && (num(s.ptz_amount) > 0 || num(s.al_amount) > 0)
            ? `Le PTZ ne porte pas d’intérêts, et le prêt Action Logement est à ${fmtPct(s.al_rate_pct)} : s’ils sont versés avant le prêt principal (${fmtPct(s.main_rate_pct)}), les intérêts intercalaires baissent encore, de ${fmtEur(s.savings_from_aided_loans_first)} dans votre simulation.`
            : 'Le PTZ ne porte pas d’intérêts : s’il est versé avant le prêt principal, les intérêts intercalaires baissent encore.',
          'L’ordre de déblocage dépend de la banque et des règles de chaque prêt : demandez-le à votre conseiller et vérifiez qu’il est écrit dans l’offre de prêt. La Banque Postale conseille elle-même de « débloquer votre apport personnel en priorité ». Pour un achat sur plan, elle verse au notaire les fonds nécessaires à la signature, puis le reste au promoteur au fur et à mesure de l’avancement des travaux.',
          'Limite : l’apport ne supprime pas le loyer, premier coût de l’attente, et ne doit pas entamer votre épargne de précaution. Gardez de quoi payer quelques mois de loyer et d’intérêts en cas de retard.',
        ].filter(Boolean),
        sources: ['anilCredit', 'lbpEtapes', 'lbpPtz'],
      },
      {
        id: 'loyer',
        title: 'Le loyer jusqu’aux clés : le vrai coût de l’attente',
        paragraphs: [
          'Tant que vous n’avez pas les clés, vous restez locataire. Par rapport à un achat dans l’ancien, où l’on emménage le jour de l’acte, chaque mois de chantier coûte un loyer de plus.',
          s
            ? `Comparez avec les intérêts : dans votre simulation, ${fmtEur(s.total_rent)} de loyers${waitMonths !== null ? ` sur ${plural(waitMonths, 'mois', 'mois')}` : ''}, contre ${fmtEur(total)} d’intérêts et ${fmtEur(s.total_insurance)} d’assurance.`
            : '',
          'Pour ne pas payer deux logements trop longtemps, donnez congé au bon moment. En zone tendue (c’est le cas de l’agglomération parisienne ; vérifiez votre commune avec le simulateur de service-public.fr), le préavis d’un logement loué vide est d’un mois, à condition d’indiquer dans la lettre de congé l’adresse du logement et le fait que vous bénéficiez de ce préavis réduit ; sinon il est de 3 mois. Il court à partir de la réception de la lettre par le propriétaire, et le loyer reste dû jusqu’à sa fin, sauf si un nouveau locataire entre plus tôt.',
          'Attendez que le promoteur confirme la date de livraison par écrit : un congé donné trop tôt vous laisserait sans logement si le chantier prend du retard.',
        ].filter(Boolean),
        sources: ['spPreavis', 'spZonesTendues'],
      },
      {
        id: 'retard',
        title: 'Si la livraison prend du retard',
        paragraphs: [
          s
            ? `Un retard de livraison est un risque à prévoir. Chaque mois coûte un loyer, plus les intérêts et l’assurance sur presque tout le capital : ${fmtEur(s.cost_per_month_of_delay)} par mois dans votre simulation. Testez le champ « Retard simulé » pour voir l’effet sur votre budget.`
            : 'Un retard de livraison est un risque à prévoir. Chaque mois coûte un loyer, plus les intérêts et l’assurance sur presque tout le capital.',
          'Il est courant que le contrat prévoie des causes légitimes de report (intempéries, grèves, faillite d’une entreprise, force majeure…), qui décalent la date sans indemnité. En dehors de ces causes, des pénalités de retard ne sont dues d’office que si le contrat comporte une clause pénale : lisez-la avant de signer.',
          'Vous pouvez aussi demander réparation de votre préjudice. Service-public.fr cite notamment les frais de relogement (loyers ou charges d’un autre logement), le garde-meubles, les intérêts intercalaires du prêt et les cotisations d’assurance payées inutilement pendant le retard. Gardez tous les justificatifs : quittances de loyer et relevés de prêt. Tant que le logement n’est pas livré, vous pouvez refuser de payer le solde du prix (« exception d’inexécution »), mais avec prudence : si le contrat prévoit une clause résolutoire pour défaut de paiement, faites-vous conseiller par un avocat. Si le retard est suffisamment grave, la vente peut être annulée (résolution), en application du contrat ou par décision du juge ; l’aide d’un avocat est alors nécessaire.',

          'Vérifiez enfin la durée maximale de préfinancement de l’offre de prêt : elle doit couvrir la date de livraison, avec une marge pour un retard.',
        ],
        sources: ['spLivraison'],
      },
      {
        id: 'livraison',
        title: 'À la livraison : réserves, solde et garanties',
        paragraphs: [
          'La livraison se fait lors d’une visite avec le promoteur. Notez sur le procès-verbal tous les défauts visibles et les écarts avec la notice descriptive : ce sont les réserves. Si elles portent sur la conformité, vous pouvez consigner le solde de 5 % jusqu’à leur levée, au lieu de le verser.',
          'Les défauts apparents que vous découvrez après la visite doivent être signalés au promoteur par lettre recommandée avec avis de réception dans le mois qui suit la livraison. S’ils ne sont pas réparés, vous devez agir en justice contre le vendeur dans l’année qui suit l’expiration de ce mois, soit 13 mois après la prise de possession (ou 1 an après la réception des travaux, si celle-ci est plus tardive).',
          'Les garanties de construction courent à partir de la réception des travaux, signée entre le promoteur et les entreprises (distincte de votre livraison) : parfait achèvement pendant 1 an, bon fonctionnement des équipements pendant 2 ans, garantie décennale pendant 10 ans pour les dommages graves. La garantie d’isolation phonique, elle, court à partir de votre prise de possession.',
          'Côté budget, les charges de copropriété et l’assurance habitation commencent à la livraison. La taxe foncière d’un logement neuf est exonérée pendant 2 ans à partir du 1er janvier qui suit l’achèvement ; la commune peut la limiter (à 40 % de la base imposable au minimum) et l’intercommunalité peut supprimer celle de sa part (renseignez-vous en mairie). Pour l’obtenir, c’est à vous, propriétaire, de déclarer le logement (modèle H2 pour un appartement) sur votre espace Finances publiques, rubrique « Biens immobiliers », au plus tard 90 jours après l’achèvement. Déclaré en retard, le logement n’est exonéré que pour la période restant à courir après le 31 décembre de l’année qui suit la déclaration : vous perdez une partie, voire la totalité, des 2 ans. Par prudence, le simulateur ne déduit pas cette exonération.',
        ],
        sources: ['spLivraison', 'anilPlan', 'spGaranties', 'spTaxeFonciere', 'spDeclarationH2', 'bofipTaxeFonciere'],
      },
      {
        id: 'limites',
        title: 'Ce que calcule le simulateur, et ses limites',
        paragraphs: [],
        bullets: [
          'Les prêts, les frais et la mensualité sont ceux de l’onglet Finances pour le prix saisi : même montage La Banque Postale, même PTZ, même prêt Action Logement, même assurance.',
          'Le calcul est mensuel : chaque déblocage porte intérêt dès le début de son mois. La banque calcule au jour près, à partir de chaque versement réel : vos intérêts seront un peu plus bas.',
          'Sans échéancier saisi, les dates des appels sont estimées à partir des paliers légaux répartis sur la durée du chantier. Le vrai échéancier figure dans votre contrat de réservation.',
          'Un retard simulé décale l’achèvement et la livraison ; les appels précédents restent à leur date (hypothèse prudente).',
          'Les frais de notaire, de garantie et de dossier (et, en mode courtier, les honoraires du courtier, dus au versement des fonds) sont payés à l’acte par l’apport en priorité, quel que soit l’ordre de déblocage choisi.',
          'Les montants ne sont pas actualisés : un euro payé dans 10 ans compte comme un euro payé aujourd’hui.',
          'Les règles de La Banque Postale pendant le chantier (durée maximale de préfinancement, différé total possible ou non, base de l’assurance) ne figurent pas sur son site (pages crédit immobilier, PTZ et assurance emprunteur consultées le 03/12/2026), et les modalités de versement du prêt Action Logement n’ont pas pu être vérifiées : le simulateur les rend réglables ou les traite comme le prêt principal. Faites-les préciser par écrit avant de signer l’offre.',
        ],
        sources: [],
      },
    ];
  }

  /* ------------------------------------------------------------------ formulaire */

  function renderCallsEditor(settings) {
    const calls = settings.calls || [];
    const items = calls
      .map(
        (c, i) => `<div class="vf-call" data-vf-call="${i}">
          <input type="text" class="vf-call-label" id="vf-call-${i}-label" maxlength="80" data-vf-call-field="label" value="${esc(c.label)}" aria-label="Étape de l’appel ${i + 1}" />
          <div class="vf-call-line">
            <input type="month" id="vf-call-${i}-month" data-vf-call-field="month" value="${esc(c.month)}" aria-label="Mois de l’appel ${i + 1}" />
            <span class="vf-call-pct"><input type="text" inputmode="decimal" id="vf-call-${i}-pct" data-vf-call-field="cumulative_pct" value="${esc(frNum(c.cumulative_pct, { maximumFractionDigits: 2 }))}" aria-label="Cumul en % du prix, appel ${i + 1}" /><span aria-hidden="true">%</span></span>
            <button type="button" class="btn-link-xs" id="vf-call-${i}-remove" data-vf-remove-call="${i}" aria-label="Supprimer l’appel ${i + 1}">Supprimer</button>
          </div>
        </div>`
      )
      .join('');
    return `<div class="vf-calls">
      ${items}
      <button type="button" class="btn btn-secondary btn-sm" id="vf-add-call" data-vf-add-call ${calls.length >= 15 ? 'disabled' : ''}>Ajouter un appel</button>
      <p class="rm-muted rm-small">Saisissez les pourcentages cumulés de votre contrat de réservation (ex. 35, 70, 95, 100). Au plus 95 % avant la dernière ligne, qui doit être la livraison à 100 %.</p>
    </div>`;
  }

  /**
   * Champs remplacés par une information recueillie dans la feuille de route (prix, TVA et dates du lot) : en
   * lecture seule ici, avec la source. Le serveur les impose de toute façon (`apply_to_vefa`).
   */
  function lockAttrs(resp, field, kind) {
    const lock = (resp.locks || []).find((l) => l && l.field === field);
    if (!lock) return { attrs: '', note: '', cls: '' };
    const facts = root.MaxenceRoadmap && root.MaxenceRoadmap.facts;
    const def = facts ? facts.FACTS.find((f) => f.id === lock.fact) : null;
    const noteId = `vf-lock-${field}`;
    const attrs = `${kind === 'check' ? 'disabled' : 'readonly'} aria-describedby="${esc(noteId)}" data-vf-locked="${esc(lock.fact)}"`;
    const note = `<small class="collected-lock-note" id="${esc(noteId)}"><span class="collected-badge">Reçu</span> Repris de la feuille de route${def ? ` (${esc(def.label)})` : ''} : modifiable seulement là-bas. <button type="button" class="btn-link-xs" data-rm-goto-fact="${esc(lock.fact)}">Voir l’étape →</button></small>`;
    return { attrs, note, cls: ' is-collected' };
  }

  function renderForm(resp) {
    const st = resp.settings || {};
    const sim = resp.simulation || {};
    const L = {
      price: lockAttrs(resp, 'price'),
      reduced_vat: lockAttrs(resp, 'reduced_vat', 'check'),
      reservation_month: lockAttrs(resp, 'reservation_month'),
      acte_month: lockAttrs(resp, 'acte_month'),
      delivery_month: lockAttrs(resp, 'delivery_month'),
    };
    const priceVal = num(st.price) > 0 ? frNum(st.price) : '';
    const rentVal = st.rent_override === null || st.rent_override === undefined ? '' : frNum(st.rent_override, { maximumFractionDigits: 2 });
    return `<form class="vf-form" id="vf-form" novalidate>
      <fieldset>
        <legend>Le logement</legend>
        <div class="field${L.price.cls}"><label class="vf-label" for="vf-price">Prix TTC, parking compris (€)</label>
          <input type="text" inputmode="decimal" id="vf-price" data-vf-field="price" value="${esc(priceVal)}" placeholder="${esc(frNum(resp.default_price))} (maximum de votre enveloppe)" ${L.price.attrs} />
          ${L.price.note}
        </div>
        <div class="vf-check-wrap${L.reduced_vat.cls}"><label class="vf-check"><input type="checkbox" id="vf-reduced-vat" data-vf-field="reduced_vat" ${st.reduced_vat ? 'checked' : ''} ${L.reduced_vat.attrs} /> TVA à 5,5 % (programme en quartier prioritaire ou proche, sous plafonds de ressources)</label>${L.reduced_vat.note}</div>
      </fieldset>
      <fieldset>
        <legend>Le calendrier</legend>
        <div class="vf-dates">
          <div class="field vf-inline${L.reservation_month.cls}"><label class="vf-label" for="vf-resa">Contrat de réservation</label><input type="month" id="vf-resa" data-vf-field="reservation_month" value="${esc(st.reservation_month)}" ${L.reservation_month.attrs} />${L.reservation_month.note}</div>
          <div class="field vf-inline${L.acte_month.cls}"><label class="vf-label" for="vf-acte">Acte chez le notaire</label><input type="month" id="vf-acte" data-vf-field="acte_month" value="${esc(st.acte_month)}" ${L.acte_month.attrs} />${L.acte_month.note}</div>
          <div class="field vf-inline${L.delivery_month.cls}"><label class="vf-label" for="vf-delivery">Livraison prévue au contrat</label><input type="month" id="vf-delivery" data-vf-field="delivery_month" value="${esc(st.delivery_month)}" ${L.delivery_month.attrs} />${L.delivery_month.note}</div>
        </div>
        <label class="field"><span>Avancement du chantier à l’acte</span><select id="vf-stage" data-vf-field="stage_at_signing">${options(STAGES, st.stage_at_signing)}</select></label>
        <label class="field vf-inline"><span>Retard de livraison simulé (mois)</span><input type="number" min="0" max="24" step="1" id="vf-delay" data-vf-field="delay_months" value="${esc(num(st.delay_months))}" /></label>
      </fieldset>
      <fieldset>
        <legend>Le dépôt et l’échéancier</legend>
        <label class="field"><span>Dépôt de garantie (% du prix, plafond légal ${esc(fmtPct(sim.deposit_cap_pct ?? 5))} ici)</span>
          <input type="text" inputmode="decimal" id="vf-deposit" data-vf-field="deposit_pct" value="${esc(frNum(st.deposit_pct, { maximumFractionDigits: 2 }))}" />
        </label>
        <label class="vf-check"><input type="checkbox" id="vf-custom" data-vf-field="custom_schedule" ${st.custom_schedule ? 'checked' : ''} /> Saisir l’échéancier de mon contrat de réservation</label>
        ${st.custom_schedule ? renderCallsEditor(st) : ''}
      </fieldset>
      <fieldset>
        <legend>Le prêt pendant le chantier</legend>
        <label class="field"><span>Ordre de paiement des appels de fonds</span><select id="vf-order" data-vf-field="disbursement_order">${options(ORDERS, st.disbursement_order)}</select></label>
        <label class="field"><span>Intérêts pendant le chantier</span><select id="vf-deferral" data-vf-field="deferral">${options(DEFERRALS, st.deferral)}</select></label>
        <label class="field"><span>Assurance emprunteur pendant le chantier</span><select id="vf-insurance" data-vf-field="insurance_base">${options(INSURANCE_BASES, st.insurance_base)}</select></label>
        <label class="field"><span>Durée maximale de préfinancement de l’offre (mois)</span><input type="number" min="6" max="60" step="1" id="vf-maxpref" data-vf-field="max_prefinancing_months" value="${esc(num(st.max_prefinancing_months))}" /></label>
      </fieldset>
      <fieldset>
        <legend>Votre location actuelle</legend>
        <div class="vf-grid-2">
          <label class="field"><span>Loyer pendant le chantier (€ / mois)</span><input type="text" inputmode="decimal" id="vf-rent" data-vf-field="rent_override" value="${esc(rentVal)}" placeholder="${esc(frNum(sim.rent_monthly))} (loyer du profil)" /></label>
          <label class="field"><span>Mois de loyer après les clés (préavis)</span><select id="vf-overlap" data-vf-field="rent_overlap_months">${[0, 1, 2, 3]
            .map((n) => `<option value="${n}"${num(st.rent_overlap_months) === n ? ' selected' : ''}>${n}</option>`)
            .join('')}</select></label>
        </div>
      </fieldset>
      <p class="rm-muted rm-small">Enregistrement automatique à chaque modification. Prêts, frais et mensualité : ceux de l’onglet Finances pour ce prix.</p>
    </form>`;
  }

  /**
   * Lit le formulaire et renvoie les réglages à envoyer à /api/vefa. `prev` fournit les valeurs non affichées
   * (échéancier conservé quand l'éditeur est replié). Lève une erreur lisible si un nombre est illisible.
   */
  function readVefaForm(rootEl, prev) {
    const get = (field) => rootEl.querySelector(`[data-vf-field="${field}"]`);
    const val = (field) => {
      const el = get(field);
      return el ? el.value : '';
    };
    const checked = (field) => {
      const el = get(field);
      return !!(el && el.checked);
    };
    const decimal = (field, label, allowEmpty) => {
      const raw = val(field);
      const n = parseDecimalInput(raw);
      if (n === null) {
        if (allowEmpty && String(raw).trim() === '') return null;
        throw new Error(`${label} : nombre illisible (« ${raw} »).`);
      }
      return n;
    };
    const int = (field, label, min, max) => {
      const n = parseDecimalInput(val(field));
      if (n === null || !Number.isInteger(n)) throw new Error(`${label} : nombre entier attendu.`);
      if (n < min || n > max) throw new Error(`${label} : entre ${min} et ${max} mois.`);
      return n;
    };

    const out = Object.assign({}, prev || {});
    delete out.updated_at;
    const price = decimal('price', 'Prix', true);
    out.price = price === null ? 0 : price;
    out.reduced_vat = checked('reduced_vat');
    out.reservation_month = val('reservation_month');
    out.acte_month = val('acte_month');
    out.delivery_month = val('delivery_month');
    out.stage_at_signing = val('stage_at_signing') || 'not_started';
    out.delay_months = int('delay_months', 'Retard simulé', 0, 24);
    out.deposit_pct = decimal('deposit_pct', 'Dépôt de garantie', false);
    out.custom_schedule = checked('custom_schedule');
    out.disbursement_order = val('disbursement_order') || 'apport_then_prorata';
    out.deferral = val('deferral') || 'partial';
    out.insurance_base = val('insurance_base') || 'total_borrowed';
    out.max_prefinancing_months = int('max_prefinancing_months', 'Durée maximale de préfinancement', 6, 60);
    out.rent_overlap_months = int('rent_overlap_months', 'Mois de loyer après les clés', 0, 3);
    out.rent_override = decimal('rent_override', 'Loyer', true);

    const callRows = rootEl.querySelectorAll('[data-vf-call]');
    if (callRows.length) {
      out.calls = Array.from(callRows).map((row, i) => {
        const f = (name) => row.querySelector(`[data-vf-call-field="${name}"]`);
        const pct = parseDecimalInput(f('cumulative_pct') ? f('cumulative_pct').value : '');
        if (pct === null) throw new Error(`Appel n° ${i + 1} : pourcentage cumulé illisible.`);
        return {
          label: f('label') ? f('label').value.trim() : '',
          month: f('month') ? f('month').value : '',
          cumulative_pct: pct,
        };
      });
    } else if (!Array.isArray(out.calls)) {
      out.calls = [];
    }
    return out;
  }

  /** Échéancier de départ pour l'éditeur : celui de la simulation (échéancier type), sans le retard simulé. */
  function startingCalls(resp) {
    const sim = (resp && resp.simulation) || {};
    const delay = num(resp && resp.settings && resp.settings.delay_months);
    return (sim.calls || []).map((c) => {
      let month = c.month;
      if (delay > 0 && num(c.cumulative_pct) >= 95) {
        const idx = monthIndex(c.month);
        if (idx !== null) {
          const back = idx - delay;
          month = `${Math.floor(back / 12)}-${String((back % 12) + 1).padStart(2, '0')}`;
        }
      }
      return { label: c.label, month, cumulative_pct: num(c.cumulative_pct) };
    });
  }

  /* ------------------------------------------------------------------ résultats */

  function stat(label, value, sub, cls = '') {
    return `<div class="vf-stat ${cls}"><div class="vf-stat-label">${txt(label)}</div><div class="vf-stat-value">${txt(value)}</div><div class="vf-stat-sub">${txt(sub)}</div></div>`;
  }

  const PEAK_PARTS = [
    ['rent', 'loyer'],
    ['interest_paid', 'intérêts'],
    ['insurance', 'assurance'],
    ['loan_payment', 'crédit'],
    ['owner_charges', 'charges'],
  ];

  /** Mois et composition du mois le plus lourd, tel que daté par le serveur (de l'acte à la fin de la simulation). */
  function peakMonthDetail(sim) {
    const peak = (sim.rows || []).find((r) => r.month === sim.peak_month);
    if (!peak || num(peak.monthly_outflow) <= 0) return '';
    const parts = PEAK_PARTS.filter(([k]) => num(peak[k]) > 0).map(([k, l]) => `${l} ${fmtEur(peak[k])}`);
    const when = monthLabel(peak.month);
    return `${when.charAt(0).toUpperCase()}${when.slice(1)} : ${parts.join(' + ')}`;
  }

  function renderSummary(sim) {
    const interest = num(sim.total_interest_paid) + num(sim.total_interest_capitalized);
    const after = num(sim.monthly_payment_after_delivery) + num(sim.owner_charges_monthly);
    const peakDetail = peakMonthDetail(sim);
    return `<div class="vf-stats">
      ${stat(
        'Coût de l’attente jusqu’aux clés',
        fmtEur(sim.construction_cost),
        `Loyers ${fmtEur(sim.total_rent)} + intérêts ${fmtEur(interest)}${num(sim.total_interest_capitalized) > 0 ? ' (capitalisés)' : ''} + assurance ${fmtEur(sim.total_insurance)}`,
        'vf-stat-main'
      )}
      ${stat(
        'Mois le plus lourd',
        `${fmtEur(sim.peak_monthly_with_rent)} / mois`,
        `${peakDetail || `Intérêts et assurance payés au plus haut : ${fmtEur(sim.peak_monthly_interest_and_insurance)} / mois`}${num(sim.monthly_net_income) > 0 ? ` · revenus nets ${fmtEur(sim.monthly_net_income)}` : ''}`
      )}
      ${stat(
        'Chaque mois après les clés',
        `${fmtEur(after)} / mois`,
        `Crédit ${fmtEur(sim.monthly_payment_after_delivery)} (assurance comprise) + charges ${fmtEur(sim.owner_charges_monthly)}`
      )}
      ${stat(
        'Préfinancement',
        plural(num(sim.prefinancing_months), 'mois', 'mois'),
        sim.first_disbursement_month
          ? `Du premier déblocage (${monthLabel(sim.first_disbursement_month)}) à la livraison (${monthLabel(sim.delivery_month_effective)})`
          : 'Aucun déblocage de prêt'
      )}
    </div>`;
  }

  function renderLevers(sim) {
    const items = [
      {
        title: 'Chaque mois de retard',
        value: `+${fmtEur(sim.cost_per_month_of_delay)}`,
        text: 'Un loyer de plus, et les intérêts et l’assurance sur presque tout le capital.',
      },
      {
        title: 'Payer les appels avec l’apport d’abord',
        value: `−${fmtEur(sim.savings_from_apport_first)}`,
        text: 'Économie d’intérêts et d’assurance par rapport à des prêts débloqués avant l’apport.',
      },
    ];
    if (num(sim.ptz_amount) > 0 || num(sim.al_amount) > 0) {
      items.push({
        title: 'PTZ et Action Logement avant le prêt principal',
        value: `−${fmtEur(sim.savings_from_aided_loans_first)}`,
        text: 'Économie si les prêts aidés (0 % et 1 %) sont versés avant le prêt principal, apport d’abord.',
      });
    }
    items.push({
      title: 'Différé total au lieu de partiel',
      value: `+${fmtEur(sim.extra_cost_of_total_deferral)}`,
      text: 'Surcoût total : les intérêts capitalisés sont remboursés, avec intérêts, sur toute la durée du prêt.',
    });
    return `<div class="vf-levers">${items
      .map(
        (it) => `<div class="vf-lever"><div class="vf-lever-value">${txt(it.value)}</div><div class="vf-lever-title">${txt(it.title)}</div><p>${txt(it.text)}</p></div>`
      )
      .join('')}</div>`;
  }

  function renderFinancing(sim) {
    const parts = [
      `Prix ${fmtEur(sim.price)}`,
      `frais de notaire ${fmtEur(sim.notary_fees)}`,
      `garantie ${fmtEur(sim.guarantee_fees)}`,
      `dossier ${fmtEur(sim.dossier_fees)}`,
      ...(num(sim.broker_fees) > 0 ? [`honoraires de courtier ${fmtEur(sim.broker_fees)} (payés au versement des fonds)`] : []),
      `apport ${fmtEur(sim.apport_used)} (dépôt compris)`,
      `prêt principal ${fmtEur(sim.main_loan_amount)} à ${fmtPct(sim.main_rate_pct)}`,
    ];
    if (num(sim.ptz_amount) > 0) parts.push(`PTZ ${fmtEur(sim.ptz_amount)} à 0 %`);
    if (num(sim.al_amount) > 0) parts.push(`Action Logement ${fmtEur(sim.al_amount)} à ${fmtPct(sim.al_rate_pct)}`);
    parts.push(`assurance ${fmtPct(sim.insurance_rate_pct)} par an`);
    parts.push(`loyer ${fmtEur(sim.rent_monthly)} / mois`);
    return `<p class="vf-financing">${txt(parts.join(' · '))}</p>`;
  }

  /** Graphique en barres empilées : sorties d'argent mensuelles de l'acte à la fin de la simulation. */
  function renderChart(sim, acteMonth) {
    const acteIdx = monthIndex(acteMonth);
    const rows = (sim.rows || []).filter((r) => acteIdx === null || monthIndex(r.month) >= acteIdx);
    if (!rows.length) return '';
    const W = 760;
    const H = 260;
    const padL = 56;
    const padR = 8;
    const padT = 12;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const max = Math.max(1, ...rows.map((r) => SERIES.reduce((a, s) => a + num(r[s.key]), 0)));
    const stepCandidates = [100, 200, 250, 500, 1000, 2000, 2500, 5000];
    const step = stepCandidates.find((s) => max / s <= 5) || 10000;
    const top = Math.ceil(max / step) * step;
    const y = (v) => padT + innerH - (v / top) * innerH;
    const slot = innerW / rows.length;
    const barW = Math.max(3, Math.min(28, slot * 0.72));
    const gap = 2;

    let grid = '';
    for (let v = 0; v <= top + 0.001; v += step) {
      grid += `<line x1="${padL}" x2="${W - padR}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="vf-grid-line" />`;
      grid += `<text x="${padL - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" class="vf-axis-text">${esc(frNum(v))} €</text>`;
    }

    const labelEvery = Math.max(1, Math.ceil(rows.length / 10));
    let bars = '';
    let xLabels = '';
    rows.forEach((r, i) => {
      const cx = padL + slot * i + slot / 2;
      const x = cx - barW / 2;
      let acc = 0;
      const segs = SERIES.map((s) => ({ s, v: num(r[s.key]) })).filter((p) => p.v > 0);
      segs.forEach((p, j) => {
        const y0 = y(acc);
        const y1 = y(acc + p.v);
        acc += p.v;
        const isTop = j === segs.length - 1;
        const h = Math.max(0, y0 - y1 - (isTop ? 0 : gap));
        if (h <= 0) return;
        const yTop = y1 + (isTop ? 0 : gap);
        if (isTop && h > 4) {
          const rr = Math.min(4, barW / 2);
          bars += `<path d="M${x.toFixed(1)},${(yTop + h).toFixed(1)} V${(yTop + rr).toFixed(1)} Q${x.toFixed(1)},${yTop.toFixed(1)} ${(x + rr).toFixed(1)},${yTop.toFixed(1)} H${(x + barW - rr).toFixed(1)} Q${(x + barW).toFixed(1)},${yTop.toFixed(1)} ${(x + barW).toFixed(1)},${(yTop + rr).toFixed(1)} V${(yTop + h).toFixed(1)} Z" style="fill:${p.s.color}" />`;
        } else {
          bars += `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" style="fill:${p.s.color}" />`;
        }
      });
      const marker = r.phase === 'livraison' ? 'Clés' : monthIndex(r.month) === acteIdx ? 'Acte' : '';
      if (marker) {
        bars += `<line x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${padT}" y2="${padT + innerH}" class="vf-marker-line" />`;
        bars += `<text x="${(cx + 4).toFixed(1)}" y="${padT + 10}" class="vf-marker-text">${esc(marker)}</text>`;
      }
      if (i % labelEvery === 0) {
        xLabels += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="vf-axis-text">${esc(monthLabel(r.month, true))}</text>`;
      }
      // Zone de survol : toute la colonne (plus large que la barre)
      bars += `<rect x="${(padL + slot * i).toFixed(1)}" y="${padT}" width="${slot.toFixed(1)}" height="${innerH}" class="vf-hit" data-vf-month="${i}" tabindex="0" role="img" aria-label="${esc(monthLabel(r.month))} : ${esc(fmtEur(r.monthly_outflow))}" />`;
    });

    const legend = SERIES.map(
      (s) => `<span class="vf-legend-item"><span class="vf-legend-swatch" style="background:${s.color}"></span>${esc(s.label)}</span>`
    ).join('');

    return `<figure class="vf-chart" data-vf-chart>
      <figcaption>Ce qui sort de votre compte chaque mois, de l’acte aux premières mensualités</figcaption>
      <div class="vf-legend">${legend}</div>
      <div class="vf-chart-box">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sorties d’argent mensuelles : loyer, intérêts intercalaires, assurance, mensualité et charges">
          ${grid}${bars}${xLabels}
          <line x1="${padL}" x2="${W - padR}" y1="${(padT + innerH).toFixed(1)}" y2="${(padT + innerH).toFixed(1)}" class="vf-axis-line" />
        </svg>
        <div class="vf-tooltip" hidden></div>
      </div>
    </figure>`;
  }

  /** Remplit l'infobulle du mois `i` (textContent uniquement). */
  function fillTooltip(tooltipEl, row) {
    tooltipEl.textContent = '';
    const doc = tooltipEl.ownerDocument;
    const head = doc.createElement('div');
    head.className = 'vf-tt-head';
    head.textContent = `${monthLabel(row.month)} · ${fmtEur(row.monthly_outflow)}`;
    tooltipEl.appendChild(head);
    SERIES.forEach((s) => {
      const v = num(row[s.key]);
      if (v <= 0) return;
      const line = doc.createElement('div');
      line.className = 'vf-tt-row';
      const key = doc.createElement('span');
      key.className = 'vf-tt-key';
      key.style.background = s.color;
      const value = doc.createElement('strong');
      value.textContent = fmtEur(v);
      const label = doc.createElement('span');
      label.textContent = s.label;
      line.append(key, value, label);
      tooltipEl.appendChild(line);
    });
  }

  /** Branche l'infobulle du graphique (survol et focus clavier). */
  function bindChart(rootEl, sim, acteMonth) {
    const fig = rootEl.querySelector('[data-vf-chart]');
    if (!fig) return;
    const acteIdx = monthIndex(acteMonth);
    const rows = (sim.rows || []).filter((r) => acteIdx === null || monthIndex(r.month) >= acteIdx);
    const tip = fig.querySelector('.vf-tooltip');
    const box = fig.querySelector('.vf-chart-box');
    const show = (target) => {
      const i = Number(target.dataset.vfMonth);
      if (!rows[i]) return;
      fillTooltip(tip, rows[i]);
      tip.hidden = false;
      const b = box.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      const left = Math.min(Math.max(0, t.left - b.left + t.width / 2 - tip.offsetWidth / 2), b.width - tip.offsetWidth);
      tip.style.left = `${left}px`;
      tip.style.top = '0px';
      fig.querySelectorAll('.vf-hit.is-active').forEach((el) => el.classList.remove('is-active'));
      target.classList.add('is-active');
    };
    const hide = () => {
      tip.hidden = true;
      fig.querySelectorAll('.vf-hit.is-active').forEach((el) => el.classList.remove('is-active'));
    };
    fig.querySelectorAll('.vf-hit').forEach((el) => {
      el.addEventListener('pointerenter', () => show(el));
      el.addEventListener('focus', () => show(el));
      el.addEventListener('blur', hide);
    });
    box.addEventListener('pointerleave', hide);
  }

  function renderTable(sim) {
    const cell = (v) => (num(v) ? fmtEur(v) : '—');
    const disb = (r) => num(r.disbursed_main) + num(r.disbursed_ptz) + num(r.disbursed_al);
    const phase = { reservation: 'Réservation', chantier: 'Chantier', livraison: 'Livraison', remboursement: 'Remboursement' };
    const body = (sim.rows || [])
      .map((r) => {
        const main = `<tr class="vf-row vf-phase-${esc(r.phase)}">
          <th scope="row">${esc(monthLabel(r.month))}<span class="vf-phase">${esc(phase[r.phase] || r.phase)}</span></th>
          <td>${cell(r.called)}</td><td>${cell(r.from_savings)}</td><td>${cell(disb(r))}</td>
          <td>${cell(num(r.interest_paid) + num(r.interest_capitalized))}${num(r.interest_capitalized) > 0 ? '<span class="vf-cap">capitalisés</span>' : ''}</td>
          <td>${cell(r.insurance)}</td><td>${cell(r.rent)}</td><td>${cell(r.loan_payment)}</td><td>${cell(r.owner_charges)}</td>
          <td class="vf-total">${cell(r.monthly_outflow)}</td>
        </tr>`;
        const events = (r.events || []).length
          ? `<tr class="vf-ev-row"><td colspan="10"><ul>${r.events.map((e) => `<li>${txt(e)}</li>`).join('')}</ul></td></tr>`
          : '';
        return main + events;
      })
      .join('');
    return `<details class="vf-table-details" data-vf-details="table">
      <summary>Tableau mois par mois (${esc(String((sim.rows || []).length))} mois, avec chaque évènement)</summary>
      <div class="vf-table-wrap">
        <table class="vf-table">
          <thead><tr>
            <th scope="col">Mois</th><th scope="col">Appelé par le promoteur</th><th scope="col">Payé sur l’épargne</th><th scope="col">Prêts débloqués</th>
            <th scope="col">Intérêts</th><th scope="col">Assurance</th><th scope="col">Loyer</th><th scope="col">Mensualité</th><th scope="col">Charges</th><th scope="col">Sortie du mois</th>
          </tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <p class="rm-muted rm-small">« Sortie du mois » = loyer + intérêts payés + assurance + mensualité + charges : ce qui sort de vos revenus. L’apport et le dépôt de garantie viennent de votre épargne et n’y figurent pas.</p>
    </details>`;
  }

  function renderExplanations(sim, settings, detailsState) {
    const chapters = explanationChapters(sim, settings);
    const isOpen = (id, dflt) => {
      if (detailsState && detailsState.has(`x-${id}`)) return detailsState.get(`x-${id}`);
      return dflt;
    };
    return `<section class="vf-explain" id="vefa-explications">
      <h3>Comprendre l’achat sur plan, étape par étape</h3>
      <p class="rm-muted rm-small">Règles vérifiées le ${esc(CHECKED_ON)} sur service-public.fr et anil.org (liens sous chaque chapitre). Les chiffres « dans votre simulation » se mettent à jour avec vos réglages.</p>
      ${chapters
        .map((c, i) => {
          const list = (c.bullets || []).length ? `<ul>${c.bullets.map((b) => `<li>${txt(b)}</li>`).join('')}</ul>` : '';
          const after = (c.after || []).map((p) => `<p>${txt(p)}</p>`).join('');
          return `<details class="vf-chapter" data-vf-details="x-${esc(c.id)}" ${isOpen(c.id, i < 3) ? 'open' : ''}>
            <summary>${txt(c.title)}</summary>
            ${(c.paragraphs || []).map((p) => `<p>${txt(p)}</p>`).join('')}
            ${list}${after}
            ${(c.sources || []).length ? `<div class="bk-sources">${sourceLinks(c.sources)}</div>` : ''}
          </details>`;
        })
        .join('')}
    </section>`;
  }

  /** Rendu complet de la section (formulaire, résultats, explications). */
  function renderVefaHtml(resp, opts = {}) {
    const sim = (resp && resp.simulation) || {};
    const settings = (resp && resp.settings) || {};
    const details = opts.detailsState;
    const tableOpen = details && details.has('table') ? details.get('table') : false;
    let results;
    if (!sim.available) {
      results = `<div class="vf-unavailable"><p><strong>Simulation impossible.</strong></p>${(sim.warnings || [])
        .map((w) => `<p>${txt(w)}</p>`)
        .join('')}</div>`;
    } else {
      const warnings = (sim.warnings || []).length
        ? `<ul class="vf-warnings">${sim.warnings.map((w) => `<li>${txt(w)}</li>`).join('')}</ul>`
        : '';
      const notes = (sim.notes || []).length
        ? `<details class="vf-notes" data-vf-details="notes" ${details && details.get('notes') ? 'open' : ''}><summary>Hypothèses et détail du montage (${esc(String(sim.notes.length))})</summary><ul>${sim.notes
            .map((n) => `<li>${txt(n)}</li>`)
            .join('')}</ul></details>`
        : '';
      const table = renderTable(sim).replace(
        '<details class="vf-table-details" data-vf-details="table">',
        `<details class="vf-table-details" data-vf-details="table"${tableOpen ? ' open' : ''}>`
      );
      results = `${renderFinancing(sim)}${renderSummary(sim)}${warnings}
        <h3 class="vf-h3">Les leviers, chiffrés</h3>${renderLevers(sim)}
        ${renderChart(sim, settings.acte_month)}
        ${table}${notes}`;
    }
    return `<div class="vf-layout">
      <div class="vf-side">${renderForm(resp)}<div class="vf-error" id="vf-error" role="alert" hidden></div></div>
      <div class="vf-results">${results}</div>
    </div>
    ${renderExplanations(sim, settings, details)}`;
  }

  const api = {
    renderVefaHtml,
    readVefaForm,
    startingCalls,
    explanationChapters,
    parseDecimalInput,
    monthLabel,
    bindChart,
    fillTooltip,
    SERIES,
    SRC,
    CHECKED_ON,
  };
  root.MaxenceVefa = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
