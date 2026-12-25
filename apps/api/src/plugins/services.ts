import type { FastifyPluginAsync } from 'fastify';
import fp from 'fastify-plugin';
import prisma from '@ela/prisma';
import { CompositeLLMAdapter } from '@ela/llm';
import type { AppConfig } from '../config';

export interface AppServices {
  prisma: typeof prisma;
  llm: CompositeLLMAdapter;
  config: AppConfig;
}

declare module 'fastify' {
  interface FastifyInstance {
    services: AppServices;
  }
}

interface ServicesOptions {
  config: AppConfig;
}

const plugin: FastifyPluginAsync<ServicesOptions> = async (fastify, opts) => {
  const config = opts.config;

  const llm = new CompositeLLMAdapter({
    baseUrl: config.ollamaBaseUrl,
    model: config.ollamaModel,
    fallbackEnabled: config.llmFallbackEnabled,
  });

  fastify.decorate('services', {
    prisma,
    llm,
    config,
  });
};

export default fp(plugin, { name: 'ela-services' });
