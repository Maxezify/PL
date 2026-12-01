// Tests de la signature des mises à jour : node --test scripts/tests/sign-update.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SigningError, loadPrivateKey, loadRepoPublicKey, signUpdate, updateSigningMessage } from '../sign-update.mjs';

const SHA = 'a3f1c2d4e5b6978877665544332211ffeeddccbbaa99887766554433221100aa';

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    publicPem: publicKey.export({ format: 'pem', type: 'spki' }),
  };
}

/** Fichier keys/update-signing-public.pem tel qu'il est dans le dépôt : commentaires puis bloc PEM. */
function repoFile(publicPem) {
  return `# Clé publique de vérification des mises à jour.\n# Le bloc ci-dessous (« -----BEGIN PUBLIC KEY----- ») est compilé dans l'application.\n${publicPem}`;
}

function sign(rawPrivateKey, repoPublicKeyPem, overrides = {}) {
  return signUpdate({ rawPrivateKey, repoPublicKeyPem, version: '0.4.1', commit: 'c24257c', installerSha256: SHA, ...overrides });
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof SigningError, `SigningError attendue, reçu ${err}`);
    assert.equal(err.code, code);
    return true;
  });
}

test('le message signé est identique à update_signing_message (Rust)', () => {
  assert.equal(updateSigningMessage('v0.4.1', ' cb11d2b ', SHA.toUpperCase()), `maxence-immo-update:v1:0.4.1:cb11d2b:${SHA}`);
});

test('signature valide, vérifiable avec la clé publique du dépôt', () => {
  const { privatePem, publicPem } = keyPair();
  const sig = sign(privatePem, repoFile(publicPem));
  const message = Buffer.from(updateSigningMessage('0.4.1', 'c24257c', SHA));
  assert.equal(Buffer.from(sig, 'base64').length, 64);
  assert.ok(verify(null, message, createPublicKey(publicPem), Buffer.from(sig, 'base64')));
  // Une autre empreinte d'installeur ne se vérifie pas
  const other = Buffer.from(updateSigningMessage('0.4.1', 'c24257c', '0'.repeat(64)));
  assert.ok(!verify(null, other, createPublicKey(publicPem), Buffer.from(sig, 'base64')));
});

test('les défauts de copier-coller courants sont tolérés', () => {
  const { privatePem, publicPem } = keyPair();
  const repo = repoFile(publicPem);
  const body = privatePem.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  const variants = {
    crlf: privatePem.replace(/\n/g, '\r\n'),
    bom: `﻿${privatePem}`,
    espaces: `\n\n   ${privatePem}   \n\n`,
    guillemets: `"${privatePem.trim()}"`,
    'une seule ligne': privatePem.trim().replace(/\n/g, ' '),
    'sans retour': privatePem.trim().replace(/\n/g, ''),
    'retours littéraux': privatePem.trim().replace(/\n/g, '\\n'),
    'corps seul': body,
    'corps avec espace insécable': ` ${body} `,
    'les deux fichiers collés': `${publicPem}${privatePem}`,
  };
  const reference = sign(privatePem, repo);
  for (const [name, raw] of Object.entries(variants)) {
    // Ed25519 est déterministe : même clé, même message → même signature
    assert.equal(sign(raw, repo), reference, `variante « ${name} »`);
  }
});

test('clé publique collée dans le secret : message explicite', () => {
  const { publicPem } = keyPair();
  expectCode(() => loadPrivateKey(publicPem), 'PUBLIC_KEY_IN_SECRET');
  const body = publicPem.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  expectCode(() => loadPrivateKey(body), 'PUBLIC_KEY_IN_SECRET');
});

test('secrets inutilisables : diagnostic précis sans divulguer le contenu', () => {
  const { privatePem } = keyPair();
  const body = privatePem.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  expectCode(() => loadPrivateKey(''), 'EMPTY');
  expectCode(() => loadPrivateKey('   \n'), 'EMPTY');
  expectCode(() => loadPrivateKey(privatePem.split('-----END')[0]), 'TRUNCATED');
  expectCode(() => loadPrivateKey(privatePem.replace(body, body.slice(0, 21))), 'INVALID_BASE64');
  expectCode(() => loadPrivateKey(privatePem.replace(body, body.slice(0, 20))), 'NOT_A_PRIVATE_KEY');
  expectCode(() => loadPrivateKey(privatePem.replace(body, `${body.slice(0, 10)}é${body.slice(11)}`)), 'INVALID_BASE64');
  expectCode(() => loadPrivateKey(privatePem.replace('-----BEGIN', '----BEGIN')), 'MALFORMED_PEM');
  expectCode(() => loadPrivateKey('-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----'), 'ENCRYPTED');
  expectCode(() => loadPrivateKey('-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'), 'OPENSSH');
  expectCode(() => loadPrivateKey('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----'), 'WRONG_PEM_TYPE');
  expectCode(() => loadPrivateKey('-----BEGIN PRIVATE KEY-----\nAAAAAAAA\n-----END PRIVATE KEY-----'), 'NOT_A_PRIVATE_KEY');
  expectCode(() => loadPrivateKey('mot de passe'), 'INVALID_BASE64');

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
  expectCode(() => loadPrivateKey(rsa), 'WRONG_ALGORITHM');

  // Aucun message ne recopie la clé
  for (const raw of [privatePem.split('-----END')[0], privatePem.replace(body, body.slice(0, 20))]) {
    try {
      loadPrivateKey(raw);
    } catch (err) {
      assert.ok(!err.message.includes(body.slice(0, 16)), err.message);
    }
  }
});

test('clé privée valide mais d’une autre paire : refus (KEY_MISMATCH)', () => {
  const a = keyPair();
  const b = keyPair();
  expectCode(() => sign(a.privatePem, repoFile(b.publicPem)), 'KEY_MISMATCH');
});

test('secret absent : refus si la vérification est active, sinon release non signée', () => {
  const { publicPem } = keyPair();
  expectCode(() => sign(undefined, repoFile(publicPem)), 'SECRET_MISSING');
  expectCode(() => sign('', repoFile(publicPem)), 'SECRET_MISSING');
  assert.equal(sign(undefined, '# aucun bloc de clé (le mot -----BEGIN PUBLIC KEY----- cité en commentaire ne compte pas)\n'), null);
});

test('clé publique du dépôt : mêmes règles strictes que le parseur Rust', () => {
  const { publicPem } = keyPair();
  assert.equal(loadRepoPublicKey('# Collez ici le bloc -----BEGIN PUBLIC KEY----- ...\n'), null);
  assert.ok(loadRepoPublicKey(repoFile(publicPem)));
  assert.ok(loadRepoPublicKey(repoFile(publicPem).replace(/\n/g, '\r\n')));
  const rsaPub = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'pem', type: 'spki' });
  expectCode(() => loadRepoPublicKey(rsaPub), 'INVALID_REPO_PUBLIC_KEY');
});

test('la clé publique réellement publiée dans le dépôt est valide', () => {
  const path = fileURLToPath(new URL('../../keys/update-signing-public.pem', import.meta.url));
  const key = loadRepoPublicKey(readFileSync(path, 'utf8'));
  assert.ok(key, 'keys/update-signing-public.pem doit contenir une clé active');
  assert.equal(key.asymmetricKeyType, 'ed25519');
});

test('entrées invalides refusées avant toute signature', () => {
  const { privatePem, publicPem } = keyPair();
  const repo = repoFile(publicPem);
  expectCode(() => sign(privatePem, repo, { version: '' }), 'BAD_INPUT');
  expectCode(() => sign(privatePem, repo, { version: '0.4.1:x' }), 'BAD_INPUT');
  expectCode(() => sign(privatePem, repo, { commit: 'zzz' }), 'BAD_INPUT');
  expectCode(() => sign(privatePem, repo, { installerSha256: 'abc' }), 'BAD_INPUT');
});
