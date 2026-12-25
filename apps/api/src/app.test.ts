import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app';

// Ces tests nécessitent PostgreSQL actif.
// Lancer avec: docker-compose up -d postgres && npm run db:push

describe('ELA API — Workflow complet', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    app = await buildApp({
      encryptionKey: 'a'.repeat(64),
      piiHmacKey: 'test-hmac-key-32-chars-minimum',
      llmFallbackEnabled: true,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health retourne ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
  });

  it('POST /leads importe un lead et retourne 201', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/leads',
      payload: {
        firstName: 'Jean',
        lastName: 'Dupont',
        email: 'jean.dupont@example.fr',
        phone: '0612345678',
        company: 'Garage Dupont',
        vehicleModel: 'Peugeot 308',
        vehicleYear: 2020,
        province: 'Île-de-France',
        consentEmail: true,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).toBeTruthy();
    expect(body.pseudonym).toMatch(/^\[LEAD_/);
    expect(body.enrichmentJobId).toBeTruthy();
  });

  it('POST /leads déduplique sur le même email', async () => {
    const payload = {
      email: 'jean.dupont@example.fr',
      firstName: 'Jean',
      consentEmail: true,
    };
    const res1 = await app.inject({ method: 'POST', url: '/api/v1/leads', payload });
    const res2 = await app.inject({ method: 'POST', url: '/api/v1/leads', payload });
    expect(res1.statusCode).toBe(201);
    expect(res2.statusCode).toBe(200);
    expect(res2.json().duplicate).toBe(true);
  });

  it('GET /leads liste les leads sans exposer les PII chiffrées', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/leads' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data)).toBe(true);
    const lead = body.data[0];
    expect(lead).not.toHaveProperty('emailEnc');
    expect(lead).not.toHaveProperty('phoneEnc');
    expect(lead).not.toHaveProperty('firstNameEnc');
  });

  it('POST /campaigns crée une campagne', async () => {
    // Récupère un lead d'abord
    const leadsRes = await app.inject({ method: 'GET', url: '/api/v1/leads' });
    const leadId = leadsRes.json().data[0].id;

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/campaigns',
      payload: {
        name: 'Campagne test',
        channel: 'email',
        leadIds: [leadId],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe('DRAFT');
  });

  it('GET /drafts/pending retourne la liste vide initialement', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/drafts/pending' });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });

  it('GET /opportunities retourne le kanban vide', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/opportunities' });
    expect(res.statusCode).toBe(200);
    const kanban = res.json();
    expect(kanban).toHaveProperty('NEW');
    expect(kanban).toHaveProperty('CONTACTED');
    expect(kanban).toHaveProperty('WON');
  });

  it('POST /interactions enregistre une interaction et crée une opportunity', async () => {
    const leadsRes = await app.inject({ method: 'GET', url: '/api/v1/leads' });
    const leadId = leadsRes.json().data[0].id;

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/interactions',
      payload: {
        leadId,
        type: 'REPLY_RECEIVED',
        direction: 'INBOUND',
        channel: 'email',
        content: 'Merci, je suis intéressé',
      },
    });
    expect(res.statusCode).toBe(201);

    // Vérifie que l oportunidad a été créée en CONTACTED
    const oppRes = await app.inject({ method: 'GET', url: '/api/v1/opportunities' });
    const kanban = oppRes.json();
    expect(kanban.CONTACTED.length).toBeGreaterThan(0);
  });

  it('DELETE /leads/:id anonymise le lead (RGPD)', async () => {
    const leadsRes = await app.inject({ method: 'GET', url: '/api/v1/leads' });
    const leadId = leadsRes.json().data[0].id;

    const res = await app.inject({ method: 'DELETE', url: `/api/v1/leads/${leadId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);

    // Le lead ne doit plus être accessible en détails
    const getRes = await app.inject({ method: 'GET', url: `/api/v1/leads/${leadId}` });
    expect(getRes.statusCode).toBe(410);
  });
});
