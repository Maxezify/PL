# v0.8.8 — Nouvelle passe find-skills et audit complet du projet

Date : 7 décembre 2026. Version : 0.8.8 (pas encore publiée : l'audit y est intégré). Fait suite à [la feuille de route dans l'ordre réel d'un achat](RECHERCHE-2026-12-07-feuille-de-route-chronologie.md).

## 1. La demande

> « J'aimerais que tu refasses une passe avec find-skills. Que tu cherches avec rigueur si tu as bien tout ce qu'il faut sur le projet. Puis fais un audit complet de l'ensemble du projet pour bien être sûr que tout est bon. Sois rigoureux. »

**Réponse courte.** Quatre skills manquaient ; ils sont installés après contrôle. L'audit a trouvé **neuf défauts réels**, tous corrigés. Chaque correction a d'abord été prouvée par un test qui échouait, puis passait. Aucun ne touchait les calculs de prix ou de crédit déjà vérifiés. Le plus sérieux : une annonce contenant « Livraison – T4 2027 » (tiret long) faisait planter son enregistrement. Deux règles de crédit datées ont aussi été mises à jour : le PTZ (vote du Sénat du 24/11/2026) et la limite HCSF de 27 ans en achat sur plan.

## 2. Ce qui a été trouvé et corrigé

| # | Domaine | Constat | Correction | Preuve |
|---|---|---|---|---|
| 1 | Dépendances | `serde_json` 1.0.154 touché par deux failles publiées la veille ([RUSTSEC-2026-0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html) : dépassement de pile ; [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html) : JSON non validé). La restauration d'une sauvegarde lit du JSON fourni par l'utilisateur. | 17 mises à jour de correctifs, dont `serde_json` 1.0.157 et `pin-project-lite` 0.2.19 (la 0.2.18 était retirée de crates.io) | `crates/domain/tests/sauvegarde_json_hostile.rs` ; `cargo audit` : 0 faille |
| 2 | Application Windows | `src-tauri/Cargo.lock` absent : chaque compilation de la CI prenait les dernières versions publiées, jamais auditées | Fichier généré, audité (0 faille) et versionné ; CI en `--locked` ; `tauri-cli` épinglé à `=2.13.0`, même version mineure que la bibliothèque | `scripts/tests/versions.test.mjs` |
| 3 | CI | Jeton GitHub avec les droits par défaut et conservé dans le dépôt cloné | Droits minimaux par tâche, `persist-credentials: false` (skill `github-actions-hardening`) | Relecture du YAML |
| 4 | Serveur | **Plantage** sur « Livraison – 4e trimestre 2027 », « État – Très bon état » ou « Avancement – Travaux » : le texte était coupé au milieu du tiret long, qui occupe 3 octets. La capture de l'annonce et le reclassement de toutes les annonces échouaient. | Fonction commune `value_after_label_separator`, utilisée aux 3 endroits | Test rouge puis vert ; test aléatoire de 4 000 textes sur toutes les fonctions d'analyse, qui détecte le défaut si on retire la correction |
| 5 | Extension | Elle ouvrait **n'importe quelle adresse** renvoyée par un moteur local, et s'appairait à n'importe quelle page locale | Collecte ouverte seulement vers un portail reconnu (liste lue dans `host_permissions`, HTTPS, sans identifiants) ; moteur accepté seulement sur `127.0.0.1` ou `localhost` | `extension/tests/crawl.test.mjs` : hameçonnage, `http:`, domaine sosie, `javascript:`, `file:`, `chrome:` refusés |
| 6 | Interface | Aucune politique de sécurité du contenu (CSP) | En-tête CSP strict (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`…) et `nosniff` sur chaque fichier ; script de thème sorti de la page | `scripts/tests/csp.test.mjs` ; navigateur : un `<script>` et un `onerror` injectés sont bloqués |
| 7 | Sauvegarde | Une sauvegarde de plus de 2 Mo (avec isochrones) était refusée à la restauration (« 413 ») | Limite portée à 64 Mio pour cette seule route | Test d'une sauvegarde de plus de 4 Mo : 413 avant, 200 après |
| 8 | Accessibilité | 207 défauts WCAG 2.2 AA (axe-core, 8 onglets × 2 thèmes) : contrastes trop faibles, cases sans nom, colonnes du graphique VEFA, barre de progression, liste ; lignes cliquables inaccessibles au clavier | Couleurs du thème clair assombries dans la même teinte ; noms accessibles ; lignes focalisables, activables avec Entrée ou Espace, focus conservé | `scripts/tests/ui.browser.test.mjs` : **0 défaut** sur les 9 onglets, thèmes clair et sombre |
| 9 | Dépôt | Rien n'empêchait de commiter la clé privée de signature des mises à jour | `.gitignore` : `*.pem` et `*.key` ignorés, sauf la clé publique | `scripts/tests/secrets.test.mjs` |

Le test du 13e mois versé en deux fois (v0.8.8) ne cherchait que des mots dans le code. Il fait maintenant le calcul dans un vrai navigateur : 2 400 × 12 + (1 200 + 1 200) donne 2 600 €, et l'enregistrement n'envoie que le revenu mensuel.

## 3. Passe find-skills

### Méthode

- Outil : [vercel-labs/skills](https://github.com/vercel-labs/skills), CLI 1.10.1 (dernière version), skill `find-skills` inchangé depuis la v0.8.7, envoi de statistiques coupé.
- **63 recherches**, une par besoin du projet : Tauri (sécurité, mises à jour), axum, tokio, SQLite et migrations, tests et sécurité Rust, cargo, extension Chrome et Manifest V3, Playwright et tests de bout en bout, JavaScript sans framework, CSS, design, accessibilité et WCAG, thème sombre, performance, revue et audit de sécurité, OWASP, XSS, chaîne d'approvisionnement, secrets, GitHub Actions, publication et signature, installeur Windows, cartes (Leaflet, GeoJSON), français, finance, crédit immobilier, immobilier, documentation, revue de code, refactorisation, TDD, dépendances, API, validation des données, i18n, éthique de la collecte, vie privée et RGPD.
- Pour chaque candidat :
  - lecture des audits publiés par skills.sh (Gen Agent Trust Hub, Socket, Snyk, Runlayer, ZeroLeaks) ;
  - puis lecture **intégrale** des fichiers, scripts compris, avec recherche de consignes ou caractères cachés.
- Après installation :
  - chaque copie de `.claude/skills/` est comparée octet par octet à la version relue ;
  - commits figés dans `skills-lock.json` ;
  - licences dans `docs/licences-skills/`.

### Limites (non contournées)

- `www.skills.sh` (classement général, audits affichés à l'installation) est bloqué par le réseau de cet environnement. Les audits ont été lus par l'API de `skills.sh`.
- L'API GitHub est refusée : le nombre d'étoiles des dépôts n'a pas pu servir de critère de réputation. Seuls l'éditeur et le nombre d'installations ont servi.

### Skills déjà installés (v0.8.7)

Les 5 skills déjà installés sont identiques à leur dernière version publiée, et leurs copies n'ont pas été modifiées :

- `chrome-extensions` ;
- `playwright-best-practices` ;
- `systematic-debugging` ;
- `verification-before-completion` ;
- `rust-best-practices`.

Runlayer signale le script `find-polluter.sh` de `systematic-debugging` (injection de commande). Après relecture, il met ses variables entre guillemets et ne sert qu'aux projets testés avec npm, ce qui n'est pas le cas ici. Risque faible, skill conservé.

### Décisions

| Skill | Éditeur | Décision | Raison |
|---|---|---|---|
| `test-driven-development` | obra/superpowers | **Installé** | Référencé par `systematic-debugging` mais absent ; méthode suivie pour chaque correction ci-dessus (test rouge d'abord) |
| `github-actions-hardening` | github/awesome-copilot | **Installé** | La CI manipule la clé de signature ; a conduit aux corrections 2 et 3 |
| `accessibility` | addyosmani/web-quality-skills | **Installé** | Recommande axe-core, qui a trouvé les 207 défauts |
| `web-design-guidelines` | vercel-labs/agent-skills | **Installé** | Règles intégrées au skill et figées par une empreinte SHA-256, vérifiée. Pas de fichier LICENSE : licence MIT déclarée dans le README, notée dans `docs/licences-skills/` |
| `security-review` | getsentry/skills | Non installé | Signalé par Socket et Runlayer. Relu : les passages signalés sont des exemples pédagogiques, rien n'instruit l'agent. Mais 227 Ko surtout consacrés à Python, Django et Docker, absents ici. Ses parties utiles (injection, en-têtes, secrets) ont servi à l'audit |
| `rust-review` | trailofbits/skills | Non installé | Greffon qui lance environ 13 sous-agents par exécution et vise le code `unsafe`, le FFI et la concurrence : le projet n'a aucun bloc `unsafe`. Ses classes de défauts ont été appliquées à la main, dont « découpe de chaîne hors d'une frontière de caractère », qui a trouvé le défaut 4 |
| `supply-chain-risk-auditor` | trailofbits/skills | Non installé | Ne traite que npm, PyPI et Go ; le projet est en Rust : `cargo audit` à la place |
| `security-and-hardening` | addyosmani/agent-skills | Non installé | Signalé « moyen » par Snyk et Runlayer ; liste générique qui recoupe `security-review` |
| `node` | mcollina/skills | Non installé | Bonnes pratiques de serveur Node.js ; ici, le JavaScript tourne dans le navigateur et dans l'extension |
| Skills Tauri (sécurité, mises à jour, permissions) | divers, 825 installations au plus | Non installés | L'application Tauri n'expose aucune commande et n'utilise pas le système de mise à jour de Tauri ; sa configuration a été vérifiée à la main |
| Skills « finance », « crédit immobilier », « français » | divers | Non installés | Aucun ne porte sur le droit français du crédit ; les règles restent vérifiées sur les sources officielles |
| Skills « stealth », contournement anti-robots | divers | **Exclus** | Contourner les protections des sites est hors de question |

## 4. Audit

### Compilation, dépendances, CI

- `cargo audit` sur les deux fichiers de verrouillage :
  - 0 faille après les mises à jour ;
  - restent des avertissements sans correctif disponible :
    - `chrono` n'est plus maintenu ([RUSTSEC-2026-0543](https://rustsec.org/advisories/RUSTSEC-2026-0543.html), remplaçants conseillés : `jiff` ou `time`) ;
    - `atomic-polyfill` n'est plus maintenu ;
    - 27 alertes « unsound » sur `heapless` 0.6 à 0.8, tirées par `rstar` (via `geo`).
- Les 27 alertes `heapless` concernent `Deque`, `IndexMap`, `HistoryBuf`, `SortedLinkedList`, les `pool`, `spsc` et `Vec::IntoIter`. `rstar` n'utilise que `binary_heap` : aucune n'est atteinte.
- Historique git : aucune vraie clé. Les correspondances sont de la documentation et deux chaînes factices dans un test.
- Les numéros de version concordent aux 6 endroits où ils figurent (test ajouté).

### Sécurité (serveur, Tauri, extension, interface, mises à jour)

Vérifié sans défaut :

- serveur :
  - contrôle de l'hôte (DNS rebinding), Fetch Metadata, jeton local, CORS, écoute sur 127.0.0.1 seulement ;
  - liste d'adresses autorisées pour `/api/open-external` ;
  - ouverture du dossier de données par un chemin fixe ;
- mises à jour :
  - téléchargement limité à GitHub ;
  - manifeste obligatoire, SHA-256 et signature Ed25519 ;
  - retour à une version antérieure refusé ;
  - sauvegarde avant installation ;
- Tauri : la page distante n'a aucune capacité d'appel natif (IPC) ;
- échappement : page de lancement de collecte, interface, popup et bandeau de l'extension ;
- fuzz de l'API (`api_fuzz.py`) : 1 925 requêtes malformées, **0 erreur 500** ;
- tests aléatoires en Rust :
  - toutes les fonctions d'analyse de texte du serveur (4 000 assemblages de libellés réels, accents, tirets longs, €, m²) ;
  - noms de programme et adresses de `scoring`.

### Application de bout en bout

- Vrai navigateur, sur le vrai serveur et une base vide :
  - les 9 onglets et la fiche d'une annonce, sans blocage CSP ni erreur JavaScript ;
  - une annonce piégée (`<img onerror>`, `<script>` dans 12 champs) s'affiche en texte, sans rien exécuter.
- Migration : le serveur actuel ouvre sans erreur cinq bases créées par d'anciennes versions (v0.7, v0.8.0, v0.8.4 et deux bases de test).
- Affichage à 1 080 × 700 avec 42 annonces : aucun débordement, dans les deux thèmes.

### Règles de crédit et chiffres datés

Les audits du 30/11 au 07/12 ont déjà vérifié sur les sources officielles :

- les droits de mutation par département ;
- la norme HCSF ;
- le PTZ ;
- Action Logement ;
- les plafonds BRS et TVA réduite ;
- les taux d'usure.

Cette passe porte sur ce qui a pu bouger depuis : **le budget 2027**.

| Sujet | État au 07/12/2026 | Dans l'application |
|---|---|---|
| **Fin du PTZ** | La loi en vigueur fixe la fin au **31/12/2027**. Le Sénat a voté le 24/11/2026 sa prolongation au **31/12/2030**, l'un des amendements ayant reçu l'avis favorable du Gouvernement. Le vote sur l'ensemble du budget au Sénat est prévu le 9 décembre, puis le texte doit encore être définitivement adopté et promulgué. Sources : [uni-immobilier](https://www.uni-immobilier.fr/pret-a-taux-zero-ptz/), [Cafpi](https://www.cafpi.fr/credit-immobilier/actualites/pret-a-taux-zero-prolonge-jusqu-en-2030-et-ouvert-a-chaque-naissance-ce-que-ca-change-pour-vous), [Selectra](https://selectra.info/finance/actualites/marche/ptz-chaque-naissance-senat-prolongation), [Immover](https://immover.fr/journal/actualites/budget-2027-senat-lmnp-ptz-jeanbrun-vote-9-decembre/), [groupe-immo9](https://actualites.groupe-immo9.com/montpellier/ptz-2030-prolongation-senat-plf-2027) | **Mis à jour.** La date retenue reste le 31/12/2027. La date clé et l'alerte « offre après la fin du PTZ » mentionnent la prolongation votée par le Sénat, « pas encore définitive » (auparavant : « annoncée mais pas votée ») |
| **PTZ « parentalité »** (PLF 2027, art. 7) | Lève la condition de primo-accession pour les parents d'un jeune enfant. Toujours en discussion. Sources : [projet de loi](https://www.assemblee-nationale.fr/dyn/17/textes/l17b3210_projet-loi.pdf), [Legifiscal](https://www.legifiscal.fr/actualites-fiscales/4669-plf-2027-pret-taux-zero-parentalite-familles-agrandissent.html) | Rien à changer : vous êtes primo-accédant, le PTZ vous est déjà ouvert |
| **Droits de mutation** | Le budget 2027 ne modifie pas l'article 1594 D du CGI. La hausse de 2025 court jusqu'au 31/03/2028, et les primo-accédants en sont exonérés. Aucun changement automatique au 1er janvier 2027. Sources : [cpim.fr](https://www.cpim.fr/droits-mutation-immobilier-2026/), [mesfraisnotaire](https://www.mesfraisnotaire.fr/actualites/hausse-dmto-janvier-2027-pas-automatique) | Inchangé (taux déjà vérifiés par département) |
| **Norme HCSF** | Maintenue le 15/09/2026 : 35 % d'endettement assurance comprise, 25 ans, 20 % de dérogations. Sources : [Journal de l'Agence](https://www.journaldelagence.com/1413704-credit-immobilier-35-dendettement-25-ans-maximum-les-regles-du-hcsf-ne-bougent-pas), [Cafpi](https://www.cafpi.fr/credit-immobilier/actualites/le-hcsf-maintient-les-regles-du-credit-immobilier-en-2026-ce-que-ca-change-pour-vous) | Inchangé |
| **27 ans en achat sur plan** | 25 ans de remboursement, plus un différé de 2 ans au plus quand l'entrée dans le logement suit l'octroi du crédit. Sources : [HCSF](https://www.economie.gouv.fr/hcsf/mesures/mesure-relative-loctroi-de-credits-immobiliers) (non lue directement : le site refuse les robots), [Manda](https://www.manda.fr/ressources/articles/le-haut-conseil-de-stabilite-financiere), [Legifiscal](https://www.legifiscal.fr/actualites-fiscales/3028-partir-1er-janvier-prets-immobiliers-ne-pourront-depasser-25-ans.html) | **Ajouté.** Noté « non géré » dans l'audit du 30/11. Avec plus de 24 mois de préfinancement sur un prêt de 25 ans, le simulateur VEFA prévient que le crédit dépasse 27 ans et ne peut passer qu'en dérogation. L'onglet VEFA explique la règle, source HCSF à l'appui |

## 5. Tests

| Suite | Résultat |
|---|---|
| `cargo fmt` (racine et `src-tauri`) | conforme |
| `cargo clippy --workspace --all-targets -D warnings` | 0 avertissement |
| `cargo test --workspace` | 143 tests, 0 échec |
| `node --test scripts/tests/*.test.mjs extension/tests/*.test.mjs` | 139 tests, 0 échec, dont les tests dans un vrai Chromium (extension chargée, interface) |
| Interface dans le navigateur avec axe-core (`AXE_CORE_PATH`) | 5 tests sur 5 |

Pour lancer le test d'accessibilité : `AXE_CORE_PATH=<chemin>/axe-core/axe.min.js node --test scripts/tests/ui.browser.test.mjs`. Il faut d'abord exécuter `cargo build -p maxence-immo-server`. Sans axe-core, ce test est ignoré et le signale.

## 6. Ce qui reste

- **PTZ après 2027** : à revoir après la promulgation du budget 2027 (fin décembre au plus tôt) pour passer la date de fin au 31/12/2030 si elle est confirmée.
- **`chrono`** n'est plus maintenu : migration vers `jiff` ou `time` à prévoir (aucune faille connue aujourd'hui).
- **Mises à jour majeures** de dépendances en attente : à faire à part, avec leurs propres tests.
- **Moteur local usurpé** : un programme déjà installé sur l'ordinateur pourrait se faire passer pour le moteur auprès de l'extension. L'extension n'ouvre plus que des portails reconnus. Le reste suppose un ordinateur déjà compromis, hors de portée de l'application.
- **Règles de La Banque Postale** pendant le chantier (durée maximale de préfinancement, différé total) : toujours absentes de son site, à faire préciser par écrit.
