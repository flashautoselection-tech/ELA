import type { FastifyPluginAsync } from 'fastify';
import { LeadStatus, AuditAction, JobType, Prisma } from '@prisma/client';
import {
  encrypt,
  decrypt,
  pseudonymizeValue,
  generateIdempotencyKey,
  PROMPTS,
} from '@ela/llm';

interface ImportLeadBody {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  company?: string;
  vehicleModel?: string;
  vehicleYear?: number;
  province?: string;
  consentEmail?: boolean;
  consentSms?: boolean;
}

const plugin: FastifyPluginAsync = async (fastify) => {
  const { prisma, config } = fastify.services;

  // -------------------------------------------------------------------------
  // POST /leads — Import d'un lead (PII chiffrées à repos)
  // -------------------------------------------------------------------------
  fastify.post<{ Body: ImportLeadBody }>('/leads', {
    schema: {
      body: {
        type: 'object',
        properties: {
          firstName: { type: 'string' },
          lastName: { type: 'string' },
          email: { type: 'string', format: 'email' },
          phone: { type: 'string' },
          company: { type: 'string' },
          vehicleModel: { type: 'string' },
          vehicleYear: { type: 'integer' },
          province: { type: 'string' },
          consentEmail: { type: 'boolean', default: false },
          consentSms: { type: 'boolean', default: false },
        },
        required: [],
      },
      response: {
        201: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            pseudonym: { type: 'string' },
            status: { type: 'string' },
            createdAt: { type: 'string' },
          },
        },
      },
    },
  }, async (request, reply) => {
    const body = request.body;
    const encKey = config.encryptionKey;
    const hmacKey = config.piiHmacKey;

    // Pseudonyme déterministe basé sur email ou phone
    const pseudonymSeed = body.email ?? body.phone ?? `${body.firstName ?? ''}:${body.lastName ?? ''}:${Date.now()}`;
    const pseudonym = pseudonymizeValue(pseudonymSeed, hmacKey, 'LEAD');

    // Vérifie si le lead existe déjà (déduplication)
    const existing = await prisma.lead.findUnique({ where: { pseudonym } });
    if (existing) {
      return reply.code(200).send({
        id: existing.id,
        pseudonym: existing.pseudonym,
        status: existing.status,
        createdAt: existing.createdAt.toISOString(),
        duplicate: true,
      });
    }

    const lead = await prisma.lead.create({
      data: {
        firstNameEnc: body.firstName ? encrypt(body.firstName, encKey) : null,
        lastNameEnc: body.lastName ? encrypt(body.lastName, encKey) : null,
        emailEnc: body.email ? encrypt(body.email, encKey) : null,
        phoneEnc: body.phone ? encrypt(body.phone, encKey) : null,
        pseudonym,
        company: body.company ?? null,
        vehicleModel: body.vehicleModel ?? null,
        vehicleYear: body.vehicleYear ?? null,
        province: body.province ?? null,
        status: LeadStatus.NEW,
        consentEmail: body.consentEmail ?? false,
        consentSms: body.consentSms ?? false,
        consentTimestamp: (body.consentEmail || body.consentSms) ? new Date() : null,
      },
    });

    await request.audit.log(AuditAction.LEAD_IMPORTED, {
      leadId: lead.id,
      entityType: 'Lead',
      entityId: lead.id,
    });

    // Enqueue job d'enrichissement automatique
    const job = await fastify.jobs.enqueue(JobType.ENRICH_LEAD, {
      leadId: lead.id,
    });

    return reply.code(201).send({
      id: lead.id,
      pseudonym: lead.pseudonym,
      status: lead.status,
      createdAt: lead.createdAt.toISOString(),
      enrichmentJobId: job.id,
    });
  });

  // -------------------------------------------------------------------------
  // GET /leads — Liste des leads
  // -------------------------------------------------------------------------
  fastify.get('/leads', async (request, reply) => {
    const { status, limit = '50', cursor } = request.query as {
      status?: LeadStatus;
      limit?: string;
      cursor?: string;
    };

    const leads = await prisma.lead.findMany({
      where: status ? { status } : undefined,
      take: Math.min(parseInt(limit, 10), 100),
      cursor: cursor ? { id: cursor } : undefined,
      skip: cursor ? 1 : 0,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        pseudonym: true,
        company: true,
        vehicleModel: true,
        vehicleYear: true,
        province: true,
        status: true,
        consentEmail: true,
        consentSms: true,
        createdAt: true,
        // Ne JAMAIS retourner les champs chiffrés PII
      },
    });

    return {
      data: leads.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
      nextCursor: leads.length === parseInt(limit, 10) ? leads[leads.length - 1].id : null,
    };
  });

  // -------------------------------------------------------------------------
  // GET /leads/:id — Détail d'un lead (PII déchiffrées pour usage interne)
  // -------------------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/leads/:id', async (request, reply) => {
    const lead = await prisma.lead.findUnique({
      where: { id: request.params.id },
      include: {
        interactions: { orderBy: { occurredAt: 'desc' }, take: 20 },
        opportunity: true,
      },
    });

    if (!lead) return reply.code(404).send({ error: 'Lead not found' });
    if (lead.erasedAt || lead.anonymizedAt) {
      return reply.code(410).send({ error: 'Lead has been erased or anonymized (RGPD)' });
    }

    const encKey = config.encryptionKey;
    const decryptField = (val: string | null) => {
      if (!val) return null;
      try {
        return decrypt(val, encKey);
      } catch {
        return '[DECRYPT_ERROR]';
      }
    };

    return {
      id: lead.id,
      pseudonym: lead.pseudonym,
      firstName: decryptField(lead.firstNameEnc),
      lastName: decryptField(lead.lastNameEnc),
      email: decryptField(lead.emailEnc),
      phone: decryptField(lead.phoneEnc),
      company: lead.company,
      vehicleModel: lead.vehicleModel,
      vehicleYear: lead.vehicleYear,
      province: lead.province,
      status: lead.status,
      consentEmail: lead.consentEmail,
      consentSms: lead.consentSms,
      createdAt: lead.createdAt.toISOString(),
      interactions: lead.interactions.map((i) => ({
        id: i.id,
        type: i.type,
        direction: i.direction,
        channel: i.channel,
        occurredAt: i.occurredAt.toISOString(),
      })),
      opportunity: lead.opportunity
        ? { id: lead.opportunity.id, stage: lead.opportunity.stage }
        : null,
    };
  });

  // -------------------------------------------------------------------------
  // POST /leads/:id/enrich — Déclenche l'enrichissement (async, 202)
  // -------------------------------------------------------------------------
  fastify.post<{ Params: { id: string } }>('/leads/:id/enrich', async (request, reply) => {
    const lead = await prisma.lead.findUnique({ where: { id: request.params.id } });
    if (!lead) return reply.code(404).send({ error: 'Lead not found' });

    const idempotencyKey = generateIdempotencyKey('enrich', lead.id, lead.updatedAt.toISOString());

    const job = await fastify.jobs.enqueue(
      JobType.ENRICH_LEAD,
      { leadId: lead.id },
      idempotencyKey,
    );

    await request.audit.log(AuditAction.LEAD_ENRICHED, {
      leadId: lead.id,
      metadata: { jobId: job.id },
    });

    return reply.code(202).send({
      jobId: job.id,
      status: job.status,
      idempotencyKey: job.idempotencyKey,
    });
  });

  // -------------------------------------------------------------------------
  // DELETE /leads/:id — Effacement RGPD
  // -------------------------------------------------------------------------
  fastify.delete<{ Params: { id: string } }>('/leads/:id', async (request, reply) => {
    const lead = await prisma.lead.findUnique({ where: { id: request.params.id } });
    if (!lead) return reply.code(404).send({ error: 'Lead not found' });

    // Anonymisation plutôt que suppression pour préserver l'intégrité référrentielle
    await prisma.lead.update({
      where: { id: lead.id },
      data: {
        firstNameEnc: null,
        lastNameEnc: null,
        emailEnc: null,
        phoneEnc: null,
        company: null,
        vehicleModel: null,
        vehicleYear: null,
        province: null,
        erasedAt: new Date(),
        status: LeadStatus.DISQUALIFIED,
      },
    });

    await request.audit.log(AuditAction.DATA_ERASED, {
      leadId: lead.id,
      entityType: 'Lead',
      entityId: lead.id,
    });

    return { success: true, erasedAt: new Date().toISOString() };
  });

  // -------------------------------------------------------------------------
  // Job handler : ENRICH_LEAD
  // -------------------------------------------------------------------------
  fastify.jobs.register(JobType.ENRICH_LEAD, async (payload) => {
    const leadId = payload.leadId as string;
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) throw new Error(`Lead ${leadId} not found`);

    // Construit le contexte pseudonymisé pour le LLM
    const contextParts: string[] = [];
    if (lead.company) contextParts.push(`Entreprise: ${lead.company}`);
    if (lead.vehicleModel) contextParts.push(`Véhicule: ${lead.vehicleModel}`);
    if (lead.vehicleYear) contextParts.push(`Année: ${lead.vehicleYear}`);
    if (lead.province) contextParts.push(`Province: ${lead.province}`);
    const context = contextParts.join('\n') || 'Aucune information disponible';

    const response = await fastify.services.llm.generate({
      messages: [
        { role: 'system', content: PROMPTS.enrichLead },
        { role: 'user', content: context },
      ],
      temperature: 0.3,
    });

    // Parse la réponse JSON du LLM (ou fallback)
    let enrichment: Record<string, unknown> = {};
    try {
      const jsonMatch = response.content.match(/\{[\s\S]*\}/);
      if (jsonMatch) enrichment = JSON.parse(jsonMatch[0]);
    } catch {
      enrichment = { summary: response.content };
    }

    await prisma.lead.update({
      where: { id: leadId },
      data: {
        status: LeadStatus.ENRICHED,
        vehicleModel: (enrichment.vehicleType as string) ?? lead.vehicleModel,
        province: (enrichment.region as string) ?? lead.province,
      },
    });

    return { enriched: true, provider: response.provider, enrichment } as Prisma.JsonObject;
  });
};

export default plugin;
