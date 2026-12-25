import type { LLMAdapter, LLMRequest, LLMResponse } from './types';
import { LLMError } from './types';
import { OllamaAdapter, type OllamaConfig } from './ollama';
import { FallbackAdapter } from './fallback';

export * from './types';
export * from './crypto';
export { OllamaAdapter, type OllamaConfig } from './ollama';
export { FallbackAdapter } from './fallback';

export interface CompositeConfig extends OllamaConfig {
  fallbackEnabled: boolean;
}

/**
 * Adaptateur composite : essaie Ollama en priorité,
 * bascule sur le fallback déterministe si indisponible.
 */
export class CompositeLLMAdapter implements LLMAdapter {
  readonly name = 'composite';
  private readonly primary: OllamaAdapter;
  private readonly fallback: FallbackAdapter;
  private readonly fallbackEnabled: boolean;

  constructor(config: CompositeConfig) {
    this.primary = new OllamaAdapter(config);
    this.fallback = new FallbackAdapter();
    this.fallbackEnabled = config.fallbackEnabled;
  }

  async isAvailable(): Promise<boolean> {
    // Disponible si Ollama OU le fallback est activé
    const ollamaUp = await this.primary.isAvailable();
    return ollamaUp || this.fallbackEnabled;
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    try {
      return await this.primary.generate(request);
    } catch (err) {
      if (!this.fallbackEnabled) {
        throw err;
      }
      // Log silencieux — ne pas exposer les détails d'erreur LLM
      console.warn('[LLM] Ollama indisponible, bascule sur fallback déterministe');
      return await this.fallback.generate(request);
    }
  }
}

// ---------------------------------------------------------------------------
// Prompts système prédéfinis
// ---------------------------------------------------------------------------

export const PROMPTS = {
  enrichLead: `Tu es un assistant d'enrichissement de leads automobiles.
À partir des informations fournies (pseudonymisées), extrais et structure :
- Le type de véhicule
- L'année approximative
- La province/région
- Le niveau d'urgence (high/medium/low)

Réponds UNIQUEMENT avec un JSON valide, sans texte supplémentaire.
Format : {"vehicleType": "...", "year": null, "region": "...", "urgency": "...", "summary": "..."}`,

  qualifyLead: `Tu es un assistant de qualification de leads automobiles pour des garages.
Évalue la qualité du lead sur une échelle de 0 à 100 en fonction de :
- Complétude des informations de contact
- Présence d Infos véhicule
- Cohérence des données

Réponds UNIQUEMENT avec un JSON valide :
{"score": <0-100>, "qualification": "QUALIFIED|TO_REVIEW|LOW_PRIORITY", "reasons": ["..."], "nextAction": "..."}`,

  generateEmailDraft: `Tu es un copywriter automobile professionnel.
Rédige un email de prospection court (max 150 mots) pour un garage automobile.
Ton : professionnel, bienveillant, non intrusif.
Objectif : obtenir un rendez-vous pour un diagnostic gratuit.
Utilise les informations pseudonymisées fournies. Ne inventes pas de données.

Réponds UNIQUEMENT avec le corps de l'email, sans objet ni signature.`,

  generateSmsDraft: `Tu es un copywriter automobile professionnel.
Rédige un SMS de prospection court (max 160 caractères) pour un garage automobile.
Ton : direct, professionnel, avec un appel à l'action clair.

Réponds UNIQUEMENT avec le texte du SMS, rien d'autre.`,
} as const;
