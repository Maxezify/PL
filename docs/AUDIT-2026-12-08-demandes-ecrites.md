# Audit des demandes écrites (v0.9.2, 08/12/2026)

Cet audit relit les courriers types de la feuille de route ajoutés en v0.9.0 :
- le contenu de chaque courrier, chiffres compris ;
- les règles de droit qu'ils citent ;
- le code qui les produit, les affiche et les enregistre ;
- leur comportement dans un vrai navigateur.

Chaque défaut corrigé est couvert par un test écrit avant la correction et vu en échec.

## 1. Inventaire

Les courriers ont été générés pour 7 profils :
- ancien ;
- neuf (VEFA) ;
- BRS ;
- piste automatique avec négociation ;
- ancien en mode courtier ;
- neuf en mode courtier ;
- neuf sans Action Logement et sans comparaison bancaire.

Selon le profil, la feuille de route compte de 20 à 28 courriers, tirés de 32 modèles. Chaque courrier a été relu en entier : destinataire, canal d'envoi, chiffres repris du profil, passages à compléter.

## 2. Règles de droit relues sur les textes

| Règle | Texte (version en vigueur au 08/12/2026) | Ce que dit le texte | État avant l'audit |
|---|---|---|---|
| Délégation d'assurance avant l'offre | [Code de la consommation, art. L313-30](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000045271935) | Jusqu'à la signature de l'offre, le prêteur ne peut pas refuser un contrat présentant un niveau de garantie équivalent. Tout refus est explicite et donne l'intégralité de ses motifs. | Exact sur le refus. |
| Délai de réponse de 10 jours ouvrés | [art. L313-31](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000045271953) | Le délai court dans deux cas seulement : une demande faite une fois l'offre émise (réponse et offre modifiée sous 10 jours ouvrés), ou un changement d'assurance après la signature (décision sous 10 jours ouvrés, avenant sans frais). Aucun délai n'est fixé pour une demande faite avant l'émission de l'offre. | **Inexact.** Les deux courriers de délégation et deux étapes annonçaient une réponse « sous 10 jours ouvrés » avant l'émission de l'offre. |
| Ni taux, ni conditions, ni frais en échange | [art. L313-32](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000045271944) | Le prêteur ne peut modifier ni le taux (fixe, variable ou révisable) ni les conditions du crédit, y compris l'amortissement, et ne peut pas facturer de frais, y compris d'analyse. La règle vaut aussi lors d'un changement d'assurance. | Exact, mais l'article n'était pas cité. |
| Délai de réflexion sur l'offre de prêt | [art. L313-34](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032433173) | L'offre ne peut être acceptée que 10 jours après sa réception. Elle est acceptée par lettre, le cachet de la poste faisant foi, ou par un autre moyen convenu. | Exact (« le 11e jour »). |
| Condition suspensive de prêt | [art. L313-41](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032433227) et [L313-40](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032433223) | Durée d'au moins un mois à compter de la signature. Les sommes versées sont remboursables si la condition n'est pas réalisée. | Exact (60 jours proposés). |
| Fiche standardisée d'information (assurance) | [art. L313-10](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000035731505) | Remise dès la première simulation. | Exact. |
| FISE | [art. L313-7](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000035731518) et [L313-24](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000035731498) | Remise au plus tard avec l'offre. | Exact. |
| Appels de fonds en VEFA | [CCH, art. R261-14](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041606) | Cumul plafonné à 35 % aux fondations, 70 % hors d'eau et 95 % à l'achèvement. Le solde est payé à la livraison ; il peut être consigné en cas de contestation sur la conformité. | Exact. La consignation est bien réservée aux réserves de conformité. |
| Contenu du contrat de réservation | [CCH, art. R261-25](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041567) et [R261-26](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041562) | Le contrat indique le prix prévisionnel et sa révision, la date de la vente, et les prêts (montant, conditions, prêteur). | Exact. |
| Dépôt de garantie | [CCH, art. R261-28](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041555) et [R261-29](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041552) | 5 % au plus si la vente intervient dans l'année, 2 % dans les deux ans, rien au-delà. Il est versé sur un compte spécial au nom du réservataire, ou chez un notaire. | Exact. |
| Restitution du dépôt | [CCH, art. R261-31](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041546) | Le dépôt est restitué sans retenue notamment si les prêts ne sont pas obtenus ou si leur montant est inférieur de 10 % aux prévisions. | **Absent** du courrier sur la réservation : ajouté. |
| Projet d'acte en VEFA | [CCH, art. R261-30](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039041549) | Le projet d'acte est notifié au moins un mois avant la signature. | Exact. |
| Documents de copropriété | [CCH, art. L721-2](https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006074096/LEGISCTA000028778242/) | Documents remis au plus tard à la signature de la promesse : fiche synthétique, règlement de copropriété et état descriptif de division, procès-verbaux des assemblées générales des trois dernières années, informations financières, carnet d'entretien, diagnostic technique global, plan pluriannuel de travaux. | **Imprécis.** Le courrier disait « annexés à l'avant-contrat », sans citer l'article, et omettait le règlement et l'état descriptif. |
| Rétractation de 10 jours | [CCH, art. L271-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037667917) et [L271-2](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000031012910) | Le délai court du lendemain de la première présentation de la lettre. Aucun versement n'est possible avant son expiration. | Exact (cité par les étapes, pas par les courriers). |
| Prêt accession Action Logement | [actionlogement.fr, « Le prêt accession »](https://www.actionlogement.fr/le-pret-accession) et [sa FAQ](https://www.actionlogement.fr/faq/pret-accession) | Dossier complet au moins 30 jours ouvrés avant la signature chez le notaire, demande uniquement en ligne, prêt accordé « sous réserve de l'accord éventuel de l'employeur ». Aucune page ne liste d'« attestation employeur ». | **Inexact.** Une « attestation employeur » était présentée comme une pièce certaine du dossier, et l'interlocuteur comme une « messagerie de votre espace » dont le site ne parle pas. |

**Non relus cette fois sur le texte de loi :**
- Code civil, art. 1589-1 (une offre d'achat accompagnée d'un versement est nulle) ;
- Code civil, art. 1642-1 et 1648 (défauts apparents en VEFA).

Le sommaire du Code civil sur Légifrance n'a pas pu être parcouru jusqu'à ces articles. La règle des défauts apparents reste appuyée par [service-public.fr F2956](https://www.service-public.gouv.fr/particuliers/vosdroits/F2956) : l'action est possible pendant un an à compter de l'expiration du mois qui suit la prise de possession. La règle de l'article 1589-1 vient de l'audit des banques du 02/12/2026.

## 3. Défauts trouvés dans les courriers

| Courrier | Défaut | Correction |
|---|---|---|
| Délégation d'assurance (banque retenue, nouvelle banque) | Réponse « dans le délai de 10 jours ouvrés » avant l'offre, alors qu'aucun délai légal ne court à ce stade. | Le courrier cite L313-30 (pas de refus d'un contrat équivalent, refus motivé) et L313-32 (ni taux, ni conditions, ni frais). Il ne cite les 10 jours ouvrés de L313-31 que pour une offre déjà émise. Les étapes « Faire valider une assurance déléguée » sont corrigées de la même façon. |
| Changement d'assurance (revue annuelle) | Article L313-32 non cité, frais non mentionnés. | Décision sur papier ou support durable, avenant sous 10 jours ouvrés et sans frais (L313-31), taux et conditions inchangés (L313-32). |
| Accord écrit de la nouvelle banque | En piste ancien avec une piste BRS en parallèle, le courrier demandait de « confirmer la distribution du PTZ prévu au plan », alors que ce plan n'a pas de PTZ. La liste était aussi mal ponctuée. | La ligne n'apparaît que si le plan suivi a un PTZ, et elle cite son montant. Ponctuation corrigée. |
| Demande d'assistance au notaire (neuf, BRS) | « relecture de le contrat de réservation ». | « relecture du contrat de réservation ». |
| Attestation de financement, étude du courtier | « financé par prêt principal de… », « montage avec prêt principal… ». | « financé par un prêt principal de 115 000 €, un PTZ de 60 000 € et un prêt Action Logement de 30 000 €, sur 25 ans ». |
| Demande à une banque concurrente | « Revenus : 0 € nets par mois » quand le revenu du profil est vide ou nul. | Passage à compléter « [revenus nets mensuels] € ». |
| Promoteur, organisme de foncier solidaire | « foyer de 1 personne ». | « foyer d'une personne ». |
| Contrat de réservation | Dernier élément de liste terminé par « ; ». Pas de « hors assurance » pour le taux maximal. Restitution du dépôt absente. | Ponctuation corrigée, « hors assurance » ajouté. Nouvelle ligne : dépôt restitué sans retenue si les prêts ne sont pas obtenus ou sont inférieurs de 10 % (R261-28 à R261-31). |
| Demande de prêt | Avec deux pistes de nature différente (ancien et BRS), le courrier affirmait le type d'avant-contrat de la piste principale. | Passage à compléter « [un compromis de vente / un contrat de réservation] » tant que les deux pistes sont suivies. |
| Documents de copropriété | Voir la règle L721-2 ci-dessus. | Règlement de copropriété et état descriptif ajoutés. Procès-verbaux « des 3 dernières années ». Remise « au plus tard à la signature de l'avant-contrat (article L721-2) ». |
| Action Logement (employeur) | Voir la ligne Action Logement ci-dessus. | Le courrier ne s'utilise que si le dossier en ligne demande une pièce de l'employeur, dont l'intitulé est à recopier. Il rappelle le délai de 30 jours ouvrés. L'étape ne cite plus d'« attestation employeur ». |
| Action Logement (changement de banque) | Destinataire « messagerie de votre espace », canal « e-mail ». | « Rubrique « Suivre mon dossier » de son site, ou votre agence », par formulaire en ligne ou e-mail. |
| Accord de principe | Garantie limitée à « caution Crédit Logement ou hypothèque ». | « Caution d'un organisme (Crédit Logement ou autre) ou hypothèque ». |
| Changement d'assurance, défauts de livraison | La lettre recommandée était présentée sans nuance, alors qu'aucun des textes relus ne l'impose pour ces deux courriers. | « Lettre recommandée avec avis de réception (conseillée : elle prouve la date) ». |

Un test vérifie désormais la ponctuation de chaque liste dans chaque courrier, pour les 3 pistes, avec et sans courtier.

## 4. Code, serveur, sauvegarde

Des appels au serveur réel ont contrôlé ses limites. Le serveur refuse avec un message clair :
- 9 courriers sur une étape ;
- un identifiant en majuscules ;
- un texte non textuel ;
- une marque de sens d'écriture ;
- un caractère de contrôle ;
- une demi-paire UTF-16.

Il accepte 8 000 caractères, emojis compris. La sauvegarde exporte et restaure les courriers modifiés, et les valide à l'import ; un test existant le vérifiait déjà.

Deux défauts ont été trouvés dans l'interface, et reproduits dans Chromium avant correction :

1. **Un caractère invisible collé bloquait tout l'enregistrement.** Les dates copiées sous Windows contiennent souvent la marque U+200E. Une seule, collée dans un courrier ou une note, faisait refuser l'enregistrement par le serveur. Le message « Feuille de route non enregistrée » s'affichait alors, et plus aucune modification n'était enregistrée, case cochée comprise, tant que le caractère restait.
   - **Correction** : le texte est nettoyé avant l'envoi, comme le serveur l'exige. Le nettoyage retire les caractères de contrôle (sauf le saut de ligne et la tabulation), les marques de sens d'écriture et les demi-paires isolées. La longueur est comptée en caractères, sans couper un emoji.
2. **Une ligne vide au début du texte disparaissait au rechargement.** Le navigateur ignore le saut de ligne qui suit immédiatement la balise `<textarea>`. Le texte enregistré et le texte affiché différaient alors.
   - **Correction** : le rendu ajoute toujours ce saut de ligne, dans les courriers comme dans les notes.

## 5. Interface de bout en bout (Chromium, sans aucun site réel)

- Saisie, enregistrement, rechargement et retour à l'exemple : conformes.
- Retaper exactement l'exemple efface la version stockée.
- Le compteur de passages « [à compléter] » se met à jour pendant la frappe.
- Texte piégé (`</textarea><img onerror>`, `<script>`, guillemets) : restitué à l'identique, rien d'exécuté, aucune balise injectée.
- Clavier : de la zone de texte, Tab mène à « Copier le texte » ; le bouton « Revenir à l'exemple » est sauté tant qu'il est inactif.
- Impression : les courriers sont masqués.
- Accessibilité WCAG 2.2 AA (axe-core), thèmes clair et sombre, avec deux courriers ouverts : aucun défaut.
- Aucune erreur JavaScript.

## 6. Limite connue

Quand l'exemple d'un courrier change d'une version à l'autre, une version déjà modifiée par l'utilisateur est conservée telle quelle. C'est voulu, mais une ancienne formulation (par exemple les « 10 jours ouvrés » avant l'offre) peut y rester. « Revenir à l'exemple » permet de repartir du texte corrigé.

## 7. Tests ajoutés

- JavaScript (`scripts/tests/roadmap.test.mjs`), 5 tests :
  - délégation d'assurance sans délai inventé ;
  - grammaire et ponctuation de chaque liste dans chaque courrier ;
  - prêts du seul plan suivi et type d'avant-contrat ;
  - règles exactes (copropriété, réservation, Action Logement, garantie) ;
  - nettoyage de la saisie et saut de ligne initial.
- Navigateur (`scripts/tests/ui.browser.test.mjs`), 1 test : texte collé avec U+200E enregistré, case cochée et note enregistrées ensuite, ligne vide initiale conservée après rechargement.
