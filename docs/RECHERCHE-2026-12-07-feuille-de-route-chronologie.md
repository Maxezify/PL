# v0.8.8 — Feuille de route dans l'ordre réel d'un achat, 13e mois expliqué

Date : 7 décembre 2026. Version : 0.8.8. Fait suite à [v0.8.7](RECHERCHE-2026-12-05-skills-agents-collecte-interrompue.md).

## 1. La question

> « Es-tu sûr que le financement se fait avant le compromis de vente ? Il faudrait déjà que je cherche le bien et quand c'est accepté, on passe au financement non ? »

**Réponse : oui, pour l'essentiel. La feuille de route était dans le mauvais ordre.**

- **Avant de chercher**, une seule démarche bancaire a sa place : faire confirmer son budget. La banque remet un accord de principe et une attestation de financement. Ni l'un ni l'autre ne l'engage.
- **La vraie demande de prêt** ne peut se faire qu'avec l'avant-contrat signé (compromis, promesse ou contrat de réservation) : c'est une pièce obligatoire du dossier. Elle vient donc **après** l'offre d'achat acceptée.

L'ancienne version plaçait, **avant même la recherche**, un chapitre « Financement verrouillé » qui contenait :

- la mise en concurrence des banques ;
- la demande du prêt Action Logement ;
- la validation de l'assurance déléguée ;
- tout le chapitre « Changer de banque ? », jusqu'à l'acceptation de l'offre de prêt et à la condition suspensive à faire écrire par le notaire.

## 2. Sources

| Règle | Source |
|---|---|
| Évaluer son apport et sa capacité d'emprunt **avant** de chercher | [ANIL, préparer son projet](https://www.anil.org/parole-expert-logement-preparer-projet-immobilier/) |
| L'accord de principe ne constitue pas un engagement de la banque | [ANIL, les grandes étapes](https://www.anil.org/parole-expert-logement-achat-etape-immobilier/) |
| La copie de l'avant-contrat est une pièce obligatoire de la demande de prêt ; réponse de la banque en 15 jours à 3 semaines ; délai d'usage de 45 jours | Guides « Mode d'emploi achat immobilier » d'études notariales, [notaires.fr, parcours d'achat](https://www.notaires.fr/fr/article/parcours-immobilier-dachat-ou-de-vente) |
| Attendre que le vendeur accepte l'offre avant d'engager les démarches auprès du prêteur | [economie.gouv.fr, étapes de l'achat](https://www.economie.gouv.fr/particuliers/etapes-achat-immobilier) (lu via le résumé du moteur de recherche : le site refuse les robots) |
| Condition suspensive de prêt : au moins 1 mois **à compter de la signature** de l'avant-contrat | Code de la consommation, art. L313-41 (déjà cité dans l'application) |
| Prêt Action Logement : dossier complété avec le compromis ou le contrat de réservation ; dossier complet plusieurs semaines avant l'acte (30 jours ouvrés selon la page de présentation, qui semble ancienne) ; plus modifiable une fois transmis | [Action Logement, prêt accession](https://www.actionlogement.fr/le-pret-accession) (lu via le résumé du moteur de recherche) |
| Fiche standardisée d'information sur l'assurance remise dès la première simulation | [La finance pour tous (IEFP)](https://www.lafinancepourtous.com/2015/10/09/assurance-de-pret-immobilier-la-fiche-standardisee-dinformation/), [ANIL, assurance emprunteur](https://www.anil.org/choisir-assurance-emprunteur/) |
| VEFA : projet d'acte notifié au moins 1 mois avant la signature | [service-public.fr F2961](https://www.service-public.gouv.fr/particuliers/vosdroits/F2961), CCH art. R261-30 |

**Limite :**

- Je n'ai pas ouvert actionlogement.fr ni economie.gouv.fr : leur accès avait été refusé plus tôt dans le projet, et je ne contourne pas un refus.
- Le délai d'Action Logement est donc présenté comme « à vérifier sur votre espace le jour de la demande ».

## 3. Nouvel ordre

| # | Phase | Fenêtre (T = signature de l'acte) | Ce qui change |
|---|---|---|---|
| 1 | Fondations | J0 → J+7 | Pièces du dossier : servent d'abord à l'accord de principe, puis aux demandes de prêt avec l'avant-contrat. |
| 2 | **Budget validé par la banque** (nouveau titre) | J+7 → J+30 | Seulement trois étapes, toutes sans engagement :<br>1. **Vérifier ses droits à Action Logement** (nouvelle étape `action-logement-droits`, test d'éligibilité, sans dépôt de demande) ;<br>2. **Accord de principe** (taux indicatifs, fiche d'assurance à demander dès cette simulation) ;<br>3. **Attestation de financement**. |
| 3 | Ciblage et chasse | J+14 → T-100 | Peut commencer pendant l'étude du budget, mais **aucune offre sans attestation**. Étapes remises dans l'ordre de leurs échéances. Liste des portails corrigée : Logic-Immo Neuf remplace Leboncoin, retiré en v0.8.4. |
| 4 | Offre et négociation | T-120 → T-100 | L'attestation de financement est jointe à l'offre. |
| 5 | Avant-contrat | T-100 → T-80 | Condition de prêt de **60 jours** conseillée (minimum légal 1 mois). Elle court **dès la signature**, pendant la rétractation. |
| 6 | **Financement** (nouveau chapitre) | T-90 → T-35 | Dans l'ordre :<br>1. demandes de prêt déposées avec l'avant-contrat chez La Banque Postale, 2 banques et 1 courtier, la même semaine ;<br>2. demande Action Logement ;<br>3. comparaison des propositions écrites ;<br>4. validation de l'assurance déléguée avant l'offre. |
| 6 bis | Changer de banque ? | T-62 → T-53 (T-10 si changement) | Déplacé **après** l'avant-contrat. Plus de « condition suspensive à faire écrire » dans ce chapitre (elle est déjà signée) : on y prévient le notaire et on vérifie que le nouveau prêt respecte la clause. |
| 7 | Offre de prêt et acte | T-35 → T | Prévenir le notaire dès qu'une offre conforme arrive. Achat sur plan : ordre de déblocage et durée de préfinancement dans l'offre ; projet d'acte reçu au moins 1 mois avant. |
| 8 | La première année | T → T+365 | Inchangé. |

Les identifiants des étapes déjà existantes sont conservés : les cases déjà cochées restent cochées.

### Calendrier type (date cible par défaut à 7 mois)

| Date | Jalon |
|---|---|
| J+30 | Accord de principe et attestation de financement |
| T-100 | Offre d'achat acceptée |
| T-90 | Avant-contrat signé (début de la rétractation **et** du délai de la condition de prêt) |
| T-80 | Demandes de prêt et Action Logement déposées |
| T-62 | Propositions écrites des banques comparées |
| T-60 → T-53 | Décision, puis une semaine de négociation avec La Banque Postale |
| T-50 | Assurance déléguée demandée : la banque a 10 jours ouvrés pour répondre |
| T-35 | Émission de l'offre de prêt (55 jours après l'avant-contrat) |
| T-30 | **Fin de la condition de prêt de 60 jours** (nouvelle date clé : avenant à demander avant si l'offre tarde) |
| T-24 | Acceptation, au plus tôt le 11e jour après réception |
| T | Acte authentique |

**Changements de calcul liés :**

- **Dernier moment confortable pour l'avant-contrat avec PTZ** : environ 55 jours jusqu'à l'offre, plus 3 semaines de marge, donc le 16/10/2027. L'ancien texte annonçait à tort « 3 mois entre l'avant-contrat et l'offre de prêt ».
- **Alerte « date trop courte »** : elle se déclenche désormais en dessous de 150 jours, contre 120 auparavant. Il faut 1 mois de budget, puis le temps de trouver, puis 100 jours entre l'offre acceptée et l'acte.

## 4. Le 13e mois

**Ancien texte du profil :** « Moyenne des 3 derniers bulletins (fixe + 13e mois lissé) ».

Ce texte était à la fois obscur et faux :

- **obscur** : « lissé » n'est expliqué nulle part ;
- **faux** : si décembre fait partie des 3 derniers bulletins, la moyenne compte le 13e mois en entier sur 3 mois et gonfle le revenu.

**Règle appliquée par les banques :**

- elles retiennent le « Net à payer avant impôt sur le revenu » ;
- un 13e mois prévu par le contrat de travail est compté ;
- comme il n'arrive pas chaque mois, le **total de l'année est divisé par 12** et ajouté au net mensuel. Qu'il soit versé en une fois ou en deux fois (par exemple une moitié en juin, une en janvier), le résultat est le même.

Sources : [Crédit Agricole, revenus pris en compte](https://e-immobilier.credit-agricole.fr/guide-immobilier/pret-immobilier/salaire), [Ymanci](https://ymanci.fr/credit-immobilier/guide/revenus-pris-en-compte-pour-credit-immobilier/). C'est une pratique bancaire et non une règle publiée : faites confirmer le chiffre par le conseiller.

**Exemple :** 2 400 € par mois et un 13e mois de 2 400 €, soit 2 400 + 2 400 ÷ 12 = **2 600 € par mois**. Versé en deux fois (1 200 € en juin et 1 200 € en janvier) : 2 400 + (1 200 + 1 200) ÷ 12 = **2 600 € par mois**.

**Montant net d'un versement :** le bulletin indique le 13e mois en brut. Son net se lit par différence : « Net à payer avant impôt » du bulletin où il est versé, moins celui d'un mois habituel, à condition que ce bulletin n'ait pas d'autre élément inhabituel (heures supplémentaires, absence…).

**Piège des 3 derniers bulletins :** si juin ou janvier en fait partie, sa moyenne compte une moitié de 13e mois comme si elle tombait tous les trois mois. Le « mois habituel » à saisir est un mois sans 13e mois ni prime.

**Dans l'application :**

- **Texte du champ** : il donne cette formule et cet exemple.
- **Calculateur facultatif « J'ai un 13e mois ou une prime annuelle : calculer pour moi »** :
  - quatre champs : net d'un mois habituel, 13e mois en un ou deux versements (un champ par versement), primes annuelles ;
  - il affiche le calcul, puis reporte le résultat dans le profil.
  - Ses champs ne sont jamais enregistrés.
- **Feuille de route, étape « Mettre le profil à jour »** : elle reprend la même explication.

## 5. Vérifications

- **Tests JS : 123/123**, dont 5 nouveaux. Les tests ont d'abord été écrits et vus en échec (8 rouges), puis le code a été corrigé.
  - **Chronologie** : vérifiée sur 48 cas (3 pistes × rester/changer de banque × 4 délais de 150 à 730 jours × avec ou sans Action Logement) :
    - phases dans l'ordre ;
    - fenêtres croissantes ;
    - échéances croissantes dans chaque phase ;
    - aucune étape de financement avant l'avant-contrat ;
    - attestation avant la première offre ;
    - dépôt → propositions → décision → négociation → assurance → offre → acte.
  - **Dates clés** :
    - enchaînement strict ;
    - fin de la condition de prêt = avant-contrat + 60 jours ;
    - acceptation au moins 11 jours après l'émission.
  - **Textes** :
    - plus de « Financement verrouillé » ;
    - plus de demande Action Logement avant l'avant-contrat ;
    - plus d'attestation « pour vos offres d'achat » dans le changement de banque.
  - **13e mois** : plus de « lissé » ; formule et exemple à 2 600 € dans la feuille de route et dans le formulaire.
- **Navigateur, vrai serveur, Chromium** :
  - **phases affichées** dans le nouvel ordre ;
  - **dates clés** dans l'ordre ;
  - **calculateur** : 2 400 et 2 400 donnent « 2 600 € par mois » ; le montant est reporté, enregistré à 2600.00, et aucun champ du calculateur ne part avec le profil ;
  - **aucune erreur** dans la console.
- **Rust** : `cargo fmt --check`, clippy `-D warnings` et tests propres.

## 6. Limites

- **Calendrier type.** Les délais réels dépendent du vendeur, de la banque et du notaire. Les dates restent indicatives et suivent la date cible saisie.
- **Achat sur plan.** Entre le contrat de réservation et l'acte, il peut s'écouler plus de 3 mois. La feuille de route garde le même calendrier, ce qui est prudent pour le financement.
- **Cases déjà cochées.** Les étapes gardent leur identifiant. Une étape cochée avant cette version (par exemple « Mettre La Banque Postale en concurrence ») reste cochée : revoyez-la si elle avait été faite sur des simulations d'avant la recherche.
