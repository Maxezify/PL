# v0.8.7 — Skills d'agent (vercel-labs/skills) et collecte interrompue

Date : 5 décembre 2026. Version : 0.8.7. Fait suite à [v0.8.6](RECHERCHE-2026-12-05-logic-immo-audit-fusion.md).

## 1. L'outil

[vercel-labs/skills](https://github.com/vercel-labs/skills) est un gestionnaire de « skills » pour agents de code.

- **Un skill :** un dossier `SKILL.md` + références, que l'agent lit quand la tâche s'y prête.
- **Annuaire :** skills.sh.
- **Commandes :** `npx skills find` (recherche), `add` (installation), `update`, `install` (restauration depuis `skills-lock.json`).

**Utilisation ici :**

- CLI épinglé en version 1.10.1.
- Télémétrie coupée (`DISABLE_TELEMETRY=1 DO_NOT_TRACK=1`). La recherche n'envoie que les mots cherchés.
- Le domaine skills.sh a été autorisé dans l'environnement cloud. Node a dû être lancé avec `NODE_USE_ENV_PROXY=1`, faute de quoi la recherche ne passait pas par le proxy et ne trouvait rien.

## 2. Skills évalués

Requêtes : rust, tauri, chrome extension, playwright, web scraping, code review, axum, accessibility, security review, debugging, verification, french.

| Skill (source) | Installations | Décision | Raison |
|---|---|---|---|
| `chrome-extensions` (GoogleChrome/modern-web-guidance) | 22 k | **Gardé** | Source officielle Chrome. Couvre exactement le service worker MV3 de l'extension. |
| `playwright-best-practices` (currents-dev) | 116 k | **Gardé** | Tests navigateur ; chargement de la vraie extension dans Chromium. |
| `systematic-debugging` (obra/superpowers) | 361 k | **Gardé** | Méthode : reproduire, cause racine, test rouge avant correction. |
| `verification-before-completion` (obra/superpowers) | 302 k | **Gardé** | Rien n'est annoncé « réglé » sans la commande qui le prouve. |
| `rust-best-practices` (apollographql/skills) | 25 k | **Gardé** | Règles Rust (clippy, erreurs, clones) pour le serveur. |
| `security-review` (getsentry/skills) | 26 k | Non installé | Bonne qualité, mais fait doublon avec la revue de sécurité intégrée à Claude Code. |
| `code-review` (mattpocock/skills) | 973 k | Non installé | Doublon de la revue de code intégrée. |
| `tauri-v2` (nodnarbnitram) | 9 k | Non installé | Centré sur les commandes IPC et le mobile. L'application Tauri n'est ici qu'une coque (`core:default`, aucune commande). |
| `playwright-cli` (microsoft) | 237 k | Non installé | Pilotage interactif d'un navigateur. Les tests utilisent déjà la bibliothèque Playwright. |
| `playwright-stealth-verify` | 148 k | **Exclu** | Contournement des protections anti-robots : contraire aux règles du projet. |
| Skills de « web scraping » (jamditis, scrapy) | 2–6 k | **Exclus** | Peu utilisés, risque de techniques de contournement. La collecte passe par ton navigateur, pas par un robot. |
| `accessibility` (addyosmani/web-quality-skills) | 78 k | Non installé | Pas relu en détail. Piste possible pour l'interface. |

## 3. Contrôle avant installation

Un skill s'exécute avec les mêmes droits que l'agent. Chaque skill gardé a donc été contrôlé avant installation :

1. **Lecture :**
   - chaque `SKILL.md` lu en entier ;
   - les deux scripts lus en entier (`find-polluter.sh`, exemple `condition-based-waiting-example.ts`) : aucun n'est exécuté par le projet ;
   - les références les plus utiles lues : service worker, tests d'extension.
2. **Recherche automatique :**
   - consignes cachées (« ignore previous… », envoi de données, `curl | sh`, etc.) : **aucune** ;
   - caractères Unicode invisibles : **aucun**.
   - Les hôtes cités ne sont que des exemples de code.
3. **Installation :**
   - avec `--copy`, de vrais fichiers plutôt que des liens symboliques, qui fonctionnent mal sous Windows ;
   - dans `.claude/skills/` ;
   - chaque copie installée est **identique** à la copie relue (`diff -r`) ;
   - versions épinglées par commit dans `skills-lock.json`.
4. **Licences** (MIT, Apache 2.0) : copiées dans [`docs/licences-skills/`](licences-skills/).

## 4. Résultats concrets

### Bug trouvé grâce à `chrome-extensions` : la collecte « En cours » pour toujours

**Règle du skill :** dans une extension MV3, le service worker peut être arrêté à tout moment. Il ne faut rien garder d'important seulement en mémoire.

**Constat :** toute la collecte assistée vivait dans une variable en mémoire (`activeCrawl`). Chrome arrête le service worker :

- après ~30 s d'inactivité ;
- quand l'extension est rechargée ou mise à jour, ce qui arrive après une mise à jour de l'application ;
- au redémarrage du navigateur.

Dans ces cas, la collecte s'arrêtait sans prévenir :

- l'application affichait « En cours » indéfiniment ;
- le bandeau de la fenêtre de collecte restait figé sur « COLLECTE ASSISTÉE EN COURS » ;
- ses boutons Pause / Arrêter ne faisaient plus rien.

**Reproduction avec `playwright-best-practices`.** Le skill montre comment charger la vraie extension dans Chromium. La reproduction se fait ainsi :

1. la vraie extension est chargée, avec le vrai serveur de l'application ;
2. le portail est simulé localement, et Chromium est bloqué sur 127.0.0.1 : aucun site réel n'est contacté ;
3. une collecte démarre ;
4. le service worker est arrêté pendant l'ouverture d'une fiche.

Résultat : 25 s plus tard, la collecte est toujours « running — Ouverture annonce 1/3 ».

**Correction :**

- **Trace de la collecte :**
  - chaque collecte laisse une trace dans `chrome.storage.local`, une clé par collecte ;
  - ce stockage survit aux arrêts et aux rechargements, contrairement à `chrome.storage.session` ;
  - la trace est effacée quand la collecte se termine normalement.
- **Au démarrage du service worker**, une trace sans collecte vivante est close :
  - dans l'application : statut « Erreur » avec le motif « Collecte interrompue : Chrome a arrêté l'extension pendant la collecte (arrêt automatique après inactivité, rechargement ou mise à jour de l'extension, redémarrage du navigateur). Les fiches déjà enregistrées sont conservées ; relancez la collecte depuis l'application. » ;
  - sur le bandeau de la fenêtre restée ouverte : titre « COLLECTE INTERROMPUE », la même raison, un seul bouton « Fermer ».
- **Cas particuliers :**
  - collecte déjà arrêtée ou terminée depuis l'application : rien n'est changé ;
  - application fermée : nouvel essai au réveil suivant ;
  - trace de plus de 24 h : oubliée.
- **Après un rechargement de l'extension :**
  - le script de la page ne répond plus, et son bandeau est remplacé en texte seul ;
  - le script n'est pas réinjecté, ce qui relancerait la capture automatique.

**Bandeau, deux défauts corrigés au passage :**

- une collecte **arrêtée** s'affichait « COLLECTE ASSISTÉE EN COURS » ;
- une collecte **terminée** gardait un bouton « Arrêter », qui la faisait passer de « terminée » à « arrêtée » dans l'application.

Une collecte close n'a plus qu'un bouton « Fermer ».

### Méthode : `systematic-debugging` et `verification-before-completion`

- **Test écrit avant la correction**, et vu en échec pour la bonne raison : « la collecte interrompue n'est jamais close ».
- **Rouge-vert vérifié :**
  - correction retirée : échec ;
  - correction remise : réussite.
- **Instabilité observée (1 passage sur 3), cause cherchée avant de toucher au code :**
  - c'était le test qui vérifiait l'effacement de la trace trop tôt ;
  - il attend maintenant la condition elle-même, sans délai fixe (technique du skill) ;
  - ensuite : 8 passages sur 8.

### `rust-best-practices`

- **clippy** avec les règles de performance du skill (`perf`, `redundant_clone`, `needless_collect`, `large_enum_variant`) : un seul clone inutile dans le code de production, corrigé.
- **`unwrap()` / `expect()` hors tests :**
  - 4 au total ;
  - tous sur une valeur garantie (longueur vérifiée juste avant, dates fixes) ou au lancement de l'application Tauri ;
  - rien à corriger.
- **Le reste** (gestion d'erreurs, emprunts) suit déjà les règles du skill.

## 5. Vérifications

- **Tests JS : 118/118**, dont 6 nouveaux (3 dans le navigateur, 3 unitaires).
  - **Navigateur, vraie extension dans Chromium :**
    - arrêt du service worker en pleine collecte, puis clôture dans l'application et sur le bandeau ;
    - collecte normale : trace écrite au départ, effacée à la fin, jamais signalée « interrompue » ;
    - bandeau orphelin remplacé en texte seul : un motif contenant du HTML reste du texte.
  - **Unitaires, un cas par réponse de l'application :**
    - arrêtée, terminée, en pause captcha ;
    - 404 (application redémarrée), 426 (extension refusée), 500 ;
    - application fermée ;
    - trace trop ancienne, collecte vivante.
- **Vrai serveur de l'application :** après l'arrêt du service worker, la collecte passe en « error » avec le motif, et le bandeau affiche « Collecte interrompue » avec le seul bouton « Fermer ».
- **Rust :** tests, clippy `-D warnings` et `cargo fmt --check` propres.

## 6. Limites

- **Rechargement de l'extension non testé de bout en bout.** En navigateur automatisé, Chromium désactive l'extension après `chrome.runtime.reload()`. Ce qui est couvert :
  - l'arrêt du service worker, de bout en bout ;
  - le remplacement du bandeau orphelin, à part.
- **Durée de vie des traces.** Le rechargement repose sur le fait que `chrome.storage.local` survit aux rechargements et mises à jour (comportement documenté par Chrome).
- **Les skills ne remplacent pas la connaissance du domaine :**
  - rien sur le crédit immobilier, les portails ou le français ;
  - ils améliorent la méthode et les tests, pas les règles métier.
- **Taille.** `playwright-best-practices` pèse ~0,9 Mo, en grande partie des références (React, Angular…) sans usage ici. Seules les descriptions sont chargées par défaut, et le reste n'est lu qu'au besoin.

## 7. Maintenance

```bash
DISABLE_TELEMETRY=1 NODE_USE_ENV_PROXY=1 npx -y skills@1.10.1 update -p -y
```

- **Mettre à jour :** commande ci-dessus. Relire ensuite le diff de `.claude/skills/` avant de committer.
- **Retirer un skill :** `npx skills remove <nom>`, ou supprimer son dossier et son entrée dans `skills-lock.json`.
