import {
  createHash,
  createHmac,
  randomBytes,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';

// ---------------------------------------------------------------------------
// Pseudonymisation PII
// ---------------------------------------------------------------------------

export interface PiiFields {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
}

export interface PseudonymizedText {
  text: string;
  mapping: Map<string, string>; // pseudonym -> original (en mémoire uniquement)
}

function hmac(value: string, key: string): string {
  return createHmac('sha256', key).update(value).digest('hex').slice(0, 16);
}

/**
 * Pseudonymise de manière consistante une valeur PII.
 * La même valeur produit toujours le même pseudonyme (pour la même clé).
 */
export function pseudonymizeValue(value: string, hmacKey: string, prefix: string): string {
  if (!value) return value;
  const hash = hmac(value.toLowerCase().trim(), hmacKey);
  return `[${prefix}_${hash}]`;
}

/**
 * Pseudonymise un objet PII complet et retourne le mapping pour dé-pseudonymiser.
 */
export function pseudonymizePii(
  pii: PiiFields,
  hmacKey: string,
): { pseudonymized: PiiFields; mapping: Map<string, string> } {
  const mapping = new Map<string, string>();
  const pseudonymized: PiiFields = {};

  const prefixMap: Record<string, string> = {
    firstName: 'PRENOM',
    lastName: 'NOM',
    email: 'EMAIL',
    phone: 'TEL',
  };

  for (const [key, value] of Object.entries(pii)) {
    if (!value) continue;
    const prefix = prefixMap[key] ?? key.toUpperCase();
    const pseudo = pseudonymizeValue(value, hmacKey, prefix);
    pseudonymized[key as keyof PiiFields] = pseudo;
    mapping.set(pseudo, value);
  }

  return { pseudonymized, mapping };
}

/**
 * Remplace les PII dans un texte par leurs pseudonymes.
 * L'ordre est important : email/tel d'abord (plus spécifiques),
 * puis prénom/nom pour éviter les collisions partielles.
 */
export function pseudonymizeText(
  text: string,
  pii: PiiFields,
  hmacKey: string,
): PseudonymizedText {
  const { pseudonymized, mapping } = pseudonymizePii(pii, hmacKey);
  let result = text;

  // Ordre de remplacement : email, phone, puis firstName, lastName
  const priorityOrder: (keyof PiiFields)[] = ['email', 'phone', 'firstName', 'lastName'];

  for (const key of priorityOrder) {
    const pseudo = pseudonymized[key];
    const originalValue = pii[key];
    if (!pseudo || !originalValue) continue;
    const regex = new RegExp(escapeRegExp(originalValue), 'gi');
    result = result.replace(regex, pseudo);
  }

  return { text: result, mapping };
}

/**
 * Restore les vraies valeurs PII à partir d'un texte pseudonymisé.
 */
export function depseudonymizeText(
  text: string,
  mapping: Map<string, string>,
): string {
  let result = text;
  for (const [pseudo, original] of mapping) {
    result = result.split(pseudo).join(original);
  }
  return result;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Chiffrement / déchiffrement (AES-256-GCM)
// ---------------------------------------------------------------------------

const ALGORITHM = 'aes-256-gcm';

function getKeyFromHex(hexKey: string): Buffer {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('ENCRYPTION_KEY must be 64 hex chars (32 bytes)');
  }
  return key;
}

export function encrypt(plaintext: string, hexKey: string): string {
  const key = getKeyFromHex(hexKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv.toString('hex'), authTag.toString('hex'), encrypted.toString('hex')].join(':');
}

export function decrypt(encrypted: string, hexKey: string): string {
  const key = getKeyFromHex(hexKey);
  const [ivHex, authTagHex, contentHex] = encrypted.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const content = Buffer.from(contentHex, 'hex');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(content), decipher.final()]).toString('utf8');
}

// ---------------------------------------------------------------------------
// Hash deterministic pour idempotence
// ---------------------------------------------------------------------------

export function deterministicHash(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function generateIdempotencyKey(prefix: string, ...parts: string[]): string {
  const content = parts.join(':');
  const hash = deterministicHash(content).slice(0, 16);
  return `${prefix}_${hash}`;
}
