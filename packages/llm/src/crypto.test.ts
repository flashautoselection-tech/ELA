import { describe, it, expect } from 'vitest';
import {
  pseudonymizeValue,
  pseudonymizePii,
  pseudonymizeText,
  depseudonymizeText,
  encrypt,
  decrypt,
  deterministicHash,
  generateIdempotencyKey,
} from '../src/crypto';

const TEST_HMAC_KEY = 'test-hmac-key-32-chars-minimum';
const TEST_ENC_KEY = 'a'.repeat(64); // 64 chars hex = 32 bytes

describe('pseudonymisation', () => {
  it('produit un pseudonyme consistant pour la même valeur', () => {
    const p1 = pseudonymizeValue('john@doe.com', TEST_HMAC_KEY, 'EMAIL');
    const p2 = pseudonymizeValue('john@doe.com', TEST_HMAC_KEY, 'EMAIL');
    expect(p1).toBe(p2);
    expect(p1).toMatch(/^\[EMAIL_[a-f0-9]{16}\]$/);
  });

  it('produit des pseudonymes différents pour des valeurs différentes', () => {
    const p1 = pseudonymizeValue('john@doe.com', TEST_HMAC_KEY, 'EMAIL');
    const p2 = pseudonymizeValue('jane@doe.com', TEST_HMAC_KEY, 'EMAIL');
    expect(p1).not.toBe(p2);
  });

  it('pseudonymise un objet PII complet', () => {
    const { pseudonymized, mapping } = pseudonymizePii(
      { firstName: 'Jean', lastName: 'Dupont', email: 'jean@dupont.fr' },
      TEST_HMAC_KEY,
    );
    expect(pseudonymized.firstName).toMatch(/^\[PRENOM_/);
    expect(pseudonymized.lastName).toMatch(/^\[NOM_/);
    expect(pseudonymized.email).toMatch(/^\[EMAIL_/);
    expect(mapping.size).toBe(3);
  });

  it('remplace les PII dans un texte et permet de restaurer', () => {
    const pii = { firstName: 'Jean', email: 'jean@dupont.fr' };
    const text = 'Bonjour Jean, contactez-nous à jean@dupont.fr';
    const { text: pseudonymized, mapping } = pseudonymizeText(text, pii, TEST_HMAC_KEY);

    expect(pseudonymized).not.toContain('Jean');
    expect(pseudonymized).not.toContain('jean@dupont.fr');
    expect(pseudonymized).toContain('[PRENOM_');
    expect(pseudonymized).toContain('[EMAIL_');

    const restored = depseudonymizeText(pseudonymized, mapping);
    expect(restored).toBe(text);
  });
});

describe('chiffrement AES-256-GCM', () => {
  it('chiffre et déchiffre une chaîne', () => {
    const plaintext = 'secret-data-123';
    const encrypted = encrypt(plaintext, TEST_ENC_KEY);
    expect(encrypted).not.toBe(plaintext);
    expect(encrypted).toContain(':');
    const decrypted = decrypt(encrypted, TEST_ENC_KEY);
    expect(decrypted).toBe(plaintext);
  });

  it('produit des ciphertexts différents pour le même plaintext (IV aléatoire)', () => {
    const plaintext = 'same-text';
    const e1 = encrypt(plaintext, TEST_ENC_KEY);
    const e2 = encrypt(plaintext, TEST_ENC_KEY);
    expect(e1).not.toBe(e2);
    expect(decrypt(e1, TEST_ENC_KEY)).toBe(plaintext);
    expect(decrypt(e2, TEST_ENC_KEY)).toBe(plaintext);
  });

  it('échoue avec une mauvaise clé', () => {
    const encrypted = encrypt('secret', TEST_ENC_KEY);
    const wrongKey = 'b'.repeat(64);
    expect(() => decrypt(encrypted, wrongKey)).toThrow();
  });
});

describe('idempotence', () => {
  it('génère un hash déterministe', () => {
    const h1 = deterministicHash('hello world');
    const h2 = deterministicHash('hello world');
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it('génère une clé d\'idempotence prévisible', () => {
    const k1 = generateIdempotencyKey('draft', 'camp-1', 'lead-1');
    const k2 = generateIdempotencyKey('draft', 'camp-1', 'lead-1');
    expect(k1).toBe(k2);
    expect(k1).toMatch(/^draft_[a-f0-9]{16}$/);
  });

  it('génère des clés différentes pour des entrées différentes', () => {
    const k1 = generateIdempotencyKey('draft', 'camp-1', 'lead-1');
    const k2 = generateIdempotencyKey('draft', 'camp-1', 'lead-2');
    expect(k1).not.toBe(k2);
  });
});
