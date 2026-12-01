# Signer les mises à jour de Maxence-Immo

Depuis la v0.4.0, l'application refuse d'installer un installeur dont l'empreinte SHA-256 ne correspond pas au manifeste de la release.
La **signature** ajoute la preuve que la release a bien été produite avec **votre** clé : même si quelqu'un remplaçait l'installeur *et* le manifeste sur GitHub, l'application refuserait de l'exécuter.

## Principe

| Élément | Où il vit | Rôle |
|---|---|---|
| Clé privée Ed25519 | Secret GitHub `UPDATE_SIGNING_KEY` + votre sauvegarde hors ligne | La CI signe `version + commit + SHA-256 de l'installeur` |
| Clé publique Ed25519 | Fichier `keys/update-signing-public.pem` du dépôt | Compilée dans l'application, qui vérifie la signature |

Garde-fous automatiques :
- la CI vérifie que le secret correspond bien à la clé publique du dépôt, sinon le build échoue (aucune release inutilisable n'est publiée) ;
- si la clé publique est présente mais le secret absent, le build échoue aussi ;
- l'application refuse toute version antérieure à celle installée (anti-retour arrière).

## Étape 1 — Générer la paire de clés (sur votre PC, une seule fois)

Ouvrez **Git Bash** (installé avec Git pour Windows, il contient OpenSSL), **hors du dossier du dépôt** :

```bash
mkdir -p ~/maxence-immo-cles && cd ~/maxence-immo-cles
openssl genpkey -algorithm ed25519 -out update-signing-private.pem
openssl pkey -in update-signing-private.pem -pubout -out update-signing-public.pem
```

Vous obtenez deux fichiers :
- `update-signing-private.pem` : **secret**. Ne le commitez jamais, ne le collez dans aucune conversation.
- `update-signing-public.pem` : public, il sera publié dans le dépôt.

**Sauvegardez la clé privée** (gestionnaire de mots de passe ou clé USB). Si elle est perdue, voir « Changer de clé » plus bas.

## Étape 2 — Déclarer le secret sur GitHub (avant l'étape 3)

1. Sur GitHub : dépôt **Maxezify/PL** → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**.
2. **Name** : `UPDATE_SIGNING_KEY`
3. **Secret** : le contenu complet du fichier privé, lignes `-----BEGIN PRIVATE KEY-----` et `-----END PRIVATE KEY-----` comprises. Pour l'afficher :
   ```bash
   cat ~/maxence-immo-cles/update-signing-private.pem
   ```
4. **Add secret**.

À partir de là, chaque build signe déjà ses releases (champ `signature` dans `update-manifest.json`), sans encore l'imposer.

## Étape 3 — Publier la clé publique (active la vérification)

Collez le contenu de `update-signing-public.pem` **sous les lignes de commentaire** de `keys/update-signing-public.pem`, puis commitez et poussez sur `main` :

```bash
cat ~/maxence-immo-cles/update-signing-public.pem >> keys/update-signing-public.pem
git add keys/update-signing-public.pem
git commit -m "Active la signature des mises à jour"
git push origin main
```

La clé publique n'a rien de secret : vous pouvez aussi me la transmettre pour que je fasse ce commit.

## Ce qui se passe ensuite

1. Le build de ce commit signe la release et vérifie que la signature est valide avec la clé du dépôt.
2. Les applications installées **avant** ce build se mettent à jour une dernière fois avec la seule vérification SHA-256 (elles ne connaissent pas encore la clé).
3. À partir de cette version, **toute** mise à jour automatique exige une signature valide. La fenêtre « Mise à jour » affiche « empreinte SHA-256 + signature Ed25519 ».

## Si le build échoue à l'étape de signature

La signature est faite par `scripts/sign-update.mjs` (testé par `scripts/tests/sign-update.test.mjs`). Les défauts de copier-coller courants sont corrigés automatiquement (retours à la ligne Windows, espaces, guillemets, lignes recollées sur une seule ligne, corps base64 sans ses lignes `BEGIN/END`). Sinon, le build s'arrête avec un message qui décrit la **structure** du secret, sans jamais l'afficher :

| Code affiché | Cause | Correction |
|---|---|---|
| `PUBLIC_KEY_IN_SECRET` | Le secret contient la clé **publique** | Remplacer le secret par le contenu de `update-signing-private.pem` |
| `KEY_MISMATCH` | Clé privée valide, mais pas de la même paire que `keys/update-signing-public.pem` | Recopier la clé privée de la **même** paire (ou changer de clé, voir plus bas) |
| `TRUNCATED`, `INVALID_BASE64`, `MALFORMED_PEM`, `NOT_A_PRIVATE_KEY` | Secret tronqué ou abîmé lors du copier-coller | Recopier tout le fichier, lignes `BEGIN` et `END` comprises |
| `ENCRYPTED`, `OPENSSH`, `WRONG_ALGORITHM`, `WRONG_PEM_TYPE` | Clé protégée par mot de passe, générée par `ssh-keygen`, ou non Ed25519 | Regénérer la paire avec l'étape 1 |
| `SECRET_MISSING` | La clé publique est dans le dépôt mais le secret n'existe pas | Créer le secret (étape 2) |

Pour mettre à jour le secret : **Settings → Secrets and variables → Actions → `UPDATE_SIGNING_KEY` → Update**, puis relancer le build (**Actions → dernier build → Re-run all jobs**).

## Vérifier une release à la main (facultatif)

Téléchargez `update-manifest.json` de la release, puis dans Git Bash :

```bash
# Remplacez VERSION, COMMIT, SHA256 et SIGNATURE par les valeurs du manifeste
printf '%s' "maxence-immo-update:v1:VERSION:COMMIT:SHA256" > message.txt
echo "SIGNATURE" | base64 -d > signature.bin
openssl pkeyutl -verify -pubin -inkey ~/maxence-immo-cles/update-signing-public.pem -rawin -in message.txt -sigfile signature.bin
```

Résultat attendu : `Signature Verified Successfully`.

## Changer de clé (perte ou compromission)

1. Générez une nouvelle paire (étape 1).
2. Remplacez le secret `UPDATE_SIGNING_KEY` sur GitHub.
3. Remplacez le bloc de clé dans `keys/update-signing-public.pem`, commitez, poussez.
4. Les applications qui embarquent l'**ancienne** clé refuseront la mise à jour automatique : installez une fois la nouvelle version à la main depuis la page des releases.

## Limite à connaître

Le secret vit dans GitHub Actions : la signature protège contre le remplacement des fichiers d'une release ou une altération en téléchargement, mais pas contre quelqu'un qui prendrait le contrôle complet du dépôt et de ses workflows. Protégez votre compte GitHub par une double authentification.
