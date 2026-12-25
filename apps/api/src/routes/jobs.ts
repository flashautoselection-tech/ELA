import type { FastifyPluginAsync } from 'fastify';

const plugin: FastifyPluginAsync = async (fastify) => {
  // -------------------------------------------------------------------------
  // GET /jobs/:id — Statut d'un job
  // -------------------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/jobs/:id', async (request, reply) => {
    const job = await fastify.jobs.get(request.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found' });

    return {
      id: job.id,
      type: job.type,
      status: job.status,
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      error: job.error,
      result: job.result,
      createdAt: job.createdAt.toISOString(),
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
    };
  });

  // -------------------------------------------------------------------------
  // GET /jobs — Liste des jobs (admin)
  // -------------------------------------------------------------------------
  fastify.get('/jobs', async (request, reply) => {
    const { status, limit = '50' } = request.query as { status?: string; limit?: string };

    const jobs = await fastify.services.prisma.job.findMany({
      where: status ? { status: status as never } : undefined,
      take: Math.min(parseInt(limit, 10), 100),
      orderBy: { createdAt: 'desc' },
    });

    return jobs.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      attempts: j.attempts,
      error: j.error,
      createdAt: j.createdAt.toISOString(),
    }));
  });
};

export default plugin;
