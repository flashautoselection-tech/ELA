import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import { AuditAction } from '@prisma/client';

declare module 'fastify' {
  interface FastifyRequest {
    audit: {
      log: (
        action: AuditAction,
        opts?: {
          leadId?: string;
          campaignId?: string;
          draftId?: string;
          opportunityId?: string;
          entityType?: string;
          entityId?: string;
          metadata?: Record<string, unknown>;
        },
      ) => Promise<void>;
    };
  }
}

const plugin: FastifyPluginAsync = async (fastify) => {
  fastify.decorateRequest('audit', null);

  fastify.addHook('onRequest', async (request, _reply) => {
    request.audit = {
      log: async (action, opts = {}) => {
        try {
          await fastify.services.prisma.auditEvent.create({
            data: {
              action,
              actorId: 'system',
              leadId: opts.leadId,
              campaignId: opts.campaignId,
              draftId: opts.draftId,
              opportunityId: opts.opportunityId,
              entityType: opts.entityType,
              entityId: opts.entityId,
              metadata: opts.metadata as object | undefined,
              ipAddress: request.ip,
              userAgent: request.headers['user-agent'],
            },
          });
        } catch (err) {
          fastify.log.error({ err, action }, 'Failed to write audit event');
        }
      },
    };
  });
};

export default fp(plugin, { name: 'ela-audit' });
