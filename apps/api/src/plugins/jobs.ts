import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import { JobType, JobStatus, type Prisma, type Job } from '@prisma/client';
import { generateIdempotencyKey } from '@ela/llm';

export type JobHandler = (payload: Prisma.JsonObject) => Promise<Prisma.JsonObject>;

declare module 'fastify' {
  interface FastifyInstance {
    jobs: {
      register: (type: JobType, handler: JobHandler) => void;
      enqueue: (
        type: JobType,
        payload: Prisma.JsonObject,
        idempotencyKey?: string,
      ) => Promise<{ id: string; status: JobStatus; idempotencyKey: string }>;
      get: (id: string) => Promise<Job | null>;
    };
  }
}

const plugin: FastifyPluginAsync = async (fastify) => {
  const handlers = new Map<JobType, JobHandler>();
  let processing = false;

  async function processQueue(): Promise<void> {
    if (processing) return;
    processing = true;

    try {
      while (true) {
        const job = await fastify.services.prisma.job.findFirst({
          where: { status: JobStatus.PENDING },
          orderBy: { createdAt: 'asc' },
        });
        if (!job) break;

        const handler = handlers.get(job.type);
        if (!handler) {
          await fastify.services.prisma.job.update({
            where: { id: job.id },
            data: {
              status: JobStatus.FAILED,
              error: `No handler registered for ${job.type}`,
              finishedAt: new Date(),
            },
          });
          continue;
        }

        await fastify.services.prisma.job.update({
          where: { id: job.id },
          data: { status: JobStatus.RUNNING, startedAt: new Date(), attempts: { increment: 1 } },
        });

        try {
          const result = await handler(job.payload as Prisma.JsonObject);
          await fastify.services.prisma.job.update({
            where: { id: job.id },
            data: { status: JobStatus.SUCCEEDED, result, finishedAt: new Date() },
          });
        } catch (err) {
          const attempts = job.attempts + 1;
          const failed = attempts >= job.maxAttempts;
          await fastify.services.prisma.job.update({
            where: { id: job.id },
            data: {
              status: failed ? JobStatus.FAILED : JobStatus.PENDING,
              error: err instanceof Error ? err.message : String(err),
              finishedAt: failed ? new Date() : null,
            },
          });
          if (failed) fastify.log.error({ jobId: job.id, err }, 'Job failed permanently');
        }
      }
    } finally {
      processing = false;
    }
  }

  function scheduleProcess(): void {
    setImmediate(() => void processQueue());
  }

  fastify.decorate('jobs', {
    register: (type, handler) => {
      handlers.set(type, handler);
    },

    enqueue: async (type, payload, idempotencyKey) => {
      const key = idempotencyKey ?? generateIdempotencyKey(type, JSON.stringify(payload));

      const existing = await fastify.services.prisma.job.findUnique({
        where: { idempotencyKey: key },
      });
      if (existing) {
        return { id: existing.id, status: existing.status, idempotencyKey: existing.idempotencyKey };
      }

      const job = await fastify.services.prisma.job.create({
        data: {
          type,
          status: JobStatus.PENDING,
          idempotencyKey: key,
          payload,
        },
      });

      scheduleProcess();
      return { id: job.id, status: job.status, idempotencyKey: job.idempotencyKey };
    },

    get: (id) => fastify.services.prisma.job.findUnique({ where: { id } }),
  });

  fastify.addHook('onClose', async () => {
    while (processing) {
      await new Promise((r) => setTimeout(r, 10));
    }
  });
};

export default fp(plugin, { name: 'ela-jobs' });
