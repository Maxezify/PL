# Contre-audit Maxence-Immo v0.8.1 — 03/12/2026 : simulateur d'achat sur plan (VEFA)

Sixième passe, consacrée uniquement au simulateur VEFA livré en v0.8.0 (`AUDIT-2026-12-03-vefa-gares.md`). Demande : « un audit ultra complet de cette partie, rigoureux ». Une seconde demande est arrivée en cours d'audit : lever le plus possible de points restés invérifiables (voir « Points auparavant bloqués »).

Périmètre relu :

- **Les règles et les textes** : les 9 chapitres d'explications, les alertes, les libellés et les étapes VEFA de la feuille de route, comparés phrase par phrase aux sources officielles.
- **Le moteur de calcul** : `crates/finance/src/vefa.rs`.
- **L'API et la sauvegarde** : `GET/PUT /api/vefa`, et l'import d'une sauvegarde contenant des réglages VEFA.
- **L'interface** : `ui/vefa.js` et le passage de la feuille de route au simulateur.

**Règle suivie.** Une phrase n'est gardée que si une source la soutient. Une généralité non sourcée (« souvent », « la plus courante », « fréquent ») est retirée, même si elle est probablement vraie. Ce qui n'a pas pu être vérifié est signalé, ici et dans l'application.

## Méthode

| Contrôle | Portée | Résultat |
|---|---|---|
| Tests Rust | 107 tests (3 nouveaux : mois le plus lourd daté, échéancier saisi au-delà du plafond légal à l'acte, mois écrits en toutes lettres dans les messages) | tous verts |
| Tests JavaScript | 59 tests + 6 tests de l'extension. Ajouts : saisies hors bornes, mois le plus lourd après les clés, textes conformes aux sources relues, domaines des liens autorisés par le serveur | tous verts |
| Test aléatoire du moteur | 324 combinaisons via l'API. Varient : avancement à l'acte (3), ordre de paiement (3), différé (2), assiette de l'assurance (2), retard de 0, 1 ou 3 mois, préavis de 0, 1 ou 3 mois. Sont tirés au hasard (graine fixe) : écart entre réservation et acte, durée du chantier, prix, dépôt, loyer. Invariants vérifiés à chaque fois : prix et frais payés exactement ; totaux égaux à la somme des lignes ; dépense mensuelle égale à la somme de ses postes ; appels croissants, 95 % au plus avant le dernier, 100 % à la fin ; livraison décalée du retard ; durée du préfinancement ; total des loyers ; mois le plus lourd | 324 / 324 après correction ; le premier passage, sur 120 combinaisons, avait 19 échecs, tous dus au défaut A1 |
| Recalcul indépendant | Le cas de la question (215 000 €, acte en mars 2027, livraison en septembre 2028), recalculé par un programme écrit séparément, sans reprendre le code de l'application | identique au centime (détail plus bas) |
| Saisies invalides | 29 appels à l'API, dont 21 avec des valeurs fausses : mois inversés ou mal formés, échéancier vide, au-delà de 95 % avant la livraison ou sous 100 % à la fin, appel avant l'acte, libellé invalide, avancement inconnu, dépôt, prix, loyer et durées hors bornes. Les 8 autres sont des cas limites valides : dates vides, échéancier finissant après la livraison prévue, 12 ou 13 mois entre réservation et acte | les 21 sont refusées ; trois messages n'étaient pas en français (défaut A3) et deux mal accordés (défaut A4) ; les cas limites donnent la note attendue |
| Relecture des sources | service-public.fr, ANIL, relues par 5 relecteurs indépendants ; F2956 relue une seconde fois pour le chapitre « retard » | voir « Ce qui a été confirmé » |
| Site de La Banque Postale | 17 pages lues directement : crédit immobilier, achat sur plan, PTZ, prêt Action Logement, assurance emprunteur, FAQ de déblocage des fonds. Son `robots.txt` autorise explicitement les agents d'IA | voir « Points auparavant bloqués » |
| Parcours navigateur (Playwright) | simulateur complet, thème sombre, largeurs 1024 et 1280 px | 0 erreur JavaScript, 0 débordement |
| Analyse statique | `cargo clippy --workspace --all-targets -- -D warnings` et `cargo fmt --check` | 0 avertissement |

## Défauts trouvés et corrigés

### A1 · Moyenne — « Mois le plus lourd » : montant et mois parfois incohérents

**Constat.** La carte prenait son montant dans le plus élevé de deux chiffres : le mois de chantier le plus cher et le mois du préavis. Elle cherchait ensuite le mois correspondant dans tout le tableau. Dans deux situations, le mois affiché ne correspondait pas au montant :

- sans préavis (0 mois de loyer après les clés) ;
- quand la mensualité seule, après les clés, dépassait la dépense des mois de chantier.

Le cas par défaut (octobre 2028, 2 083 €) n'était pas touché.

**Correction.**

- Le serveur calcule lui-même le mois le plus lourd, de l'acte à la fin de la simulation : chantier, préavis et premières mensualités.
- Il renvoie le montant et le mois (le premier qui atteint ce montant). La carte affiche exactement ce mois et sa composition.
- Un test Rust compare le résultat au maximum du tableau, pour toutes les combinaisons de loyer et de préavis. Un test JavaScript vérifie le cas où le pic tombe après les clés.

### A2 · Moyenne — Échéancier saisi : aucun contrôle de l'appel à l'acte

**Constat.** L'échéancier saisi était déjà contrôlé : ordre des appels, 95 % au plus avant le dernier, 100 % au total. Mais rien ne vérifiait sa cohérence avec l'avancement du chantier indiqué à l'acte. Par exemple, un échéancier demandant 50 % à la signature, alors que les fondations ne sont pas achevées, passait sans alerte. La loi limite pourtant les paiements cumulés :

- à 35 % tant que l'immeuble n'est pas hors d'eau ;
- à 70 % tant qu'il n'est pas achevé.

**Correction.** Une alerte s'affiche quand le cumul appelé jusqu'au mois de l'acte dépasse le plafond de l'avancement indiqué. Elle cite l'article R261-14 du Code de la construction et de l'habitation, et invite à vérifier l'échéancier du contrat ou l'avancement saisi.

Vérifié via l'API :

- 50 % à l'acte sans fondations : alerte ;
- 75 % à l'acte hors d'eau : alerte ;
- 35 % à l'acte fondations achevées : pas d'alerte.

Un test Rust couvre ce contrôle.

### A3 · Faible — Saisie hors bornes : message technique en anglais

**Constat.** Un retard négatif ou supérieur à 255 mois, ou un avancement inconnu, renvoyait l'erreur brute du serveur, en anglais (« Failed to deserialize the JSON body… »).

**Correction.** L'interface contrôle les champs entiers avant l'envoi, avec un message en français :

- retard simulé : entre 0 et 24 mois ;
- préfinancement maximal : entre 6 et 60 mois ;
- mois de loyer après les clés : entre 0 et 3 mois.

L'avancement est choisi dans une liste fermée. Le serveur garde son propre contrôle.

### A4 · Faible — Messages d'erreur mal accordés

**Constat.** Deux messages de validation n'étaient pas accordés :

- « La durée maximale de préfinancement (mois) doit être compris… » ;
- « Les mois de loyer après la remise des clés doit être compris… ».

**Correction.** Les libellés deviennent « Le nombre maximal de mois de préfinancement » et « Le nombre de mois de loyer après la remise des clés ».

### A5 · Faible — Explications incomplètes par rapport aux sources

Les textes de v0.8.0 n'étaient pas faux, mais plusieurs omettaient une partie de la règle. Chaque correction reprend la source citée dans le chapitre.

| Sujet | v0.8.0 | v0.8.1 | Source |
|---|---|---|---|
| Restitution du dépôt de garantie | 3 cas cités (« notamment »). L'équipement non réalisé y était présenté comme un exemple de perte de valeur de plus de 10 %, alors que c'est un cas à part. La vente non conclue du fait du promoteur manquait | les 5 cas :<br>• vente non conclue du fait du promoteur ;<br>• prix supérieur de plus de 5 % au prix prévisionnel révisé ;<br>• prêt refusé ;<br>• équipement prévu non réalisé ;<br>• valeur du logement réduite de plus de 10 % | service-public.fr F2963 |
| Rétractation après le contrat de réservation | 10 jours « après la remise du contrat signé » | 10 jours à compter du lendemain de la première présentation de la lettre recommandée (ou de la remise en main propre) | F2963 |
| Défauts apparents | action en justice 13 mois après la prise de possession | ajout de la seconde branche : ou 1 an après la réception des travaux, si elle est plus tardive | F2956, ANIL |
| Garanties de construction | « Ensuite courent les garanties… » : sans point de départ, la phrase laissait croire qu'elles partent de la livraison | elles courent à partir de la réception des travaux, distincte de la livraison ; l'isolation phonique, à partir de la prise de possession | F2958 |
| Taxe foncière | exonération de 2 ans, sans la déclaration qui la conditionne | déclaration H2 dans les 90 jours, faite par l'acheteur en VEFA sur l'espace Finances publiques (« Biens immobiliers ») ; en cas de retard, exonération réduite (voir « Points auparavant bloqués ») | F59, R1253, BOFiP |
| Retard de livraison | préjudices cités : intérêts intercalaires et assurance | ajout des frais de relogement (loyers) et du garde-meubles ; refus de payer le solde tant que le logement n'est pas livré, avec prudence s'il existe une clause résolutoire ; annulation de la vente si le retard est suffisamment grave, avec l'aide d'un avocat | F2956 (vérifiée le 18/09/2026) |
| Intérêts intercalaires et TAEG | non mentionné | les intérêts intercalaires ne sont pas pris en compte dans le TAEG : le coût affiché par l'offre ne les contient pas | F16123 |
| Congé du locataire | 1 mois en zone tendue (« toute la petite couronne »), à préciser dans la lettre | la lettre indique l'adresse et le préavis réduit ; le préavis court à partir de la réception ; le loyer reste dû jusqu'à sa fin, sauf si un nouveau locataire entre avant ; lien vers le simulateur des zones tendues | F1168, simulateur zones tendues |
| Assurance pendant le chantier | « souvent prélevée dès le premier déblocage sur la totalité du capital emprunté » | selon le contrat, sur tout le capital emprunté ou sur les seules sommes débloquées ; le simulateur retient la première, par prudence | aucune source publique ne fixe la règle : elle dépend du contrat |
| Durée de préfinancement | « l'offre de prêt en fixe la durée maximale » | l'offre de prêt peut lui fixer une durée maximale : à faire préciser par écrit | ramené à une possibilité, faute de source qui l'impose |

La feuille de route reprend les mêmes corrections :

- l'étape « taxe foncière » explique la déclaration H2 et l'effet d'un retard ;
- l'étape « livraison » ajoute la branche « réception des travaux » ;
- le détail sur les intérêts intercalaires mentionne le TAEG.

**Hors périmètre, corrigé au passage.** La même règle de rétractation (CCH art. L271-1) apparaissait ailleurs avec un point de départ imprécis :

- l'étape « conditions suspensives » de l'achat dans l'ancien : « à compter du lendemain de la remise de l'acte signé » ;
- l'introduction de la phase « Avant-contrat » : « après sa remise ».

Les deux textes sont alignés sur service-public.fr F2965 : à compter du lendemain de la première présentation de la lettre recommandée, ou de la remise en main propre. Dans la même introduction, « en pratique 45 à 60 jours » devient un conseil (« prévoyez plutôt 45 à 60 jours »), le minimum légal restant d'un mois.

### A6 · Faible — Généralités non sourcées

**Constat.** Plusieurs phrases affirmaient une pratique qu'aucune source consultée ne confirmait :

- « les contrats prévoient souvent des étapes intermédiaires » ;
- « le différé partiel, la formule la plus courante » ;
- « un retard de quelques mois est fréquent » ;
- « la zone tendue, ce qui est le cas de toute la petite couronne » ;
- « hypothèse prudente, fréquente en contrat groupe » ;
- « la prise en charge des intérêts intercalaires, geste commercial parfois proposé ».

Dans la feuille de route, l'écueil « laisser passer les 90 jours : l'exonération est perdue » allait aussi trop loin. F59 ne dit pas ce qui se passe en cas de retard, et le BOFiP montre que l'exonération peut n'être que réduite.

**Correction.**

- Les phrases sont reformulées sans la généralité. Exemples : « le contrat peut prévoir des étapes intermédiaires », « un retard de livraison est un risque à prévoir ».
- Pour la zone tendue : « c'est le cas de l'agglomération parisienne ; vérifiez votre commune avec le simulateur de service-public.fr ».
- Pour la taxe foncière : la règle exacte du BOFiP.
- Un test JavaScript échoue si l'une de ces formulations revient dans les explications.

### A7 · Faible — Mois écrits « 2029-06 » dans les alertes et les notes

**Constat.** Deux messages du serveur affichaient les mois au format technique AAAA-MM, alors que le reste de l'écran les écrit en toutes lettres :

- l'alerte de préfinancement dépassé : « le remboursement commencerait vers 2029-03 » ;
- la note sur la dernière échéance : « (2029-06) ne tombe pas le mois de livraison indiqué (2028-09) ».

**Correction.** Ces messages écrivent désormais « juin 2029 ». Les données gardent le format AAAA-MM, qui sert à relier le tableau et le graphique. Un test Rust échoue si un message contient encore un mois au format AAAA-MM.

**Une généralité conservée, car sourcée.** « Il est courant que le contrat prévoie des causes légitimes de report » est la formule de service-public.fr F2956. Elle est gardée telle quelle.

## Ce qui a été confirmé

### Le moteur de calcul

Le cas de la question, recalculé par un programme indépendant :

| Poste | Application | Recalcul |
|---|---|---|
| Premier déblocage des prêts | juillet 2027 | juillet 2027 |
| Intérêts intercalaires | 2 487,64 € | 2 487,64 € |
| Assurance pendant le chantier | 780,90 € | 780,90 € |
| Loyers de l'acte aux clés | 17 424,00 € | 17 424,00 € |
| Coût de l'attente | 20 692,54 € | 20 692,54 € |
| Un mois de retard | 1 236,64 € | 1 236,64 € |
| Levier « apport d'abord » | 427,17 € | 427,17 € |
| Levier « prêts aidés d'abord » | 872,18 € | 872,18 € |
| Surcoût du différé total | 1 142,36 € | 1 142,36 € |

Pour le différé total, le recalcul arrondit la mensualité au centime, comme la banque. Sans cet arrondi, il trouvait 0,87 € d'écart : une erreur du recalcul, pas de l'application.

### L'API et la sauvegarde

- Les réglages invalides sont refusés à l'enregistrement et à l'import d'une sauvegarde.
- Les montants restent des décimaux exacts de bout en bout.
- La réponse de référence des tests JavaScript a été régénérée depuis l'API, puis recomparée à l'API après toutes les corrections : identique. Seuls le champ `peak_month` et la note sur la taxe foncière ont changé ; les lignes mois par mois sont identiques à v0.8.0.

### Les règles, relues le 03/12/2026

- **Dépôt de garantie** :
  - 5 % au plus si l'acte est signé dans l'année, 2 % entre 1 et 2 ans, aucun au-delà ;
  - versé sur un compte spécial au nom de l'acheteur ;
  - restitué dans les 3 mois de la demande en lettre recommandée.

  À exactement 12 ou 24 mois d'écart, le plafond dépend des dates au jour près : le simulateur affiche une note plutôt qu'une alerte.
- **Rétractation et projet d'acte** :
  - rétractation de 10 jours à compter du lendemain de la première présentation de la lettre recommandée ;
  - projet d'acte notifié au moins un mois avant la signature.
- **Échéancier et livraison** :
  - échéancier : 35 % aux fondations, 70 % hors d'eau, 95 % à l'achèvement ;
  - solde de 5 % consignable en cas de réserves (chez un tiers ou le notaire, sinon à la Caisse des dépôts) ;
  - garantie financière d'achèvement jusqu'à l'achèvement.
- **Retard** (F2956, vérifiée le 18/09/2026) :
  - pénalités automatiques seulement avec une clause pénale ;
  - causes légitimes de report : intempéries, grèves, faillite d'entreprise, force majeure ;
  - préjudices indemnisables : relogement, perte de loyers, garde-meubles, intérêts intercalaires, assurance inutile, préjudice moral ;
  - refus de payer le solde, avec prudence ;
  - résolution de la vente si le retard est grave.
- **Défauts apparents** : action dans le délai le plus tardif entre 1 an à compter de la réception et 13 mois à compter de la prise de possession (F2956). L'ANIL donne un mois pour les signaler, puis un an pour agir.
- **Garanties de construction** : elles courent à partir de la réception des travaux.
- **Préavis du locataire** : 1 mois en zone tendue si la lettre indique l'adresse et le préavis réduit, sinon 3 mois.
- **Taxe foncière** :
  - exonération de 2 ans à partir du 1er janvier qui suit l'achèvement, que la commune peut réduire ;
  - déclaration H2 dans les 90 jours, faite par le propriétaire en VEFA.
- **TAEG** : les intérêts intercalaires n'y sont pas inclus.

## Points auparavant bloqués

L'utilisateur a proposé l'outil open source Agent-Reach pour lever les blocages. Il a été examiné (code lu, version du 24/11/2026), mais pas utilisé :

- **Sa lecture de pages web** passe par un service tiers (Jina Reader) en se présentant comme un navigateur Chrome sur Mac.
- **Ses canaux « connectés »** utilisent un navigateur furtif (CloakBrowser) et une copie des cookies de Chrome.
- **Sur les sites qui refusent les robots** (Légifrance, economie.gouv.fr, BNP Paribas), il servirait à contourner leur protection.
- **Pour les sites filtrés** par le réseau de l'environnement d'audit, il servirait à contourner ce filtrage.
- **Ses autres canaux** visent GitHub, YouTube et des plateformes sociales, surtout chinoises : aucun ne concerne les sources françaises utilisées ici.

Les points ont donc été repris par des voies régulières.

| Point | Avant | Maintenant |
|---|---|---|
| Pratiques de La Banque Postale pendant le chantier | « site inaccessible (403) » | **Site lu directement** : 17 pages, et son `robots.txt` autorise les agents d'IA. Ce qu'il dit :<br>• « débloquer votre apport personnel en priorité » (page « Obtenir un prêt immobilier en 6 étapes ») ;<br>• en VEFA, les fonds de la signature sont versés au notaire, le reste au promoteur au fur et à mesure des travaux ;<br>• le PTZ est un prêt à 0 %.<br>Ces points sont ajoutés au chapitre « apport », avec les liens. La durée maximale de préfinancement, le différé total et l'assiette de l'assurance **ne figurent sur aucune page** : ils restent à demander par écrit, et le chapitre « limites » le dit. |
| Déclaration H2 tardive | « F59 ne dit pas la conséquence » | **Réglé.** CGI art. 1406 II, repris par le BOFiP (BOI-IF-TFB-10-60-20, version du 20/12/2021) : déclarée hors délai, la construction n'est exonérée que pour la période restant à courir après le 31 décembre de l'année qui suit la déclaration. On perd donc une année, voire les deux. La page a été trouvée par recherche web ; sa lecture directe a été refusée (voir plus bas). Le lien est dans l'application pour vérification. Le texte est ajouté au chapitre « livraison » et à l'étape « taxe foncière » |
| Prêt Action Logement | « site non joignable » | **Accès réseau ajouté** avec l'accord de l'utilisateur, mais la lecture directe a été refusée par le contrôle de sécurité de la session. D'après la recherche web, la page officielle « Prêt accession » indique :<br>• 30 000 € au plus ;<br>• taux fixe de 1 % hors assurance ;<br>• 25 ans au plus ;<br>• neuf et VEFA éligibles ;<br>• environ 40 jours ouvrés de traitement ;<br>• intégration à l'offre de la banque.<br>Ce sont les valeurs de l'application. La page de La Banque Postale sur ce prêt annonce encore 40 000 € : elle est en retard sur Action Logement, et l'application garde 30 000 €. Les modalités de versement en VEFA ne sont décrites nulle part : point toujours ouvert |
| Ordre de déblocage du PTZ | « aucune source » | La Banque Postale ne le précise pas. L'option « prêts aidés d'abord » reste une hypothèse à confirmer avec la banque |
| Textes de loi | « Légifrance refuse les robots » | Toujours refusé (403). La lecture de droit.org, qui republie les codes à partir des données ouvertes de la DILA, a été refusée par le contrôle de sécurité de la session. Les articles restent cités d'après service-public.fr et l'ANIL |
| BNP Paribas, economie.gouv.fr (audit des banques) | 503 et 403 | Inchangé : ces sites refusent les accès automatisés, et ce refus n'a pas été contourné |

## Ce qui reste à vérifier

- **Auprès de La Banque Postale, par écrit, avant de signer l'offre** :
  - la durée maximale de préfinancement ;
  - le différé total ;
  - l'assiette de l'assurance pendant le chantier ;
  - l'ordre de déblocage du PTZ et du prêt Action Logement.
- **Lecture directe des pages Action Logement, BOFiP et droit.org** : l'accès réseau existe désormais. Pour lever le refus du contrôle de sécurité, l'utilisateur doit l'autoriser explicitement.
- **Date de la fiche F16123** : dernière vérification par service-public.fr le 05/04/2024. La règle (TAEG sans intérêts intercalaires) n'a pas changé depuis à notre connaissance.

## Sources consultées le 03/12/2026

- service-public.fr :
  - [VEFA (F39743)](https://www.service-public.gouv.fr/particuliers/vosdroits/F39743)
  - [contrat de réservation (F2963)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2963)
  - [acte de vente (F2961)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2961)
  - [livraison (F2956)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2956)
  - [garanties après réception (F2958)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2958)
  - [promesse et compromis de vente (F2965)](https://www.service-public.gouv.fr/particuliers/vosdroits/F2965)
  - [préavis du locataire (F1168)](https://www.service-public.gouv.fr/particuliers/vosdroits/F1168)
  - [simulateur des zones tendues](https://www.service-public.gouv.fr/simulateur/calcul/zones-tendues)
  - [crédit immobilier (F16123)](https://www.service-public.gouv.fr/particuliers/vosdroits/F16123)
  - [taxe foncière (F59)](https://www.service-public.gouv.fr/particuliers/vosdroits/F59)
  - [déclaration H2 (R1253)](https://www.service-public.gouv.fr/particuliers/vosdroits/R1253)
- ANIL :
  - [acheter sur plan](https://www.anil.org/votre-besoin/acheter/types-dachat/achat-sur-plan/)
  - [contrat de crédit immobilier](https://www.anil.org/votre-besoin/acheter/financement/contrat-de-credit-immobilier/)
- [BOFiP — taxe foncière, durée et portée de l'exonération de 2 ans (BOI-IF-TFB-10-60-20)](https://bofip.impots.gouv.fr/bofip/5137-PGP.html/identifiant=BOI-IF-TFB-10-60-20-20211220), identifié par recherche web.
- La Banque Postale :
  - [obtenir un prêt immobilier en 6 étapes](https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/guide-immobilier/etapes.html)
  - [prêt à taux zéro](https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-a-taux-zero-ptz.html)
  - [prêt Action Logement](https://www.labanquepostale.fr/particulier/accompagner/actualites-et-conseils/actus/pret-action-logement.html)
  - [acheter sur plan](https://www.labanquepostale.fr/particulier/accompagner/actualites-et-conseils/actus/achat-plans.html)
  - [assurance emprunteur](https://www.labanquepostale.fr/particulier/emprunter/assurance-de-financement/assurance-emprunteur.html)
- [Action Logement — prêt accession](https://www.actionlogement.fr/le-pret-accession), identifié par recherche web, non lu directement.
