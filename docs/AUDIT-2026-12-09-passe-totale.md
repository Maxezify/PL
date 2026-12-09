# Passe totale de l'application (v0.11.3)

Date : 9 décembre 2026. Périmètre : toute l'application, c'est-à-dire :
- les textes des neuf onglets, la feuille de route et son lexique ;
- les textes du moteur de calcul (enveloppes, alertes, notes), les fiches des gares et les barèmes livrés ;
- les données déjà enregistrées chez l'utilisateur.

**Méthode**
1. Inventaire de toutes les affirmations factuelles : chiffres, dates, conditions, délais, comparaisons.
2. Relecture de chacune sur sa source officielle du jour. La source, sa date et le verdict sont au registre (section 6).
3. Comparaison des données enregistrées avec les valeurs du code.
4. Revue de l'interface onglet par onglet, à 1 366 et 1 920 px, en clair et en sombre (36 captures).
5. Chaque correction commence par un test qui échoue sur l'ancien texte ou l'ancien calcul.

Une affirmation qu'aucune source n'appuie est retirée, ou présentée comme une hypothèse de l'application. Une source inaccessible d'ici n'est pas contournée : la section 5 la nomme.

## 1. Les deux erreurs signalées

**« Vos 43 953 € d'Action Logement »** (mon rapport précédent, pas l'application). La phrase était fausse de deux façons :
- **Ce n'est pas une somme pour vous.** 43 953 € est un **plafond de revenus** (revenu fiscal de référence), celui d'une personne seule en zone A ou A bis pour le logement intermédiaire (PLI), que reprend Action Logement. Ce n'est pas un montant de prêt. Le prêt accession, lui, va jusqu'à 30 000 € à 1 %.
- **Ce n'est plus le bon chiffre.** 43 953 € était le plafond **de 2025** (tableau Action Logement en vigueur au 1er janvier 2025, repris par le BOFiP du 17 février 2025). Le plafond 2026 est de **44 344 €** (fiche Action Logement « plafonds de ressources PLI » de mars 2026).

L'application affiche 44 344 €. Depuis la v0.11.2, elle corrige aussi les barèmes déjà enregistrés qui gardaient 43 953 €. Rien d'autre à corriger dans le code pour ce point.

**« T'es sûr de cette info ? » (DPE).** Les dates étaient justes, mais la phrase était trop absolue et incomplète. Cette passe a revérifié le texte DPE de l'application, et un fait nouveau a changé la donne. Le texte disait qu'un projet de loi « prévoit d'assouplir ou de supprimer » les interdictions de louer. Or le 8 décembre 2026, la commission des affaires économiques de l'Assemblée a rétabli ces interdictions, avec des dérogations en cas de travaux. Le texte est désormais neutre et daté (DP-1 ci-dessous).

## 2. Corrections

Gravité :
- **Haute** : un chiffre ou une règle faux, qui peut fausser une décision.
- **Moyenne** : une affirmation incomplète ou trop absolue.
- **Faible** : une précision ou une formulation.

### Aides et prêts aidés

| # | Gravité | Constat | Correction | Source | Test |
|---|---|---|---|---|---|
| AL-1 | Haute | Feuille de route : « neuf, PSLA et BRS sont couverts, l'ancien a des conditions propres ». Laisse croire que l'ancien est financé. | L'ancien acheté à un particulier n'est pas financé. Seuls le sont le neuf (achat ou construction), le PSLA, le BRS (neuf ou ancien) et le logement HLM ancien vendu par un bailleur social (DPE de A à E). | ANIL, prêt Action Logement ; actionlogement.fr | `passe-totale` 1 |
| AL-2 | Moyenne | Onglet Crédit : « Salarié privé (≥ 10 salariés) », prêt « dans le neuf » seulement. | « Secteur privé non agricole, entreprise ≥ 10 salariés ». Usages : neuf, PSLA, BRS ou vente HLM. | actionlogement.fr, prêt accession | `passe-totale` 1 |
| AL-3 | Haute | La condition d'Action Logement manquait partout : un premier achat de résidence principale, ou aucune propriété de sa résidence principale au cours des 10 dernières années. Le moteur parlait de primo-accédants « à vérifier ». | Condition écrite dans le moteur, l'onglet Crédit et la feuille de route. Il est précisé qu'elle diffère de la case « primo-accédant » du PTZ (2 ans). | actionlogement.fr, prêt accession | `passe-totale` 1 et 9 |
| AL-4 | Faible | « Dans la limite de 20 % de ses prêts » (au-dessus des plafonds). | « 20 % de ses bénéficiaires ». | ANIL | `passe-totale` 1 |
| AL-6 | Moyenne | Alerte d'usure : « seule une délégation… ou un meilleur taux nominal rend l'offre légale ». Trop absolu : frais de dossier et garantie entrent aussi dans le TAEG. | Énumère tous les leviers : taux nominal, assurance (délégation, loi Lemoine), frais de dossier ou de garantie, durée. | service-public F16123 (contenu du TAEG) | Rust `finance` |
| AL-7 | Moyenne | Note Action Logement : la zone A bis a des plafonds plus élevés dès 3 personnes (86 878 €…). L'interface ne le disait pas. | Phrase ajoutée à partir de 3 personnes. L'application garde la zone A, plus prudente, et le dit. | Fiche Action Logement, mars 2026 | `passe-totale` 1 |
| PTZ-2 | Haute | Le moteur ne limitait pas le PTZ par rapport aux autres prêts. Avec un gros apport, le PTZ pouvait dépasser le prêt principal. | En tranches de revenus 2 à 4, le PTZ ne dépasse pas les autres prêts de plus de 2 ans. En tranche 1, il les dépasse de 25 % au plus (soit au plus 5/9 du total emprunté). | service-public F10871, « caractéristiques des autres prêts » | Rust : 2 tests (tranche 1 et tranche 2) |
| BRS-1 | Moyenne | BRS : « murs seuls (-25 à -40 %) ». | « 30 à 50 % sous le prix du marché (ANIL) ». | ANIL, achat en BRS | Rust `finance` |
| BRS-3 / TVA | Moyenne | Formule « TVA 5,5 % (ANRU) » et « périmètre prévu autour ». La règle porte sur les quartiers prioritaires (QPV), et l'ANRU ne concerne que l'extension à 500 m. | « Neuf TVA 5,5 % (quartier prioritaire) » partout : moteur, Recherche, Crédit, feuille de route, README. La précision ajoutée : « dans un quartier prioritaire ou à moins de 300 m (500 m pour certains quartiers en rénovation urbaine) ». | BOFiP BOI-TVA-IMM-20-20-20 ; ANIL 2026 | `passe-totale` 2, `roadmap` |

### Banques, taux, crédit

| # | Gravité | Constat | Correction | Source | Test |
|---|---|---|---|---|---|
| HC-2 | Moyenne | Taux du marché d'octobre 2026 (3,54 % sur 20 ans, 3,57 % sur 25 ans), alors que ceux de novembre sont publiés. Le texte de l'onglet Banques les écrivait en dur. | Novembre 2026 : 3,69 % sur 20 ans, 3,72 % sur 25 ans. L'onglet Banques lit maintenant les taux et la source dans les barèmes. Les barèmes enregistrés passent à novembre seulement si les trois champs (20 ans, 25 ans, source) sont restés ceux d'origine. | Observatoire Crédit Logement/CSA, novembre 2026 (voir section 5) | Rust `domain`, `banks` |
| HC-5 | Faible | « Taux des prêts **signés** ». | « Prêts **accordés** ». L'Observatoire mesure la production « au moment de l'octroi de la garantie par Crédit Logement ». | creditlogement.fr, page « L'Observatoire » | Rust `domain`, `passe-totale` 11 |
| BK-2 | Faible | Initio « 18 à 36 ans inclus ». | « Moins de 37 ans » : Crédit Logement n'écrit pas de borne à 18 ans. | creditlogement.fr, tarification Initio | `banks` |
| BK-3 | Moyenne | PTZ+X présenté comme une offre de toutes les Banques Populaires. | « Dans les Banques Populaires qui participent à l'offre ». | banquepopulaire.fr | `banks` |
| BK-4 | Moyenne | « Si un prêt d'au moins 10 % du crédit est refusé, les autres tombent aussi. » | Si l'un des prêts prévus, représentant au moins 10 % du crédit, est refusé, vous êtes dégagé des autres prêts. | ANIL, contrat de crédit | `banks` |
| CT-2 | Faible | Courtier : « ou un forfait chez certains (Caisse d'Épargne) » se lisait comme un tarif de la Caisse d'Épargne. | « (repère publié par la Caisse d'Épargne) ». | caisse-epargne.fr, 24/08/2026 | `banks` |
| — | Faible | Comparateur : parenthèses imbriquées dans la phrase du marché, « (… (…)) ». | « — source : … ». | — | Rust `bank_compare` |
| AS-2 | Moyenne | Libellés « Délégation Loi Lemoine » (profil, économie affichée, dossier banque), alerte d'usure « passez en délégation d'assurance Loi Lemoine ». Le libre choix d'un autre assureur dès la demande de prêt existe depuis la loi Lagarde (2010) : art. L313-30 du Code de la consommation. La loi Lemoine (2022) ajoute le changement à tout moment et la fin du questionnaire de santé sous conditions. | « Délégation d'assurance » partout. Les alertes d'usure énumèrent tous les leviers. « Loi Lemoine » reste cité pour ce qu'elle permet : changer d'assurance à tout moment. | Code de la consommation L313-30 ; service-public F1671 | `passe-totale` 12 |
| DOS-1 | Moyenne | Dossier imprimable pour le conseiller : « bonification jeune primo-accédant < 36 ans » chez La Banque Postale (aucune source), « attestation de faisabilité financière » (la feuille de route parle d'attestation de financement), Initio « pour éviter l'avance de commission » (incomplet). | Demander s'il existe une offre pour les primo-accédants ou les moins de 36 ans (d'autres banques en ont). Accord de principe et attestation de financement avant la première offre d'achat. Initio : la commission est prélevée en fin de prêt sur la somme restituée, et le versement au fonds mutuel se paie au départ. | creditlogement.fr, tarification Initio ; caisse-epargne.fr ; banquepopulaire.fr ; ca-paris.fr | Rust `dossier` |
| CR-2 | Moyenne | Promesse unilatérale : indemnité « souvent fixée autour de 10 % ». | En pratique entre 5 et 10 % du prix, versée au notaire (séquestre). Obligatoire, d'au moins 5 %, si la promesse dure plus de 18 mois. | service-public F2965 | `passe-totale` 5 |
| CR-3 | Moyenne | Remboursement anticipé : la banque « peut refuser un remboursement partiel inférieur à 10 % ». Un remboursement de 10 % pile peut aussi être refusé. Les « 6 mois d'intérêts » n'étaient pas précisés. | La banque peut exiger qu'un remboursement partiel **dépasse** 10 % du montant initial. Indemnité plafonnée à 6 mois d'intérêts sur la somme remboursée, au taux moyen du prêt, et à 3 % du capital restant dû. | service-public F1669 | `passe-totale` 5 |

### Achat, VEFA, taxe foncière, DPE

| # | Gravité | Constat | Correction | Source | Test |
|---|---|---|---|---|---|
| VF-2 | Faible | VEFA : dépôt sur un « compte spécial à votre nom », sans dire où. | « (à la banque ou chez le notaire) », dans trois textes et le lexique. Le dépôt de garantie de l'ancien est confié à un tiers, le plus souvent le notaire. Une agence ne peut le recevoir que si elle a une garantie financière. | service-public F2963 ; CCH L271-2 | `passe-totale` 6 |
| TF-2 | Moyenne | Exonération de taxe foncière du neuf : « taux fixé par la commune », « totale ou partielle selon la commune ». Incomplet. | La commune peut limiter l'exonération, à 40 % de la base au minimum. L'intercommunalité peut supprimer celle de sa part. Corrigé dans la feuille de route et l'onglet VEFA. | BOFiP BOI-IF-TFB-10-60-20 | `passe-totale` 7 |
| DP-1 | Haute | « Un projet de loi prévoit d'assouplir ou de supprimer ces interdictions de louer. » Dépassé depuis le 8/12/2026 (interdiction rétablie en commission). | Le texte est toujours en discussion : nouvelle lecture à l'Assemblée le 15 décembre 2026, puis au Sénat en janvier 2027. Son contenu final n'est pas connu, rien n'est voté, seules les règles en vigueur comptent (situation au 9 décembre 2026). | senat.fr, dossier législatif | `passe-totale` 3 |

### Gares

| # | Gravité | Constat | Correction | Source | Test |
|---|---|---|---|---|---|
| TR-2 | Haute | Choisy-le-Roi : abords de la gare « inondables, y compris pour les crues les plus fréquentes cartographiées ». Faux : pour les trois crues les plus faibles cartographiées (jusqu'à 3,01 m à Alfortville), la zone inondable la plus proche est à plus de 1,5 km. | La gare est hors zone. Les zones à moins de 100 m n'apparaissent qu'à partir d'une crue de 3,68 m à Alfortville. Vérifier l'adresse sur Géorisques. | Vigicrues, zones d'inondation potentielle (Géoplateforme) | Rust `geo` |
| TR-2b | Faible | Créteil-Pompadour : « à moins de 100 m ». Vrai, mais imprécis. | La zone d'une forte crue (4,99 m à Alfortville, 90 % du débit de la crue de référence) passe à moins de 10 m de la gare. | Vigicrues ZIP | Rust `geo` |
| TR-3 | Moyenne | Choisy-le-Roi : « aucun quartier prioritaire à moins de 1 km ». Le Quartier Sud est à environ 980 m. | « À environ 980 m (périmètres 2015 ; vérifier le périmètre 2024) : pas de TVA à 5,5 % retenue autour de la gare. » | Géoplateforme, couche QPV | Rust `geo` |
| TR-3b | Faible | Vitry, Choisy et Créteil : distances aux quartiers prioritaires sans date des périmètres. | « Périmètres 2015 ; vérifier le périmètre 2024 ». | Décret 2023-1314 (liste refondue au 1/1/2024) | Rust `geo` |
| TR-1 | Faible | « Métro 7 à 650 m », « T9 (400 m) » : distances à vol d'oiseau, non dites comme telles. | « À environ 650 m à vol d'oiseau », « tram T9 à environ 400 m à vol d'oiseau ». | Coordonnées publiques | Rust `geo` |
| TR-5 | Faible | Fréquences des RER C et D sans date de mesure. | « Horaires IDFM relevés le 3 décembre 2026, à revérifier après le changement de service de décembre ». | GTFS IDFM du 3/12/2026 | Rust `geo` |

### Onglet Crédit, affirmations sans source, interface

| # | Gravité | Constat | Correction | Test |
|---|---|---|---|---|
| CP-2 | Moyenne | Assurance habitation : « souvent 28–38 €/mois pour un T2 IDF ». Fourchette sans source : les études 2026 trouvées divergent (de 13,50 à 29,59 €). | « Le prix varie beaucoup selon l'assureur et le logement : demandez un devis. » | `passe-totale` 8 |
| CP-3 | Moyenne | « ~1 080 €/an Est parisien » (taxe foncière). « -25 % » sur les charges et « -50 % » sur l'entretien en neuf, présentés comme des faits. | La taxe foncière est un exemple, remplacé sur chaque annonce par la taxe indiquée ou par une estimation tirée des taux de la commune (DGFiP). Les -25 % et -50 % sont dits « hypothèse de l'application ». | `passe-totale` 8 |
| GA-2 | Moyenne | Garantie : valeurs « calées sur l'exemple public le plus cité ». Cet exemple ne figure pas sur creditlogement.fr. | Les valeurs sont des estimations de l'application, pas des tarifs publiés. Le montant exact se calcule sur le simulateur de frais de garantie de creditlogement.fr. | `passe-totale` 8 |
| PRIMO | Moyenne | Case « Primo-accédant (1er achat résidence principale) ». La définition légale est : pas propriétaire de sa résidence principale au cours des 2 dernières années. | Libellé exact. La règle d'Action Logement (10 ans) est dite à part. | `passe-totale` 9 |
| AU-1 | Faible | « Les annonces au juste prix partent en 48 heures. » Sans source. | « Partent souvent en quelques jours. » | `passe-totale` 4 |
| AU-2 | Faible | « Un dossier complet fait gagner 2 à 3 semaines. » Sans source. | « Évite des allers-retours qui coûtent souvent plusieurs semaines. » | `passe-totale` 4 |
| ROUTE | Moyenne | Feuille de route, piste « Neuf » : libellé « TVA 5,5 % », alors que le budget affiché est celui de la VEFA à TVA 20 %. | « Neuf VEFA + PTZ (ou TVA 5,5 % près d'un quartier prioritaire) ». | `passe-totale` 10 |
| UI-1 | Moyenne | Onglet Crédit : les champs appariés (part fixe et pourcentage de la commission Classic et Initio) sortaient de leur libellé. | Champs appariés dans un conteneur souple. Chaque champ a son nom pour les lecteurs d'écran (« part fixe (€) », « pourcentage du capital (%) »). | Navigateur, 9 onglets à 1 080, 1 366 et 1 920 px |
| UI-2 | Faible | Vue d'ensemble : valeurs des cartes coupées sur deux lignes ; « /m » ambigu (mois ou mètre ?). | Chaque valeur reste sur une ligne. « /mois » et « charges de propriétaire » sont écrits en toutes lettres. | Navigateur, 1 080, 1 366 et 1 920 px |

### Données enregistrées

| # | Gravité | Constat | Correction | Test |
|---|---|---|---|---|
| DATA-2 | Moyenne | Les annonces enregistrées gardent leur plan de financement et les textes du moteur du jour où elles ont été notées. Elles n'étaient recalculées qu'au changement du profil, des barèmes, des pondérations ou de la feuille de route. Une règle corrigée (PTZ-2, AL-3…) n'atteignait donc pas une annonce déjà notée. | Au premier démarrage d'une nouvelle version, toutes les annonces sont recalculées **une fois** (clé `listings_evaluated_version`). Les démarrages suivants ne touchent à rien. | Rust serveur : recalcul, version notée, second démarrage sans effet |
| CHK-1 | Moyenne | Liste des pièces (onglet Crédit), enregistrée dans la base à la première ouverture. Trois points : les pièces de non-propriété « requises pour… les DMTO primo » (non sourcé) ; un délai de condition de prêt de « 45 à 60 jours » sans le minimum légal ni le cas du contrat de réservation ; un DPE « requis par LBP et vérifié automatiquement via l'ADEME » (non sourcé pour LBP ; l'application recoupe l'annonce avec la base Ademe quand elle le peut, elle ne vérifie pas le DPE). Libellé « (Loi Lemoine) » sur le devis de délégation. | Textes exacts : 1 mois au minimum légal et 60 jours conseillés ; dépôt de réservation rendu si le prêt n'est pas obtenu (R261-31) ; dossier de diagnostic technique annexé au compromis, numéro du DPE à vérifier sur l'Observatoire DPE de l'Ademe. Une liste déjà enregistrée qui porte un ancien texte prend le nouveau à la lecture. Les cases cochées, les notes et les textes modifiés à la main sont conservés. | Rust stockage : remplacement, coche et note gardées, texte personnel intact |

Les fiches des gares sont reconstruites à partir du code à chaque démarrage : seules les isochrones sont mises en cache. Les notes corrigées (TR-1 à TR-5) s'appliquent donc dès l'ouverture.

## 3. Vérifié sans défaut

- **PTZ** : plafonds d'opération, tranches, quotités, coût de l'opération divisé par 9, absence de propriété depuis 2 ans, résidence principale pendant 6 ans, transfert, durées 10+15, 8+12, 2+13 et 0+10. Le texte sur la prolongation au 31/12/2030 reste exact au 9/12/2026 (votée au Sénat, rien de promulgué).
- **Action Logement** : 30 000 €, 1 %, 25 ans, dossier 30 jours ouvrés avant la signature, accord éventuel de l'employeur, plafonds 2026 de la zone A. La synchronisation en ligne ne modifie jamais les plafonds.
- **BRS, PSLA, TVA 5,5 %** : plafonds de ressources et prix 2026 (arrêté du 24/02/2026), TVA environ 12 % moins chère (1 − 1,055/1,2), résidence principale pendant tout le bail, appels de fonds 35/70/95 %.
- **Frais de notaire** : droits de mutation de 5,00 % et 4,50 % dans les huit départements d'Île-de-France, émoluments par tranches, contribution de sécurité immobilière. Pour un primo-accédant, le moteur donne 7,4 à 7,7 % dans l'ancien (de 300 000 à 200 000 €) et 2,3 % dans le neuf (250 000 €). Sans le taux réduit des primo-accédants, environ 8 % dans l'ancien (8,05 % à 250 000 €). C'est cohérent avec « environ 7 à 8 % / 2 à 3 % ».
- **HCSF et usure** : 35 %, 25 ans (27 ans dans certains cas, notamment le neuf), taux d'usure du 4e trimestre 2026 (5,40 % à 20 ans et plus).
- **Banques** : restitution Crédit Logement 70,38 %, tarifs La Banque Postale 2026 et 2027, LCL, CIC, Société Générale, Caisse d'Épargne Île-de-France (Primo Jeunes jusqu'au 31/12/2026), Crédit Agricole Île-de-France, partenaires Crédit Logement.
- **Règles du crédit** : fiche FISE et TAEG, offre maintenue 30 jours, acceptation le 11e jour, caducité à 4 mois, domiciliation limitée à 10 ans, mobilité bancaire en 22 jours, loi Lemoine, Cass. 3e civ. 12/02/2014.
- **Avant-contrat et VEFA** : rétractation de 10 jours (avec report au jour ouvrable), dépôt de garantie, réservation 5 % / 2 % / 0, art. 1589-1, documents de copropriété, condition de prêt d'au moins 1 mois, consignation de 5 % du solde, garanties d'un an, deux ans et dix ans, Carrez.
- **Taxe foncière** : exonération de 2 ans, déclaration H2 dans les 90 jours.
- **DPE** : interdiction de louer un G depuis le 1/1/2025 pour les baux signés, renouvelés ou reconduits, F au 1/1/2028, E au 1/1/2034. Facteur électricité de 1,9 à 1,7 au 1/1/2027, étiquette recalculée gratuitement par l'Ademe.
- **Transports** : M15 Sud à l'automne 2027, M16 Noisy-Champs en 2029, M15 Est vers 2031, M14 Villejuif ouverte le 18/01/2025, crues de 1910 et 2016.
- **Données** : barèmes par défaut égaux au fichier `data/baremes-officiels.json`, champ par champ. Historique des valeurs par défaut : les seuls changements (plafonds Action Logement, taux de marché) sont couverts par la mise à niveau des barèmes enregistrés.

## 4. Interface, onglet par onglet

Neuf onglets : vue d'ensemble, feuille de route, carte, recherche, annonces, crédit, banques, extension, sauvegarde et barèmes. Ils ont été revus à 1 366 et 1 920 px, en clair et en sombre, puis à 1 080 px par les tests navigateur. La revue cherchait :
- les champs qui sortent de leur libellé ou de l'écran ;
- les valeurs coupées ;
- les abréviations ambiguës ;
- les libellés incohérents d'un onglet à l'autre ;
- les erreurs de console.

Résultat : défauts UI-1, UI-2 et ROUTE corrigés. Le tableau VEFA défile horizontalement dans son propre cadre : c'est voulu, pas un débordement.

## 5. Ce qui n'a pas pu être vérifié ici

Ces points ne sont pas contournés. L'application les présente avec leur date ou leur limite.

- **Périmètres 2024 des quartiers prioritaires** (décret 2023-1314) : sig.ville.gouv.fr est refusé par le proxy, data.gouv.fr coupe la connexion, et la Géoplateforme n'a que les périmètres de 2015. Les distances sont donc écrites « périmètres 2015 ; vérifier le périmètre 2024 ».
- **Fréquences et temps de trajet des RER C et D** : mesurés le 3/12/2026 sur les horaires IDFM. Ils ne sont pas remesurables aujourd'hui (data.iledefrance-mobilites.fr coupé, transport.data.gouv.fr refusé). Le texte est daté, et le service annuel change mi-décembre.
- **Taux de l'Observatoire Crédit Logement/CSA de novembre 2026** : la publication sur lobservatoire.creditlogement.fr est refusée (403). Les chiffres (3,69 % sur 20 ans, 3,72 % sur 25 ans) viennent de sources secondaires concordantes : MySweetImmo du 05/12/2026 et econostrum. La méthode (prêts accordés) a été lue sur creditlogement.fr.
- **Pages refusées par le proxy** (403 ou Cloudflare), recoupées par service-public.fr, l'ANIL ou des sources secondaires concordantes :
  - Société des grands projets (sgp.fr) ;
  - pages IDFM ;
  - ORIAS ;
  - economie.gouv.fr (HCSF, assurance) ;
  - notaires.fr ;
  - Légifrance.
- **HCSF** : aucune décision nouvelle trouvée depuis le maintien des règles le 15/09/2026, mais son site n'a pas été lu directement.
- **Simulateur de frais de garantie Crédit Logement** : cité par son nom, sans être rouvert aujourd'hui.
- **Page Action Logement de l'ANIL** : elle affiche encore les plafonds de 2024 (43 475 €). La fiche Action Logement de mars 2026 (44 344 €) prime.

## 6. Registre des sources (consultées le 9 décembre 2026)

| Thème | Source | Date de la source |
|---|---|---|
| Action Logement | actionlogement.fr, prêt accession ; fiche « plafonds de ressources PLI », mars 2026 ; ANIL, prêt Action Logement | exemple daté du 20/11/2026 ; 12/03/2026 |
| Plafond 2025 (43 953 €) | Action Logement, plafonds PLI au 1/1/2025 ; BOFiP, plafonds 2025 (via legifiscal) | 01/01/2025 ; 17/02/2025 |
| PTZ | service-public F10871 et F22110 ; ANIL, PTZ émis depuis le 1/4/2025 | vérifiées le 15/09/2026 et le 06/03/2026 |
| BRS, PSLA, TVA 5,5 % | ANIL, BRS et analyse 2026-05 ; BOFiP BOI-TVA-IMM-20-20-20 ; décret 2023-1314 | à jour au 12/03/2026 |
| Frais de notaire | impots.gouv.fr, taux DMTO au 1/6/2026 ; service-public F17701 | vérifiée le 05/08/2026 |
| Usure, HCSF | banque-france.fr, taux d'usure du 4e trimestre 2026 ; ANIL, indicateur des taux du 4e trimestre 2026 | 01/10/2026 ; novembre 2026 |
| Taux du marché | Observatoire Crédit Logement/CSA, novembre 2026 (via MySweetImmo et econostrum) ; creditlogement.fr, page « L'Observatoire » | publiée le 03/12/2026 |
| Banques | creditlogement.fr (restitution, Initio, partenaires) ; caisse-epargne.fr ; banquepopulaire.fr ; ca-paris.fr ; tarifs LBP 2026 et 2027, LCL, CIC, SG | du 31/03/2025 au 01/01/2027 |
| Crédit | service-public F16123, F1669, F33881, F1671 ; ANIL, contrat de crédit et Cass. 3e civ. 12/02/2014 | du 05/04/2024 au 21/09/2026 |
| Avant-contrat, copropriété | service-public F2965, F37190 | 10/04/2026 ; 19/09/2025 |
| VEFA | service-public F2963, F2961, F2958 | 18/09/2026 ; 25/09/2026 |
| Taxe foncière | BOFiP BOI-IF-TFB-10-60-20 | 20/12/2021 |
| DPE | service-public A18446 et A17975 ; senat.fr, projet de loi « relance et décentralisation du logement » | 01/09/2026 ; situation au 09/12/2026 |
| Gares | Vigicrues ZIP et QPV 2015 (Géoplateforme) ; GTFS IDFM ; communiqués SGP (via citoyens.com et mobilitycenter.fr) | 03/12/2026 pour les horaires ; 24/09/2026 pour la SGP |

## 7. Vérification

Tout est vérifié avant le commit :
- formatage Rust ;
- clippy sans avertissement ;
- tests Rust de tout l'espace de travail ;
- compilation du serveur ;
- verrouillage des dépendances Tauri ;
- suite Node : unitaires, navigateur et accessibilité (axe).

Les chiffres exacts sont dans le message de commit.
