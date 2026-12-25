import type { FastifyPluginAsync } from 'fastify';
import { CampaignStatus, AuditAction, JobType } from '@prisma/client';
import { generateIdempotencyKey } from '@ela/llm';

interface CreateCampaignBody {
  name: string;
  description?: string;
  channel: 'email' | 'sms';
  leadIds: string[];
  maxSendPerDay?: number;
  scheduledAt?: string;
}

const plugin: FastifyPluginAsync = async (fastify) => {
  const { prisma, config } = fastify.services;

  // -------------------------------------------------------------------------
  // POST /campaigns — Créer une campagne
  // -------------------------------------------------------------------------
  fastify.post<{ Body: CreateCampaignBody }>('/campaigns', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'channel', 'leadIds'],
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          channel: { type: 'string', enum: ['email', 'sms'] },
          leadIds: { type: 'array', items: { type: 'string' } },
          maxSendPerDay: { type: 'integer', default: 50 },
          scheduledAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  }, async (request, reply) => {
    const body = request.body;
    const maxPerDay = body.channel === 'email'
      ? Math.min(body.maxSendPerDay ?? config.maxEmailsPerDay, config.maxEmailsPerDay)
      : Math.min(body.maxSendPerDay ?? config.maxSmsPerDay, config.maxSmsPerDay);

    const campaign = await prisma.campaign.create({
      data: {
        name: body.name,
        description: body.description,
        channel: body.channel,
        status: CampaignStatus.DRAFT,
        maxSendPerDay: maxPerDay,
        scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
        leads: {
          create: body.leadIds.map((leadId) => ({ leadId })),
        },
      },
      include: { leads: true },
    });

    await request.audit.log(AuditAction.CAMPAIGN_LAUNCHED, {
      campaignId: campaign.id,
      entityType: 'Campaign',
      entityId: campaign.id,
      metadata: { action: 'created', channel: campaign.channel, leadCount: body.leadIds.length },
    });

    return reply.code(201).send({
      id: campaign.id,
      name: campaign.name,
      channel: campaign.channel,
      status: campaign.status,
      leadCount: campaign.leads.length,
      maxSendPerDay: campaign.maxSendPerDay,
      createdAt: campaign.createdAt.toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // GET /campaigns — Liste des campagnes
  // -------------------------------------------------------------------------
  fastify.get('/campaigns', async () => {
    const campaigns = await prisma.campaign.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { leads: true, drafts: true } } },
    });

    return campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      channel: c.channel,
      status: c.status,
      leadCount: c._count.leads,
      draftCount: c._count.drafts,
      maxSendPerDay: c.maxSendPerDay,
      createdAt: c.createdAt.toISOString(),
      launchedAt: c.launchedAt?.toISOString() ?? null,
    }));
  });

  // -------------------------------------------------------------------------
  // GET /campaigns/:id — Détail d'une campagne
  // -------------------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/campaigns/:id', async (request, reply) => {
    const campaign = await prisma.campaign.findUnique({
      where: { id: request.params.id },
      include: {
        leads: { include: { lead: { select: { id: true, pseudonym: true, status: true, company: true } } } },
        drafts: { select: { id: true, status: true, channel: true, createdAt: true } },
      },
    });

    if (!campaign) return reply.code(404).send({ error: 'Campaign not found' });

    return {
      id: campaign.id,
      name: campaign.name,
      description: campaign.description,
      channel: campaign.channel,
      status: campaign.status,
      maxSendPerDay: campaign.maxSendPerDay,
      leads: campaign.leads.map((cl) => cl.lead),
      drafts: campaign.drafts.map((d) => ({
        id: d.id,
        status: d.status,
        channel: d.channel,
        createdAt: d.createdAt.toISOString(),
      })),
      createdAt: campaign.createdAt.toISOString(),
      launchedAt: campaign.launchedAt?.toISOString() ?? null,
    };
  });

  // -------------------------------------------------------------------------
  // POST /campaigns/:id/generate-drafts — Génère les brouillons (async, 202)
  // -------------------------------------------------------------------------
  fastify.post<{ Params: { id: string } }>('/campaigns/:id/generate-drafts', async (request, reply) => {
    const campaign = await prisma.campaign.findUnique({
      where: { id: request.params.id },
      include: { leads: true },
    });
    if (!campaign) return reply.code(404).send({ error: 'Campaign not found' });

    if (campaign.leads.length === 0) {
      return reply.code(400).send({ error: 'Campaign has no leads' });
    }

    const idempotencyKey = generateIdempotencyKey('drafts', campaign.id);

    const job = await fastify.jobs.enqueue(
      JobType.GENERATE_DRAFT,
      { campaignId: campaign.id },
      idempotencyKey,
    );

    return reply.code(202).send({
      jobId: job.id,
      status: job.status,
      idempotencyKey: job.idempotencyKey,
      message: 'Draft generation queued',
    });
  });

  // -------------------------------------------------------------------------
  // POST /campaigns/:id/launch — Lance la campagne (nécessite drafts approuvés)
  // -------------------------------------------------------------------------
  fastify.post<{ Params: { id: string } }>('/campaigns/:id/launch', async (request, reply) => {
    const campaign = await prisma.campaign.findUnique({
      where: { id: request.params.id },
      include: {
        drafts: true,
        leads: { include: { lead: true } },
      },
    });
    if (!campaign) return reply.code(404).send({ error: 'Campaign not found' });

    // Vérifications de sécurité
    const pendingDrafts = campaign.drafts.filter((d) => d.status === 'PENDING_APPROVAL');
    if (pendingDrafts.length > 0) {
      return reply.code(409).send({
        error: 'Cannot launch: some drafts are pending approval',
        pendingCount: pendingDrafts.length,
      });
    }

    const approvedDrafts = campaign.drafts.filter((d) => d.status === 'APPROVED');
    if (approvedDrafts.length === 0 && campaign.drafts.length > 0) {
      return reply.code(409).send({
        error: 'Cannot launch: no drafts have been approved',
      });
    }

    // Vérifie les consentements
    const leadsWithoutConsent = campaign.leads.filter((cl) => {
      if (campaign.channel === 'email') return !cl.lead.consentEmail;
      return !cl.lead.consentSms;
    });
    if (leadsWithoutConsent.length > 0) {
      return reply.code(409).send({
        error: 'Cannot launch: some leads lack consent for this channel',
        count: leadsWithoutConsent.length,
      });
    }

    const idempotencyKey = generateIdempotencyKey('launch', campaign.id);

    const job = await fastify.jobs.enqueue(
      JobType.LAUNCH_CAMPAIGN,
      { campaignId: campaign.id },
      idempotencyKey,
    );

    await request.audit.log(AuditAction.CAMPAIGN_LAUNCHED, {
      campaignId: campaign.id,
      metadata: { jobId: job.id, approvedDrafts: approvedDrafts.length },
    });

    return reply.code(202).send({
      jobId: job.id,
      status: job.status,
      idempotencyKey: job.idempotencyKey,
      message: 'Campaign launch queued',
    });
  });

  // -------------------------------------------------------------------------
  // Job handler : GENERATE_DRAFT
  // -------------------------------------------------------------------------
  fastify.jobs.register(JobType.GENERATE_DRAFT, async (payload) => {
    const campaignId = payload.campaignId as string;
    const { PROMPTS } = await import('@ela/llm');

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: { leads: { include: { lead: true } } },
    });
    if (!campaign) throw new Error(`Campaign ${campaignId} not found`);

    const createdDrafts: string[] = [];

    for (const campaignLead of campaign.leads) {
      const lead = campaignLead.lead;

      // Vérifie si un draft existe déjà pour ce lead+campagne
      const existing = await prisma.draft.findFirst({
        where: { campaignId, leadId: lead.id },
      });
      if (existing) continue;

      // Construit le contexte pseudonymisé
      const context = [
        lead.company ? `Entreprise: ${lead.company}` : null,
        lead.vehicleModel ? `Véhicule: ${lead.vehicleModel}` : null,
        lead.province ? `Province: ${lead.province}` : null,
      ].filter(Boolean).join('\n') || 'Lead automobile';

      const systemPrompt = campaign.channel === 'email'
        ? PROMPTS.generateEmailDraft
        : PROMPTS.generateSmsDraft;

      const response = await fastify.services.llm.generate({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: context },
        ],
        temperature: 0.7,
      });

      const idempotencyKey = generateIdempotencyKey('draft', campaignId, lead.id);

      const draft = await prisma.draft.create({
        data: {
          campaignId,
          leadId: lead.id,
          channel: campaign.channel,
          subject: campaign.channel === 'email' ? 'Votre diagnostic automobile gratuit' : null,
          bodyPseudonymized: response.content,
          status: 'PENDING_APPROVAL',
          idempotencyKey,
        },
      });

      createdDrafts.push(draft.id);
    }

    return { draftsCreated: createdDrafts.length, draftIds: createdDrafts };
  });

  // -------------------------------------------------------------------------
  // Job handler : LAUNCH_CAMPAIGN
  // -------------------------------------------------------------------------
  fastify.jobs.register(JobType.LAUNCH_CAMPAIGN, async (payload) => {
    const campaignId = payload.campaignId as string;

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: { drafts: { where: { status: 'APPROVED' } } },
    });
    if (!campaign) throw new Error(`Campaign ${campaignId} not found`);

    await prisma.campaign.update({
      where: { id: campaignId },
      data: { status: CampaignStatus.LAUNCHED, launchedAt: new Date() },
    });

    // Enqueue l'envoi de chaque draft approuvé
    const sentJobs: string[] = [];
    for (const draft of campaign.drafts) {
      const sendJob = await fastify.jobs.enqueue(JobType.SEND_MESSAGE, {
        draftId: draft.id,
      });
      sentJobs.push(sendJob.id);
    }

    return { launched: true, messagesQueued: sentJobs.length, jobIds: sentJobs };
  });
};

export default plugin;
