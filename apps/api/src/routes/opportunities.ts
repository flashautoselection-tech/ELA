import type { FastifyPluginAsync } from 'fastify';
import { OpportunityStage, AuditAction } from '@prisma/client';

const VALID_TRANSITIONS: Record<OpportunityStage, OpportunityStage[]> = {
  NEW: [OpportunityStage.CONTACTED, OpportunityStage.LOST],
  CONTACTED: [OpportunityStage.QUALIFIED, OpportunityStage.LOST],
  QUALIFIED: [OpportunityStage.APPOINTMENT_SET, OpportunityStage.LOST],
  APPOINTMENT_SET: [OpportunityStage.WON, OpportunityStage.LOST],
  WON: [],
  LOST: [],
};

const plugin: FastifyPluginAsync = async (fastify) => {
  const { prisma } = fastify.services;

  // -------------------------------------------------------------------------
  // GET /opportunities — Kanban des opportunités
  // -------------------------------------------------------------------------
  fastify.get('/opportunities', async (request, reply) => {
    const { stage } = request.query as { stage?: OpportunityStage };

    const opportunities = await prisma.opportunity.findMany({
      where: stage ? { stage } : undefined,
      include: {
        lead: { select: { id: true, pseudonym: true, company: true, vehicleModel: true, province: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // Groupby stage pour la vue Kanban
    const kanban: Record<string, unknown[]> = {
      NEW: [],
      CONTACTED: [],
      QUALIFIED: [],
      APPOINTMENT_SET: [],
      WON: [],
      LOST: [],
    };

    for (const opp of opportunities) {
      kanban[opp.stage].push({
        id: opp.id,
        lead: opp.lead,
        value: opp.value,
        notes: opp.notes,
        updatedAt: opp.updatedAt.toISOString(),
      });
    }

    return kanban;
  });

  // -------------------------------------------------------------------------
  // GET /opportunities/:id — Détail d'une opportunité
  // -------------------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/opportunities/:id', async (request, reply) => {
    const opp = await prisma.opportunity.findUnique({
      where: { id: request.params.id },
      include: { lead: true },
    });
    if (!opp) return reply.code(404).send({ error: 'Opportunity not found' });

    return {
      id: opp.id,
      lead: { id: opp.lead.id, pseudonym: opp.lead.pseudonym, company: opp.lead.company },
      stage: opp.stage,
      value: opp.value,
      notes: opp.notes,
      createdAt: opp.createdAt.toISOString(),
      updatedAt: opp.updatedAt.toISOString(),
      closedAt: opp.closedAt?.toISOString() ?? null,
    };
  });

  // -------------------------------------------------------------------------
  // PATCH /opportunities/:id/stage — Change l'étape CRM
  // -------------------------------------------------------------------------
  fastify.patch<{ Params: { id: string }; Body: { stage: OpportunityStage; notes?: string } }>(
    '/opportunities/:id/stage',
    async (request, reply) => {
      const opp = await prisma.opportunity.findUnique({ where: { id: request.params.id } });
      if (!opp) return reply.code(404).send({ error: 'Opportunity not found' });

      const newStage = request.body.stage;
      const allowed = VALID_TRANSITIONS[opp.stage] ?? [];

      if (!allowed.includes(newStage)) {
        return reply.code(409).send({
          error: `Invalid transition from ${opp.stage} to ${newStage}`,
          allowedTransitions: allowed,
        });
      }

      const updated = await prisma.opportunity.update({
        where: { id: opp.id },
        data: {
          stage: newStage,
          notes: request.body.notes ?? opp.notes,
          closedAt: newStage === 'WON' || newStage === 'LOST' ? new Date() : null,
        },
      });

      await request.audit.log(AuditAction.STAGE_CHANGED, {
        opportunityId: opp.id,
        leadId: opp.leadId,
        metadata: { from: opp.stage, to: newStage },
      });

      return {
        id: updated.id,
        stage: updated.stage,
        updatedAt: updated.updatedAt.toISOString(),
        closedAt: updated.closedAt?.toISOString() ?? null,
      };
    },
  );

  // -------------------------------------------------------------------------
  // POST /opportunities — Crée une opportunité pour un lead
  // -------------------------------------------------------------------------
  fastify.post<{ Body: { leadId: string; value?: number; notes?: string } }>('/opportunities', async (request, reply) => {
    const { leadId, value, notes } = request.body;

    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) return reply.code(404).send({ error: 'Lead not found' });

    const opp = await prisma.opportunity.upsert({
      where: { leadId },
      create: {
        leadId,
        stage: OpportunityStage.NEW,
        value: value ? String(value) : null,
        notes,
      },
      update: {},
    });

    return reply.code(201).send({
      id: opp.id,
      leadId: opp.leadId,
      stage: opp.stage,
      createdAt: opp.createdAt.toISOString(),
    });
  });
};

export default plugin;
