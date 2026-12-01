// Signature Ed25519 des mises à jour de Maxence-Immo (exécuté par la CI, testé par scripts/tests/sign-update.test.mjs).
//
// Usage :
//   node scripts/sign-update.mjs --version 0.4.1 --commit abc1234 --sha256 <sha256 installeur> \
//        --public-key keys/update-signing-public.pem --out update-signature.txt
//
// La clé privée est lue dans la variable d'environnement UPDATE_SIGNING_KEY (secret GitHub).
// Elle n'est jamais écrite sur disque ni affichée : les diagnostics ne décrivent que sa structure
// (type de bloc PEM, nombre d'octets), jamais son contenu.
//
// Le message signé doit rester identique à `update_signing_message` (crates/server/src/lib.rs).

import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export class SigningError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const PRIVATE_KEY_HELP =
  "Le secret doit contenir le fichier update-signing-private.pem complet, lignes « -----BEGIN PRIVATE KEY----- » et « -----END PRIVATE KEY----- » comprises (voir docs/SIGNATURE-MISES-A-JOUR.md, étape 2).";

/** Message signé : identique à `update_signing_message` côté Rust. */
export function updateSigningMessage(version, commit, installerSha256) {
  return `maxence-immo-update:v1:${String(version).trim().replace(/^v+/, '')}:${String(commit).trim()}:${String(installerSha256).trim().toLowerCase()}`;
}

/** Nettoie ce qu'un copier-coller peut ajouter autour d'un PEM (BOM, CRLF, guillemets, « \n » littéraux, espaces insécables). */
function cleanPastedText(raw) {
  let s = String(raw ?? '');
  s = s.replace(/^﻿/, '').replace(/ /g, ' ').replace(/\r\n?/g, '\n');
  if (!s.includes('\n') && s.includes('\\n')) s = s.replace(/\\n/g, '\n');
  s = s.trim();
  const quoted = s.match(/^(["'])([\s\S]*)\1$/);
  if (quoted) s = quoted[2].trim();
  return s;
}

/** Corps base64 d'un bloc PEM, tolérant aux retours à la ligne remplacés par des espaces. */
function pemBlockBody(text, label) {
  const re = new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`);
  const m = text.match(re);
  return m ? m[1].replace(/\s+/g, '') : null;
}

function decodeBase64Strict(body, what, help = PRIVATE_KEY_HELP) {
  if (!body || !/^[A-Za-z0-9+/]+={0,2}$/.test(body) || body.length % 4 !== 0) {
    throw new SigningError(
      'INVALID_BASE64',
      `${what} : le contenu de la clé n'est pas du base64 valide (caractères manquants ou en trop). ${help}`,
    );
  }
  return Buffer.from(body, 'base64');
}

function tryPublicKeyDer(der) {
  try {
    return createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/**
 * Charge la clé privée Ed25519 du secret. Lève une SigningError au message explicite
 * (sans jamais citer le contenu du secret) si elle est absente, mal collée ou du mauvais type.
 */
export function loadPrivateKey(raw) {
  const text = cleanPastedText(raw);
  if (!text) {
    throw new SigningError('EMPTY', `Le secret UPDATE_SIGNING_KEY est vide. ${PRIVATE_KEY_HELP}`);
  }
  const labels = [...text.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map((m) => m[1]);

  let body;
  if (labels.includes('PRIVATE KEY')) {
    body = pemBlockBody(text, 'PRIVATE KEY');
    if (body === null) {
      throw new SigningError(
        'TRUNCATED',
        `Le secret UPDATE_SIGNING_KEY contient « -----BEGIN PRIVATE KEY----- » mais pas la ligne « -----END PRIVATE KEY----- » : il a été tronqué lors du copier-coller. ${PRIVATE_KEY_HELP}`,
      );
    }
  } else if (labels.includes('PUBLIC KEY')) {
    throw new SigningError(
      'PUBLIC_KEY_IN_SECRET',
      `Le secret UPDATE_SIGNING_KEY contient la clé PUBLIQUE (« BEGIN PUBLIC KEY »). Il doit contenir la clé PRIVÉE. ${PRIVATE_KEY_HELP}`,
    );
  } else if (labels.includes('ENCRYPTED PRIVATE KEY')) {
    throw new SigningError(
      'ENCRYPTED',
      `Le secret UPDATE_SIGNING_KEY contient une clé privée protégée par mot de passe, inutilisable par la CI. Générez la clé sans mot de passe (openssl genpkey -algorithm ed25519 -out update-signing-private.pem). ${PRIVATE_KEY_HELP}`,
    );
  } else if (labels.includes('OPENSSH PRIVATE KEY')) {
    throw new SigningError(
      'OPENSSH',
      `Le secret UPDATE_SIGNING_KEY contient une clé OpenSSH (générée par ssh-keygen) : format non pris en charge. Générez la paire avec openssl genpkey (étape 1 du guide). ${PRIVATE_KEY_HELP}`,
    );
  } else if (labels.length > 0) {
    throw new SigningError(
      'WRONG_PEM_TYPE',
      `Le secret UPDATE_SIGNING_KEY contient un bloc « ${labels[0]} » au lieu de « PRIVATE KEY » (clé Ed25519 attendue). ${PRIVATE_KEY_HELP}`,
    );
  } else if (/BEGIN|END|-----/.test(text)) {
    throw new SigningError(
      'MALFORMED_PEM',
      `Le secret UPDATE_SIGNING_KEY a des lignes BEGIN/END mal formées (tirets ou espaces modifiés lors du copier-coller). ${PRIVATE_KEY_HELP}`,
    );
  } else {
    // Pas de lignes BEGIN/END : on accepte le seul corps base64 si c'est bien une clé privée PKCS#8.
    body = text.replace(/\s+/g, '');
  }

  const der = decodeBase64Strict(body, 'Le secret UPDATE_SIGNING_KEY');
  let key;
  try {
    key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  } catch {
    if (tryPublicKeyDer(der)) {
      throw new SigningError(
        'PUBLIC_KEY_IN_SECRET',
        `Le secret UPDATE_SIGNING_KEY contient la clé PUBLIQUE (sans ses lignes BEGIN/END). Il doit contenir la clé PRIVÉE. ${PRIVATE_KEY_HELP}`,
      );
    }
    throw new SigningError(
      'NOT_A_PRIVATE_KEY',
      `Le secret UPDATE_SIGNING_KEY ne contient pas une clé privée lisible (${der.length} octets décodés ; une clé Ed25519 produite par openssl genpkey en fait 48). ${PRIVATE_KEY_HELP}`,
    );
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new SigningError(
      'WRONG_ALGORITHM',
      `Le secret UPDATE_SIGNING_KEY contient une clé ${String(key.asymmetricKeyType).toUpperCase()} au lieu d'une clé Ed25519. Générez la paire avec « openssl genpkey -algorithm ed25519 » (étape 1 du guide).`,
    );
  }
  return key;
}

/**
 * Clé publique du dépôt, avec les mêmes règles que `parse_ed25519_public_key_pem` côté Rust :
 * marqueurs exacts sur leur propre ligne, sinon la vérification n'est pas activée (null).
 */
export function loadRepoPublicKey(pemText) {
  const lines = String(pemText ?? '').split('\n').map((l) => l.trim());
  const start = lines.indexOf('-----BEGIN PUBLIC KEY-----');
  if (start < 0) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line === '-----END PUBLIC KEY-----') break;
    body.push(line);
  }
  const der = decodeBase64Strict(
    body.join(''),
    'keys/update-signing-public.pem',
    'Recopiez-y le fichier update-signing-public.pem complet.',
  );
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  if (der.length !== 44 || !der.subarray(0, 12).equals(prefix)) {
    throw new SigningError(
      'INVALID_REPO_PUBLIC_KEY',
      "keys/update-signing-public.pem contient un bloc PUBLIC KEY qui n'est pas une clé Ed25519 valide : l'application refuserait toutes les mises à jour.",
    );
  }
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/**
 * Signe la release. Renvoie la signature base64, ou null si aucune clé n'est configurée
 * (ni secret, ni clé publique dans le dépôt : seule l'empreinte SHA-256 protège alors la mise à jour).
 */
export function signUpdate({ rawPrivateKey, repoPublicKeyPem, version, commit, installerSha256 }) {
  if (!/^v*\d+\.\d+\.\d+([-.+][0-9A-Za-z.+-]+)?$/.test(String(version ?? '').trim())) {
    throw new SigningError('BAD_INPUT', `Version invalide : « ${version} ».`);
  }
  if (!/^([0-9a-f]{7,40}|local)$/.test(String(commit ?? '').trim())) {
    throw new SigningError('BAD_INPUT', `Commit invalide : « ${commit} ».`);
  }
  if (!/^[0-9a-f]{64}$/i.test(String(installerSha256 ?? '').trim())) {
    throw new SigningError('BAD_INPUT', `Empreinte SHA-256 de l'installeur invalide : « ${installerSha256} ».`);
  }

  const repoPublicKey = loadRepoPublicKey(repoPublicKeyPem);
  const hasSecret = cleanPastedText(rawPrivateKey) !== '';
  if (!hasSecret) {
    if (repoPublicKey) {
      throw new SigningError(
        'SECRET_MISSING',
        "keys/update-signing-public.pem contient une clé mais le secret UPDATE_SIGNING_KEY est absent : l'application refuserait cette mise à jour.",
      );
    }
    return null;
  }

  const privateKey = loadPrivateKey(rawPrivateKey);
  const message = Buffer.from(updateSigningMessage(version, commit, installerSha256), 'utf8');
  const signature = sign(null, message, privateKey);

  // Contrôle interne : la signature se vérifie avec la clé publique dérivée du secret
  if (!verify(null, message, createPublicKey(privateKey), signature)) {
    throw new SigningError('SELF_CHECK_FAILED', 'La signature produite ne se vérifie pas avec sa propre clé.');
  }
  // Le secret doit correspondre à la clé embarquée dans l'application
  if (repoPublicKey && !verify(null, message, repoPublicKey, signature)) {
    throw new SigningError(
      'KEY_MISMATCH',
      "Le secret UPDATE_SIGNING_KEY est une clé privée valide mais elle ne correspond pas à keys/update-signing-public.pem : l'application refuserait cette mise à jour. Recopiez dans le secret le fichier update-signing-private.pem de la MÊME paire que la clé publique du dépôt.",
    );
  }
  return signature.toString('base64');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    if (!name?.startsWith('--') || argv[i + 1] === undefined) {
      throw new SigningError('BAD_INPUT', `Argument invalide : « ${name} ».`);
    }
    args[name.slice(2)] = argv[i + 1];
  }
  for (const required of ['version', 'commit', 'sha256', 'public-key', 'out']) {
    if (!args[required]) throw new SigningError('BAD_INPUT', `Argument manquant : --${required}.`);
  }
  return args;
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const signature = signUpdate({
      rawPrivateKey: process.env.UPDATE_SIGNING_KEY,
      repoPublicKeyPem: readFileSync(args['public-key'], 'utf8'),
      version: args.version,
      commit: args.commit,
      installerSha256: args.sha256,
    });
    if (signature === null) {
      console.log('Aucune clé de signature configurée : la release sera protégée par son seul SHA-256.');
      return;
    }
    writeFileSync(args.out, `${signature}\n`);
    console.log(
      `Release signée (Ed25519) et vérifiée avec keys/update-signing-public.pem : ${updateSigningMessage(args.version, args.commit, args.sha256)}`,
    );
  } catch (err) {
    const message = err instanceof SigningError ? `${err.message} [${err.code}]` : `Erreur inattendue : ${err?.message ?? err}`;
    console.log(`::error title=Signature de la mise à jour::${message}`);
    console.error(message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
