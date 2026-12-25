import type { FastifyPluginAsync } from 'fastify';
import { DraftStatus, AuditAction, InteractionType, InteractionDirection, OpportunityStage, JobType } from '@prisma/client';
import { generateIdempotencyKey, encrypt } from '@ela/llm';

interface ApproveBody {
  approvedBy: string;
}

interface RejectBody {
  rejectedBy: string;
  reason: string;
}

interface LogInteractionBody {
  leadId: string;
  draftId?: string;
  type: InteractionType;
  direction: InteractionDirection;
  channel: 'email' | 'sms' | 'phone';
  content?: string;
  metadata?: Record<string, unknown>;
}

const plugin: FastifyPluginAsync = async (fastify) => {
  const { prisma, config } = fastify.services;

  // -------------------------------------------------------------------------
  // GET /drafts/pending — Liste des brouillons en attente d'approbation
  // -------------------------------------------------------------------------
  fastify.get('/drafts/pending', async () => {
    const drafts = await prisma.draft.findMany({
      where: { status: DraftStatus.PENDING_APPROVAL },
      include: {
        lead: { select: { id: true, pseudonym: true, company: true, vehicleModel: true } },
        campaign: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return drafts.map((d) => ({
      id: d.id,
      campaign: d.campaign,
      lead: d.lead,
      channel: d.channel,
      subject: d.subject,
      body: d.bodyPseudonymized,
      status: d.status,
      createdAt: d.createdAt.toISOString(),
    }));
  });

  // -------------------------------------------------------------------------
  // GET /drafts/:id — Détail d'un brouillon
  // -------------------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/drafts/:id', async (request, reply) => {
    const draft = await prisma.draft.findUnique({
      where: { id: request.params.id },
      include: {
        lead: true,
        campaign: { select: { id: true, name: true, channel: true } },
      },
    });
    if (!draft) return reply.code(404).send({ error: 'Draft not found' });

    return {
      id: draft.id,
      campaign: draft.campaign,
      lead: {
        id: draft.lead.id,
        pseudonym: draft.lead.pseudonym,
        company: draft.lead.company,
        vehicleModel: draft.lead.vehicleModel,
      },
      channel: draft.channel,
      subject: draft.subject,
      body: draft.bodyPseudonymized,
      status: draft.status,
      approvedBy: draft.approvedBy,
      approvedAt: draft.approvedAt?.toISOString() ?? null,
      rejectedReason: draft.rejectedReason,
      sentAt: draft.sentAt?.toISOString() ?? null,
      createdAt: draft.createdAt.toISOString(),
    };
  });

  // -------------------------------------------------------------------------
  // POST /drafts/:id/approve — Approuve un brouillon (validation humaine)
  // -------------------------------------------------------------------------
  fastify.post<{ Params: { id: string }; Body: ApproveBody }>('/drafts/:id/approve', async (request, reply) => {
    const draft = await prisma.draft.findUnique({ where: { id: request.params.id } });
    if (!draft) return reply.code(404).send({ error: 'Draft not found' });

    if (draft.status !== DraftStatus.PENDING_APPROVAL) {
      return reply.code(409).send({ error: `Draft is ${draft.status}, cannot approve` });
    }

    const updated = await prisma.draft.update({
      where: { id: draft.id },
      data: {
        status: DraftStatus.APPROVED,
        approvedBy: request.body.approvedBy,
        approvedAt: new Date(),
      },
    });

    await request.audit.log(AuditAction.DRAFT_APPROVED, {
      draftId: draft.id,
      leadId: draft.leadId,
      campaignId: draft.campaignId,
      metadata: { approvedBy: request.body.approvedBy },
    });

    return {
      id: updated.id,
      status: updated.status,
      approvedBy: updated.approvedBy,
      approvedAt: updated.approvedAt?.toISOString(),
    };
  });

  // -------------------------------------------------------------------------
  // POST /drafts/:id/reject — Rejette un brouillon
  // -------------------------------------------------------------------------
  fastify.post<{ Params: { id: string }; Body: RejectBody }>('/drafts/:id/reject', async (request, reply) => {
    const draft = await prisma.draft.findUnique({ where: { id: request.params.id } });
    if (!draft) return reply.code(404).send({ error: 'Draft not found' });

    if (draft.status !== DraftStatus.PENDING_APPROVAL) {
      return reply.code(409).send({ error: `Draft is ${draft.status}, cannot reject` });
    }

    const updated = await prisma.draft.update({
      where: { id: draft.id },
      data: {
        status: DraftStatus.REJECTED,
        rejectedReason: request.body.reason,
      },
    });

    await request.audit.log(AuditAction.DRAFT_REJECTED, {
      draftId: draft.id,
      leadId: draft.leadId,
      campaignId: draft.campaignId,
      metadata: { rejectedBy: request.body.rejectedBy, reason: request.body.reason },
    });

    return {
      id: updated.id,
      status: updated.status,
      rejectedReason: updated.rejectedReason,
    };
  });

  // -------------------------------------------------------------------------
  // POST /interactions — Enregistre une interaction
  // -------------------------------------------------------------------------
  fastify.post<{ Body: LogInteractionBody }>('/interactions', async (request, reply) => {
    const body = request.body;

    const lead = await prisma.lead.findUnique({ where: { id: body.leadId } });
    if (!lead) return reply.code(404).send({ error: 'Lead not found' });

    const encKey = config.encryptionKey;

    const interaction = await prisma.interaction.create({
      data: {
        leadId: body.leadId,
        draftId: body.draftId,
        type: body.type,
        direction: body.direction,
        channel: body.channel,
        contentEnc: body.content ? encrypt(body.content, encKey) : null,
        metadata: body.metadata as object | undefined,
      },
    });

    await request.audit.log(AuditAction.INTERACTION_LOGGED, {
      leadId: body.leadId,
      draftId: body.draftId,
      entityType: 'Interaction',
      entityId: interaction.id,
      metadata: { type: body.type, direction: body.direction },
    });

    // Met à jour l'étape CRM si une réponse est reçue
    if (body.direction === 'INBOUND' && body.type === 'REPLY_RECEIVED') {
      const opportunity = await prisma.opportunity.upsert({
        where: { leadId: body.leadId },
        create: { leadId: body.leadId, stage: OpportunityStage.CONTACTED },
        update: {
          stage: OpportunityStage.CONTACTED,
        },
      });

      await request.audit.log(AuditAction.STAGE_CHANGED, {
        leadId: body.leadId,
        opportunityId: opportunity.id,
        metadata: { from: 'NEW', to: 'CONTACTED' },
      });
    }

    return reply.code(201).send({
      id: interaction.id,
      type: interaction.type,
      direction: interaction.direction,
      occurredAt: interaction.occurredAt.toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // GET /interactions?leadId=... — Historique des interactions
  // -------------------------------------------------------------------------
  fastify.get('/interactions', async (request, reply) => {
    const { leadId } = request.query as { leadId?: string };
    if (!leadId) return reply.code(400).send({ error: 'leadId query param required' });

    const interactions = await prisma.interaction.findMany({
      where: { leadId },
      orderBy: { occurredAt: 'desc' },
      select: {
        id: true,
        type: true,
        direction: true,
        channel: true,
        metadata: true,
        occurredAt: true,
      },
    });

    return interactions.map((i) => ({
      ...i,
      occurredAt: i.occurredAt.toISOString(),
    }));
  });

  // -------------------------------------------------------------------------
  // Job handler : SEND_MESSAGE
  // -------------------------------------------------------------------------
  fastify.jobs.register(JobType.SEND_MESSAGE, async (payload) => {
    const draftId = payload.draftId as string;

    const draft = await prisma.draft.findUnique({
      where: { id: draftId },
      include: { lead: true, campaign: true },
    });
    if (!draft) throw new Error(`Draft ${draftId} not found`);

    // Vérifications de sécurité AVANT envoi
    if (draft.status !== DraftStatus.APPROVED) {
      throw new Error(`Draft ${draftId} is not approved (status: ${draft.status})`);
    }

    // Vérification du consentement
    const hasConsent = draft.channel === 'email' ? draft.lead.consentEmail : draft.lead.consentSms;
    if (!hasConsent) {
      throw new Error(`Lead ${draft.leadId} lacks consent for ${draft.channel}`);
    }

    // Vérification du plafond d'envoi du jour
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sentToday = await prisma.interaction.count({
      where: {
        leadId: draft.leadId,
        type: draft.channel === 'email' ? InteractionType.EMAIL_SENT : InteractionType.SMS_SENT,
        occurredAt: { gte: today },
      },
    });
    const dailyLimit = draft.channel === 'email' ? config.maxEmailsPerDay : config.maxSmsPerDay;
    if (sentToday >= dailyLimit) {
      throw new Error(`Daily send limit reached (${dailyLimit}/${draft.channel})`);
    }

    // Simulation d'envoi (intégration email/SMS réelle à ajouter)
    // En production : brancher un provider email/SMS ici
    const sentAt = new Date();

    await prisma.$transaction([
      prisma.draft.update({
        where: { id: draftId },
        data: { status: DraftStatus.SENT, sentAt },
      }),
      prisma.interaction.create({
        data: {
          leadId: draft.leadId,
          draftId: draft.id,
          type: draft.channel === 'email' ? InteractionType.EMAIL_SENT : InteractionType.SMS_SENT,
          direction: InteractionDirection.OUTBOUND,
          channel: draft.channel,
          metadata: { provider: 'simulated', bodyPreview: draft.bodyPseudonymized.slice(0, 100) },
        },
      }),
    ]);

    await prisma.auditEvent.create({
      data: {
        action: AuditAction.MESSAGE_SENT,
        actorId: 'system',
        leadId: draft.leadId,
        campaignId: draft.campaignId,
        draftId: draft.id,
        metadata: { channel: draft.channel, provider: 'simulated' },
      },
    });

    return { sent: true, draftId, sentAt: sentAt.toISOString(), provider: 'simulated' };
  });
};

export default plugin;
