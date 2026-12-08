# Audit du mode courtier (v0.9.1, 08/12/2026)

Cet audit relit le mode courtier ajouté en v0.9.0 : chaque règle de droit citée, le moteur de calcul, les écrans et les courriers. Les défauts trouvés sont corrigés, et chaque correction est couverte par un test écrit avant elle et vu en échec.

## 1. Règles de droit relues sur les textes

En v0.9.0, l'article L519-6 n'avait pas pu être lu : la règle venait de sources secondaires concordantes. Cette fois, Légifrance a pu être consulté. Les autres sources de l'audit précédent (Banque de France, service-public.fr, Caisse d'Épargne, ANIL) n'ont pas été rouvertes.

| Règle | Texte | Ce que dit le texte (version en vigueur au 08/12/2026) | État dans l'application avant l'audit |
|---|---|---|---|
| Rien à payer avant le versement des fonds | [CMF, art. L519-6](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000022436309) | Interdiction de percevoir provision, commission, frais de recherche, de démarches, de dossier ou d'entremise avant le versement effectif des fonds prêtés. Version du 20/11/2026 (ordonnance n° 2025-880, art. 90) : l'interdiction est **maintenue** ; l'article ajoute seulement une règle sur la rémunération du personnel des intermédiaires. | Exact. La réforme n'était pas mentionnée : elle l'est maintenant. |
| Exception : le conseil indépendant | [CMF, art. L519-6-1](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000032298066) ; [Code de la consommation, art. L313-14 et L313-15](https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006069565/LEGISCTA000032222201/) | Par dérogation à L519-6, le conseil indépendant peut être payé par le client. Il n'est « indépendant » que s'il porte sur un nombre suffisant de contrats du marché, et il n'est payé que par l'emprunteur, jamais par un prêteur. | **Inexact** : « service de conseil indépendant, distinct du courtage, dont le prix est convenu par écrit à l'avance ». La condition « distinct du courtage » n'existe pas, et l'article n'était pas cité. |
| Accord écrit sur les frais | [CMF, art. R519-26](https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000039324564) | Avant toute opération et avant tout travail ou conseil préparatoire, l'intermédiaire convient avec le client, par écrit ou sur un autre support durable, des frais et de sa rémunération. Pour un crédit immobilier, il précise s'il est payé par le prêteur, et combien ou selon quel calcul. Il rappelle aussi l'article L519-6. Pour le conseil indépendant, le prix est indiqué par écrit avant le contrat. | **Inexact** : l'accord était placé « avant le contrat de crédit », c'est-à-dire bien trop tard. Le texte non plus n'était pas cité. |
| « Le mandat est un écrit obligatoire » | aucun texte trouvé sous cette forme | L'obligation écrite porte sur les frais et la rémunération (R519-26). | Formule remplacée par la règle exacte. |
| Acceptation de l'offre au 11e jour, offre maintenue 30 jours | [Code de la consommation, art. L313-34](https://www.legifrance.gouv.fr/codes/section_lc/LEGITEXT000006069565/LEGISCTA000032222201/) | L'emprunteur ne peut accepter l'offre que 10 jours après l'avoir reçue ; le prêteur la maintient au moins 30 jours. | Exact. Le texte est désormais cité. |

`www.legifrance.gouv.fr` est ajouté aux sites officiels que l'application accepte d'ouvrir : chaque texte cité devient un lien cliquable.

## 2. Moteur de calcul

| Contrôle | Méthode | Résultat |
|---|---|---|
| Honoraires, prix maximal, TAEG global et TAEG du prêt principal | Programme Python écrit à part (il reprend le recalcul indépendant de l'audit des enveloppes et ajoute les honoraires). 8 profils × 4 enveloppes = 32 enveloppes : estimation par défaut, mandat à 2 490 €, mandat à 0 €, gros revenus (plafond de 5 000 €), petit apport, 20 ans, plus de 36 ans, foyer de 6 personnes. | Honoraires : écart maximal 0,01 €. Prix maximal : 0,98 €. TAEG : 0,00 point. |
| Bornes des champs | API réelle | 20 000,01 € et −1 € refusés, avec un message clair ; une valeur non booléenne est refusée. |
| Petit prêt et usure | Plan d'un bien à 160 000 € avec un prêt de 11 606 € | **Défaut** : le TAEG passait à 6,00 % (usure à 5,40 %) à cause de 2 126 € de frais fixes, honoraires minimum compris. L'alerte disait seulement « passez en délégation d'assurance », piste qui ne suffit pas. |

**Correction** : l'enveloppe et le plan d'un bien partagent désormais la même règle du « petit prêt » (frais fixes d'au moins 5 % du prêt). L'alerte chiffre ces frais, nomme le courtier et donne les bonnes pistes : négocier ses honoraires ou le minimum des frais de dossier, quitter le mode courtier, ou acheter sans prêt.

## 3. Écrans et courriers

| Défaut | Correction |
|---|---|
| La feuille de route affichait la règle d'estimation par défaut (« 1 %, 1 500 €, 5 000 € ») même quand les barèmes étaient modifiés. | La règle est lue dans les barèmes affichés. |
| La note du modèle d'offre « courtier » (onglet Banques) affichait elle aussi la règle par défaut. | Même correction. |
| Avec un mandat saisi à 0 € (courtier payé par les banques), le guide affichait « Aucun prêt dans le plan affiché », et la feuille de route « aucun honoraire tant que votre plan ne comporte pas de prêt ». | Le texte dit maintenant 0 € et demande de vérifier le montant. Il rappelle qu'un courtier qui ne facture rien est payé par les banques et doit dire combien (R519-26). |
| La feuille de route annonçait un montant d'honoraires pré-rempli dans l'onglet Banques. Ce montant peut venir d'une autre enveloppe que celle du comparateur. | La phrase ne cite plus de montant et demande de le corriger s'il diffère du mandat. |
| « Avant l'obtention effective du prêt » (onglet Banques, étape de concurrence). | « Avant le versement effectif des fonds prêtés », la formule du texte. |
| Courrier « Points à faire écrire dans le mandat » : « information sur toute rémunération que vous recevriez des banques ». | « Le montant de toute rémunération que vous recevriez des banques pour ce prêt, ou son mode de calcul (article R519-26) ». |

Contrôle dans Chromium, sans contacter aucun site réel :

- Onglets Crédit, Banques, Feuille de route et Vue d'ensemble, en thème clair et sombre : aucune erreur JavaScript, aucune violation de la politique de sécurité du contenu.
- Aucun texte interdit (« undefined », « NaN », anciennes formules).
- Accessibilité WCAG 2.2 AA (axe-core) : aucun défaut une fois l'affichage stabilisé.
- Le guide s'ouvre et se ferme au clavier, et le lien suivant reçoit le focus visible.
- Les 10 liens Légifrance du guide passent par l'ouverture contrôlée du serveur.
- Barèmes passés à 1,5 %, 1 000 € et 6 000 € : le profil, le guide, la feuille de route et le modèle d'offre suivent.
- Mandat à 0 € : aucun « aucun prêt ».

## 4. Intégration continue

L'action de publication `softprops/action-gh-release` passe de la v2.6.2 (Node 20, plus maintenue) à la v3.0.5 (Node 24), toujours épinglée par empreinte : `88b783939ccdbabad21b9a37510aed7fad5f2e60`, commit du mainteneur du 29/11/2026.

Les entrées utilisées (`tag_name`, `name`, `make_latest`, `generate_release_notes`, `files`) sont inchangées en v3. Une relance du même numéro de version remplace désormais les notes générées au lieu de les dupliquer.

## 5. Tests ajoutés

- Rust : `small_loan_plan_blames_fixed_fees_and_the_broker_for_the_usury_breach`.
- JavaScript : règles citées et liens Légifrance, honoraires à 0 € (guide) ; règle des barèmes, R519-26 et L519-6-1 (feuille de route) ; note du modèle d'offre et fiche de l'annuaire (Banques).
- Navigateur : section « Règles » avec R519-26 et L519-6-1, et ouverture d'un lien Légifrance par le serveur.
