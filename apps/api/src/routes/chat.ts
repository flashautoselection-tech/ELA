import type { FastifyPluginAsync } from 'fastify';

interface ChatBody {
  message: string;
}

interface AIServiceConfig {
  url: string;
  apiKey: string;
  model?: string;
}

function getAIConfig(): AIServiceConfig | null {
  const url = process.env.AI_SERVICE_URL;
  const apiKey = process.env.AI_SERVICE_API_KEY;
  if (!url || !apiKey) return null;
  return { url, apiKey, model: process.env.AI_SERVICE_MODEL };
}

const plugin: FastifyPluginAsync = async (fastify) => {
  // -------------------------------------------------------------------------
  // POST /chat — Proxy vers le service IA configuré
  // La clé API reste côté serveur (variable d'environnement), jamais exposee.
  // -------------------------------------------------------------------------
  fastify.post<{ Body: ChatBody }>('/chat', async (request, reply) => {
    const config = getAIConfig();

    if (!config) {
      return reply.code(503).send({
        error: "Service IA non configuré. Définis AI_SERVICE_URL et AI_SERVICE_API_KEY côté serveur.",
      });
    }

    const message = request.body.message?.trim();
    if (!message) {
      return reply.code(400).send({ error: 'Message requis' });
    }

    // Limite de longueur pour éviter les abus
    if (message.length > 4000) {
      return reply.code(400).send({ error: 'Message trop long (max 4000 caractères)' });
    }

    try {
      // Appel au service IA configuré par l'utilisateur
      // Format compatible avec la plupart des APIs chat (OpenAI-like)
      const aiRes = await fetch(config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            {
              role: 'system',
              content:
                "Tu es l'assistant du dashboard ELA, une plateforme de lead generation automobile. " +
                'Aide l\'utilisateur à gérer ses leads, campaigns, brouillons et opportunités CRM. ' +
                'Réponds de manière concise et professionnelle. Ne demande jamais de données personnelles sensibles.',
            },
            { role: 'user', content: message },
          ],
          max_tokens: 500,
        }),
        signal: AbortSignal.timeout(30_000),
      });

      if (!aiRes.ok) {
        fastify.log.error({ status: aiRes.status }, 'AI service error');
        return reply.code(502).send({ error: 'Le service IA a retourné une erreur' });
      }

      const data = (await aiRes.json()) as {
        choices?: Array<{ message: { content: string } }>;
        response?: string;
        content?: string;
      };

      // Supporte plusieurs formats de réponse courants
      const response =
        data.choices?.[0]?.message?.content ?? data.response ?? data.content ?? '';

      return { response };
    } catch (err) {
      fastify.log.error({ err }, 'Chat proxy error');
      return reply.code(502).send({ error: 'Service IA inaccessible' });
    }
  });

  // -------------------------------------------------------------------------
  // GET /chat/status — Vérifie si le service IA est configuré
  // -------------------------------------------------------------------------
  fastify.get('/chat/status', async () => {
    const config = getAIConfig();
    return { configured: config !== null };
  });
};

export default plugin;
