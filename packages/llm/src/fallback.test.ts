import { describe, it, expect } from 'vitest';
import { FallbackAdapter } from '../src/fallback';

describe('FallbackAdapter', () => {
  const adapter = new FallbackAdapter();

  it('est toujours disponible', async () => {
    expect(await adapter.isAvailable()).toBe(true);
  });

  it('génère un brouillon email déterministe', async () => {
    const response = await adapter.generate({
      messages: [
        { role: 'system', content: 'Rédige un email de prospection automobile' },
        { role: 'user', content: 'Véhicule: Peugeot 308\nEntreprise: Garage Dupont' },
      ],
    });
    expect(response.provider).toBe('fallback');
    expect(response.content).toContain('Peugeot 308');
    expect(response.content.length).toBeGreaterThan(50);
  });

  it('génère une qualification déterministe', async () => {
    const response = await adapter.generate({
      messages: [
        { role: 'system', content: 'Qualifie ce lead automobile' },
        { role: 'user', content: 'Email: [EMAIL_abc]\nTéléphone: [TEL_123]\nVéhicule: Peugeot 308' },
      ],
    });
    expect(response.provider).toBe('fallback');
    const parsed = JSON.parse(response.content);
    expect(parsed).toHaveProperty('qualification');
    expect(parsed).toHaveProperty('score');
  });

  it('gère un contexte vide', async () => {
    const response = await adapter.generate({
      messages: [
        { role: 'system', content: 'Génère un email' },
        { role: 'user', content: '' },
      ],
    });
    expect(response.provider).toBe('fallback');
    expect(response.content).toBeTruthy();
  });
});
