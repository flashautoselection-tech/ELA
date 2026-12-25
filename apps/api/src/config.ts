import type { FastifyRequest } from 'fastify';

export interface AppConfig {
  databaseUrl: string;
  port: number;
  host: string;
  logLevel: string;
  encryptionKey: string;
  piiHmacKey: string;
  ollamaBaseUrl: string;
  ollamaModel: string;
  llmFallbackEnabled: boolean;
  maxEmailsPerDay: number;
  maxSmsPerDay: number;
  idempotencyTtlSeconds: number;
  aiServiceUrl?: string;
  aiServiceApiKey?: string;
  aiServiceModel?: string;
}

export function loadConfig(req?: FastifyRequest): AppConfig {
  const env = process.env;
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgresql://ela:ela@localhost:5432/ela',
    port: parseInt(env.PORT ?? '3000', 10),
    host: env.HOST ?? '0.0.0.0',
    logLevel: env.LOG_LEVEL ?? 'info',
    encryptionKey: env.ENCRYPTION_KEY ?? '',
    piiHmacKey: env.PII_HMAC_KEY ?? 'dev-hmac-key-change-in-production',
    ollamaBaseUrl: env.OLLAMA_BASE_URL ?? 'http://localhost:11434',
    ollamaModel: env.OLLAMA_MODEL ?? 'qwen2.5:latest',
    llmFallbackEnabled: env.LLM_FALLBACK_ENABLED !== 'false',
    maxEmailsPerDay: parseInt(env.MAX_EMAILS_PER_DAY ?? '50', 10),
    maxSmsPerDay: parseInt(env.MAX_SMS_PER_DAY ?? '20', 10),
    idempotencyTtlSeconds: parseInt(env.IDEMPOTENCY_TTL_SECONDS ?? '86400', 10),
    aiServiceUrl: env.AI_SERVICE_URL,
    aiServiceApiKey: env.AI_SERVICE_API_KEY,
    aiServiceModel: env.AI_SERVICE_MODEL,
  };
}

export function validateConfig(config: AppConfig): void {
  const errors: string[] = [];

  if (!config.encryptionKey || config.encryptionKey.length !== 64) {
    errors.push('ENCRYPTION_KEY must be 64 hex characters (generate with: openssl rand -hex 32)');
  }
  if (!/^[0-9a-f]+$/i.test(config.encryptionKey)) {
    errors.push('ENCRYPTION_KEY must be hexadecimal');
  }
  if (config.piiHmacKey.length < 16) {
    errors.push('PII_HMAC_KEY must be at least 16 characters');
  }

  if (errors.length > 0) {
    throw new Error(`Configuration invalide:\n  - ${errors.join('\n  - ')}`);
  }
}
