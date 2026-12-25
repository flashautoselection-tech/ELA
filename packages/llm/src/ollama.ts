import type { LLMAdapter, LLMRequest, LLMResponse } from './types';
import { LLMError } from './types';

interface OllamaGenerateResponse {
  model: string;
  response: string;
  done: boolean;
  total_duration?: number;
}

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
}

/**
 * Adaptateur LLM vers Ollama (Qwen2.5 local).
 * Appelle l'API /api/generate d'Ollama.
 */
export class OllamaAdapter implements LLMAdapter {
  readonly name = 'ollama';
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(config: OllamaConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.model = config.model;
    this.timeoutMs = config.timeoutMs ?? 60_000;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5_000);
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      return res.ok;
    } catch {
      return false;
    }
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    const start = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      // Ollama /api/chat supporte les messages multi-rôles
      const res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          messages: request.messages,
          stream: false,
          options: {
            temperature: request.temperature ?? 0.7,
            num_predict: request.maxTokens ?? 800,
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!res.ok) {
        const text = await res.text();
        throw new LLMError(`Ollama HTTP ${res.status}: ${text}`, 'ollama');
      }

      const data = (await res.json()) as { message: { content: string }; model: string };
      return {
        content: data.message.content,
        model: data.model,
        provider: 'ollama',
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof LLMError) throw err;
      throw new LLMError(
        `Ollama unavailable: ${err instanceof Error ? err.message : String(err)}`,
        'ollama',
        err,
      );
    }
  }
}
