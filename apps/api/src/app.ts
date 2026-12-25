import './env';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimitPlugin from '@fastify/rate-limit';
import { loadConfig, validateConfig, type AppConfig } from './config';
import servicesPlugin from './plugins/services';
import auditPlugin from './plugins/audit';
import jobsPlugin from './plugins/jobs';

import leadsRoutes from './routes/leads';
import campaignsRoutes from './routes/campaigns';
import draftsRoutes from './routes/drafts';
import opportunitiesRoutes from './routes/opportunities';
import jobsRoutes from './routes/jobs';
import chatRoutes from './routes/chat';

declare module 'fastify' {
  interface FastifyInstance {
    config: AppConfig;
  }
}

export async function buildApp(overrideConfig?: Partial<AppConfig>) {
  const config = { ...loadConfig(), ...overrideConfig };
  validateConfig(config);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          '*.emailEnc',
          '*.phoneEnc',
          '*.firstNameEnc',
          '*.lastNameEnc',
          '*.contentEnc',
          '*.bodyRendered',
          '*.password',
          '*.secret',
          '*.token',
        ],
        remove: true,
      },
    },
  });

  // Plugins de sécurité
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    origin: process.env.CORS_ORIGIN ?? '*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });
  await app.register(rateLimitPlugin, { max: 100, timeWindow: '1 minute' });

  // Plugins métier (config passée via options)
  await app.register(servicesPlugin, { config });
  await app.register(auditPlugin);
  await app.register(jobsPlugin);

  // Routes
  await app.register(leadsRoutes, { prefix: '/api/v1' });
  await app.register(campaignsRoutes, { prefix: '/api/v1' });
  await app.register(draftsRoutes, { prefix: '/api/v1' });
  await app.register(opportunitiesRoutes, { prefix: '/api/v1' });
  await app.register(jobsRoutes, { prefix: '/api/v1' });
  await app.register(chatRoutes, { prefix: '/api/v1' });

  // Health check
  app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  app.get('/', async () => ({
    name: 'ELA API',
    version: '0.1.0',
  }));

  // Handler d'erreurs global
  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error, method: request.method, url: request.url });
    const statusCode = error.statusCode ?? 500;
    reply.code(statusCode).send({
      error: statusCode === 500 ? 'Internal Server Error' : error.message,
      ...(process.env.NODE_ENV !== 'production' && { stack: error.stack }),
    });
  });

  // Expose config pour server.ts
  app.decorate('config', config);

  return app;
}
