/*
 * Comparateur d'offres bancaires — onglet « Comparer les banques ».
 *
 * Le calcul (échéanciers au centime, TAEG, usure, 35 %, indemnités, taux d'équilibre) est fait par le moteur Rust
 * (crates/finance/src/bank_compare.rs) via /api/bank-comparison. Ce module ne fait que :
 *  - afficher le verdict, les offres et le tableau comparatif (`renderBanksHtml`) ;
 *  - lire et normaliser les saisies (`parseDecimalInput`, `readOfferForm`) ;
 *  - proposer des modèles d'offres (`offerTemplates`).
 * Testé par scripts/tests/banks.test.mjs.
 */
(function (root) {
  'use strict';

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

  /** Repères vérifiés le 02/12/2026 (sources affichées dans l'onglet). */
  const KNOWLEDGE = [
    {
      title: 'Les prêts « jeunes » à 0 % des banques concurrentes',
      text: 'Pour les moins de 36 ans éligibles au PTZ : Caisse d’Épargne Île-de-France (Prêt Primo Jeunes, 20 000 € à 0 %, dans la limite de 10 % du financement) et Banque Populaire / CASDEN (PTZ+X Jeunes, jusqu’à 25 000 € à 0 %, dans la limite du montant du PTZ). Offres annoncées jusqu’au 31/12/2026 : demandez si elles sont reconduites en 2027. C’est l’argument le plus fort pour changer de banque.',
      source: 'Caisse d’Épargne Île-de-France, BRED, CASDEN (pages offres 2026)',
    },
    {
      title: 'Ce que La Banque Postale propose aux moins de 36 ans',
      text: 'Taux privilégiés pour les primo-accédants de moins de 36 ans et financement possible jusqu’à 110 % (frais compris) sous conditions (garantie Crédit Logement, endettement sous 33 %). Pas de prêt complémentaire à 0 % publié. À faire confirmer par écrit par votre conseiller.',
      source: 'labanquepostale.fr, Pretto (novembre 2026)',
    },
    {
      title: 'Les taux du marché',
      text: 'Taux moyens des prêts signés en octobre 2026 : 3,54 % sur 20 ans, 3,57 % sur 25 ans (hors assurance). Barèmes de novembre avant négociation : 3,6 à 3,9 %. Les meilleurs dossiers obtiennent environ 0,4 point de moins que la moyenne : une offre concurrente écrite est le levier qui fait bouger un taux.',
      source: 'Observatoire Crédit Logement/CSA, Meilleurtaux, Pretto',
    },
    {
      title: 'La domiciliation des revenus',
      text: 'Une banque peut exiger que vous domiciliiez vos revenus chez elle pendant 10 ans au plus, seulement en échange d’un avantage individualisé écrit dans l’offre (taux réduit, frais offerts). Après ce délai, l’avantage reste acquis jusqu’à la fin du prêt. Les frais de compte imposés entrent dans le TAEG : saisissez le surcoût annuel du nouveau compte.',
      source: 'Code de la consommation, décision du Conseil d’État n° 413226 (2021)',
    },
    {
      title: 'L’assurance ne justifie pas de changer de banque',
      text: 'Contrat de groupe bancaire : environ 0,34 % par an ; délégation pour un emprunteur de 30 ans non-fumeur : environ 0,09 %. La loi Lemoine permet de changer d’assurance à tout moment, quelle que soit la banque : comparez les offres à assurance identique, puis déléguez.',
      source: 'Magnolia.fr (janvier 2026), loi Lemoine',
    },
    {
      title: 'Indemnités de remboursement anticipé',
      text: 'Au plus 6 mois d’intérêts sur le capital remboursé, dans la limite de 3 % du capital restant dû. Aucune indemnité si vous vendez après une mutation professionnelle. Négociez leur suppression en cas de revente : vous revendrez probablement avant la fin du prêt.',
      source: 'Code de la consommation (art. L313-47 et L313-48)',
    },
    {
      title: 'Les frais à ne pas oublier',
      text: 'Frais de dossier : environ 1 900 € en moyenne pour 200 000 € empruntés (mars 2026), négociables. Courtier : environ 1 % du montant, payé seulement après le déblocage des fonds. Tenue de compte : 22,39 € par an en moyenne (Observatoire des tarifs bancaires 2026), mais 200 à 300 € par an de frais au total dans une banque traditionnelle contre 0 à 50 € en ligne. Chaque banque a sa propre caution (Crédit Logement, CEGC, CAMCA…) : demandez le coût et la part restituée.',
      source: 'Meilleurtaux, Banque de France (OTB 2026), Selectra',
    },
    {
      title: 'Changer de banque concrètement',
      text: 'Le service de mobilité bancaire est gratuit : la nouvelle banque transfère vos prélèvements et virements. Vous pouvez aussi garder La Banque Postale pour votre compte et n’ouvrir le nouveau compte que pour le prêt, si l’offre n’exige pas de domiciliation. Les banques en ligne affichent souvent les meilleurs taux mais ne négocient pas.',
      source: 'Loi Macron (mobilité bancaire), Pretto, FrenchWeb',
    },
  ];

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function esc(raw) {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Format français avec une espace insécable classique (l'espace fine U+202F manque dans certaines polices). */
  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/\u202f/g, '\u00a0');
  }

  function fmtEur(v, digits = 0) {
    return `${frNum(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0€`;
  }

  function fmtSignedEur(v) {
    const n = Math.round(num(v));
    if (n === 0) return '0\u00a0€';
    return `${n > 0 ? '+' : '−'}${frNum(Math.abs(n))}\u00a0€`;
  }

  function fmtPct(v) {
    return `${frNum(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0%`;
  }

  /**
   * Lit un nombre saisi à la française (« 3,15 », « 20 000 », « 1 500,50 € ») ; null si vide ou invalide.
   */
  function parseDecimalInput(raw) {
    const s = String(raw ?? '')
      .replace(/[\s  €%]/g, '')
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

  /**
   * Modèles d'offres : chacun part des conditions de l'offre de référence (mêmes durée, assurance, garantie),
   * pour ne changer que ce qui diffère. Les conditions à faire confirmer sont écrites dans les notes.
   */
  function offerTemplates(reference, comparison) {
    const ref = reference || {};
    // Le taux reste à saisir : recopier celui de la référence ferait croire à une offre identique
    const base = {
      bank_name: '',
      is_reference: false,
      nominal_rate_pct: 0,
      duration_years: num(ref.duration_years) || 25,
      insurance_rate_pct: num(ref.insurance_rate_pct),
      insurance_basis: ref.insurance_basis || 'initial_capital',
      dossier_fees_eur: num(ref.dossier_fees_eur),
      guarantee_upfront_eur: num(ref.guarantee_upfront_eur),
      guarantee_refund_eur: num(ref.guarantee_refund_eur),
      broker_fees_eur: 0,
      account_fees_annual_eur: 0,
      domiciliation_years: 0,
      extra_loan_amount_eur: 0,
      extra_loan_rate_pct: 0,
      extra_loan_months: 0,
      ira_waived_on_sale: false,
      offer_date: null,
      notes: '',
    };
    const principal = num(comparison && comparison.principal);
    const ptz = num(comparison && comparison.ptz_amount);
    return [
      {
        key: 'blank',
        label: 'Offre concurrente (à remplir)',
        offer: { ...base, bank_name: 'Nouvelle banque', notes: 'Recopiez chaque valeur de l’offre écrite.' },
      },
      {
        key: 'ce-primo',
        label: 'Caisse d’Épargne IDF — Prêt Primo Jeunes (0 %)',
        offer: {
          ...base,
          bank_name: 'Caisse d’Épargne Île-de-France',
          account_fees_annual_eur: 120,
          domiciliation_years: 10,
          extra_loan_amount_eur: Math.min(20000, Math.round(principal * 0.1)) || 20000,
          extra_loan_rate_pct: 0,
          extra_loan_months: 180,
          notes: 'Prêt Primo Jeunes : moins de 36 ans éligible au PTZ, 20 000 € à 0 % dans la limite de 10 % du financement, offre annoncée jusqu’au 31/12/2026. Par prudence, le modèle compte 10 ans de domiciliation, 120 € de frais de compte par an et 15 ans pour le prêt à 0 % : remplacez par les conditions de l’offre écrite, et saisissez son taux principal.',
        },
      },
      {
        key: 'bp-ptzx',
        label: 'Banque Populaire / CASDEN — PTZ+X Jeunes (0 %)',
        offer: {
          ...base,
          bank_name: 'Banque Populaire / CASDEN',
          account_fees_annual_eur: 120,
          domiciliation_years: 10,
          extra_loan_amount_eur: Math.min(25000, ptz || 25000),
          extra_loan_rate_pct: 0,
          extra_loan_months: 240,
          notes: 'PTZ+X Jeunes : jusqu’à 25 000 € à 0 % dans la limite du montant du PTZ, moins de 36 ans, annoncé jusqu’au 31/12/2026. Par prudence, le modèle compte 10 ans de domiciliation, 120 € de frais de compte par an et 20 ans pour le prêt à 0 % : remplacez par les conditions de l’offre écrite, et saisissez son taux principal.',
        },
      },
      {
        key: 'online',
        label: 'Banque en ligne',
        offer: {
          ...base,
          bank_name: 'Banque en ligne',
          notes: 'Taux souvent bas mais non négociables, critères d’acceptation stricts. Compte et carte généralement gratuits.',
        },
      },
      {
        key: 'broker',
        label: 'Offre obtenue par un courtier',
        offer: {
          ...base,
          bank_name: 'Banque (via courtier)',
          broker_fees_eur: Math.round(principal * 0.01) || 1500,
          notes: 'Honoraires de courtier : environ 1 % du montant, payés seulement après le déblocage des fonds. Saisissez le montant exact du mandat.',
        },
      },
    ];
  }

  const OFFER_FIELDS = [
    ['bank_name', 'text'],
    ['offer_date', 'date'],
    ['nominal_rate_pct', 'number'],
    ['duration_years', 'int'],
    ['insurance_rate_pct', 'number'],
    ['insurance_basis', 'select'],
    ['dossier_fees_eur', 'number'],
    ['guarantee_upfront_eur', 'number'],
    ['guarantee_refund_eur', 'number'],
    ['broker_fees_eur', 'number'],
    ['account_fees_annual_eur', 'number'],
    ['domiciliation_years', 'int'],
    ['extra_loan_amount_eur', 'number'],
    ['extra_loan_rate_pct', 'number'],
    ['extra_loan_months', 'int'],
    ['ira_waived_on_sale', 'checkbox'],
    ['notes', 'text'],
  ];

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
      } else {
        offer[name] = String(raw ?? '');
      }
    }
    return { offer, errors };
  }

  function field(offerId, name, label, value, opts = {}) {
    const id = `bk-${offerId}-${name}`;
    const suffix = opts.suffix ? `<span class="bk-suffix">${esc(opts.suffix)}</span>` : '';
    const hint = opts.hint ? `<small>${esc(opts.hint)}</small>` : '';
    return `<label class="bk-field" for="${esc(id)}"><span>${esc(label)}</span>
      <span class="bk-input-wrap"><input id="${esc(id)}" data-bk-offer="${esc(offerId)}" data-bk-field="${esc(name)}"
        type="text" inputmode="decimal" value="${esc(value)}" autocomplete="off" />${suffix}</span>${hint}</label>`;
  }

  function fmtInput(v) {
    if (v === null || v === undefined || v === '') return '';
    const n = num(v);
    return String(n).replace('.', ',');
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
          <label class="bk-field" for="bk-${esc(id)}-insurance_basis"><span>Calculée sur</span>
            <select id="bk-${esc(id)}-insurance_basis" data-bk-offer="${esc(id)}" data-bk-field="insurance_basis">
              <option value="initial_capital" ${offer.insurance_basis !== 'remaining_capital' ? 'selected' : ''}>le capital initial</option>
              <option value="remaining_capital" ${offer.insurance_basis === 'remaining_capital' ? 'selected' : ''}>le capital restant dû</option>
            </select></label>
          ${field(id, 'dossier_fees_eur', 'Frais de dossier', fmtInput(offer.dossier_fees_eur), { suffix: '€' })}
          ${field(id, 'guarantee_upfront_eur', 'Garantie versée', fmtInput(offer.guarantee_upfront_eur), { suffix: '€' })}
          ${field(id, 'guarantee_refund_eur', 'dont restitué en fin de prêt', fmtInput(offer.guarantee_refund_eur), { suffix: '€' })}
          ${field(id, 'broker_fees_eur', 'Honoraires de courtier', fmtInput(offer.broker_fees_eur), { suffix: '€' })}
          ${field(id, 'account_fees_annual_eur', 'Surcoût du compte', fmtInput(offer.account_fees_annual_eur), { suffix: '€/an', hint: 'par rapport à votre compte actuel' })}
          ${field(id, 'domiciliation_years', 'Domiciliation exigée', fmtInput(offer.domiciliation_years), { suffix: 'ans', hint: '10 ans au plus' })}
          ${field(id, 'extra_loan_amount_eur', 'Prêt complémentaire', fmtInput(offer.extra_loan_amount_eur), { suffix: '€', hint: 'remplace une partie du prêt principal' })}
          ${field(id, 'extra_loan_rate_pct', 'à un taux de', fmtInput(offer.extra_loan_rate_pct), { suffix: '%' })}
          ${field(id, 'extra_loan_months', 'sur', fmtInput(offer.extra_loan_months), { suffix: 'mois' })}
          <label class="bk-field" for="bk-${esc(id)}-offer_date"><span>Date de l’offre</span>
            <input id="bk-${esc(id)}-offer_date" type="date" data-bk-offer="${esc(id)}" data-bk-field="offer_date" value="${esc(offer.offer_date || '')}" /></label>
          <label class="bk-check"><input type="checkbox" data-bk-offer="${esc(id)}" data-bk-field="ira_waived_on_sale" ${offer.ira_waived_on_sale ? 'checked' : ''} />
            Indemnités de remboursement anticipé offertes en cas de vente</label>
        </div>
        <label class="bk-field bk-notes" for="bk-${esc(id)}-notes"><span>Notes</span>
          <textarea id="bk-${esc(id)}-notes" data-bk-offer="${esc(id)}" data-bk-field="notes" rows="2" maxlength="1000">${esc(offer.notes)}</textarea></label>
      </details>
    </article>`;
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
          <div><span>Écart</span><strong class="${num(cmp.market.reference_gap_pts) > 0.15 ? 'bk-ko' : num(cmp.market.reference_gap_pts) < -0.15 ? 'bk-ok' : ''}">${num(cmp.market.reference_gap_pts) > 0 ? '+' : ''}${esc(frNum(cmp.market.reference_gap_pts, { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}\u00a0pt</strong></div>
          <p class="rm-muted rm-small">${esc(cmp.market.source)}. Repère indicatif : seules des offres écrites permettent de décider.</p>
        </div>`
      : '';

    const rows = (cmp.results || [])
      .map((r) => {
        const o = book.offers.find((x) => x.id === r.id) || {};
        if (!r.complete) {
          return `<tr class="is-pending"><th scope="row">${esc(r.bank_name)}${r.is_reference ? ' <small>(référence)</small>' : ''}</th>
            <td colspan="6" class="rm-muted">Taux à saisir</td><td><span class="bk-pending-tag">À compléter</span></td></tr>`;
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
          <td>${status}</td>
        </tr>`;
      })
      .join('');

    const templates = offerTemplates(book.offers.find((o) => o.is_reference) || book.offers[0], cmp)
      .map((t) => `<option value="${esc(t.key)}">${esc(t.label)}</option>`)
      .join('');

    return `
      <section class="bk-verdict ${decision.cls}" aria-live="polite">
        <div class="bk-verdict-tag">${esc(decision.label)}</div>
        <div class="bk-verdict-body">
          <h2>${esc(cmp.recommendation.title)}</h2>
          <ul>${cmp.recommendation.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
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
            <p class="panel-sub">Calcul exact au centime, mois par mois · Écart positif = moins cher que la référence · Seuil pour changer de banque : ${esc(fmtEur(cmp.switch_threshold_eur))}</p>
          </div>
        </div>
        <div class="rm-table-wrap">
          <table class="rm-table bk-table">
            <thead><tr><th scope="col">Banque</th><th scope="col">Taux</th><th scope="col">Mensualité</th><th scope="col">TAEG</th><th scope="col">Coût sur ${esc(String(cmp.horizon_years))} ans</th><th scope="col">Coût total</th><th scope="col">Écart sur ${esc(String(cmp.horizon_years))} ans</th><th scope="col">Statut</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>

      <div class="bk-add">
        <label for="bk-template">Ajouter une offre</label>
        <select id="bk-template">${templates}</select>
        <button type="button" class="btn btn-primary btn-sm" id="bk-add-offer" ${book.offers.length >= 12 ? 'disabled' : ''}>Ajouter</button>
        <span class="rm-muted rm-small">${book.offers.length}/12 offres · enregistrement automatique</span>
      </div>

      <div class="bk-offers">${book.offers.map((o) => renderOffer(o, byId.get(o.id), cmp, opts.detailsState)).join('')}</div>

      <section class="bk-knowledge">
        <h2>Ce qu’il faut savoir avant de changer de banque</h2>
        <div class="rm-bold-grid">${KNOWLEDGE.map(
          (k) => `<article class="rm-bold"><h4>${esc(k.title)}</h4><p>${esc(k.text)}</p><p class="rm-bold-risk">Source : ${esc(k.source)}</p></article>`
        ).join('')}</div>
      </section>`;
  }

  const api = { renderBanksHtml, offerTemplates, readOfferForm, parseDecimalInput, newOfferId, KNOWLEDGE, OFFER_FIELDS };
  root.MaxenceBanks = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
