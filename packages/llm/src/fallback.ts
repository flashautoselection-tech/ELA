import type { LLMAdapter, LLMRequest, LLMResponse } from './types';

/**
 * Fallback déterministe quando Ollama est indisponible.
 * Génère un brouillon basique à partir du contexte, sans appel LLM.
 * Garantit que le workflow ne bloque jamais.
 */
export class FallbackAdapter implements LLMAdapter {
  readonly name = 'fallback';

  async isAvailable(): Promise<boolean> {
    return true; // toujours disponible
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    const start = Date.now();
    const lastUserMessage = [...request.messages]
      .reverse()
      .find((m) => m.role === 'user');

    const content = lastUserMessage?.content ?? '';

    // Détection simple du type de demande à partir du prompt system
    const systemMsg = request.messages.find((m) => m.role === 'system')?.content ?? '';
    const isEmailDraft = systemMsg.toLowerCase().includes('email') || systemMsg.toLowerCase().includes('brouillon');
    const isQualification = systemMsg.toLowerCase().includes('qualif');

    let generated: string;

    if (isQualification) {
      generated = generateQualificationFallback(content);
    } else if (isEmailDraft) {
      generated = generateEmailFallback(content);
    } else {
      generated = generateGenericFallback(content);
    }

    return {
      content: generated,
      model: 'deterministic-fallback-v1',
      provider: 'fallback',
      latencyMs: Date.now() - start,
    };
  }
}

function generateEmailFallback(context: string): string {
  // Extrait des infos basiques du contexte pseudonymisé
  const companyMatch = context.match(/\[ENTREPRISE[^\]]*\]|entreprise\s*:\s*(.+)/i);
  const vehicleMatch = context.match(/v[ée]hicule\s*:\s*(.+)/i);

  const company = companyMatch?.[1]?.trim() || 'votre garage';
  const vehicle = vehicleMatch?.[1]?.trim() || 'votre véhicule';

  return `Bonjour,

Je me permets de vous contacter concernant ${vehicle}.

Nous sommes spécialisés dans l'entretien et la révision de tous les véhicules. Seriez-vous disponible pour un diagnostic gratuit prochainement ?

Cordialement,
L'équipe ${company}`;
}

function generateQualificationFallback(context: string): string {
  // Heuristiques simples de qualification
  const hasEmail = context.includes('[EMAIL]') || context.includes('@');
  const hasPhone = context.includes('[TEL]') || context.match(/0[1-9](\d{8})/);
  const hasVehicle = context.match(/v[ée]hicule|voiture|model/i);

  let score = 0;
  if (hasEmail) score += 1;
  if (hasPhone) score += 1;
  if (hasVehicle) score += 2;

  const qualification = score >= 3 ? 'QUALIFIED' : score >= 1 ? 'TO_REVIEW' : 'LOW_PRIORITY';

  return JSON.stringify({
    qualification,
    score: Math.min(score * 20, 100),
    reasons: [
      hasEmail ? 'email_present' : null,
      hasPhone ? 'phone_present' : null,
      hasVehicle ? 'vehicle_info' : null,
    ].filter(Boolean),
    nextAction: score >= 3 ? 'create_opportunity' : 'enrich_more',
  });
}

function generateGenericFallback(context: string): string {
  return `Traitement déterministe du contexte :
${context.slice(0, 500)}${context.length > 500 ? '...' : ''}`;
}
