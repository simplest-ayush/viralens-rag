import { prisma } from '@viral-lens/database';
import { createApp } from './app';
import { env } from './config/env';
import { getAiProvider } from './services/ai/provider';
import { ingestionQueue } from './services/ingestion/queue';
import { errorMessage, logger } from './utils/logger';

async function main() {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    logger.error('Cannot reach the database. Is it running? (npm run db:local)', {
      error: errorMessage(error).split('\n').pop(),
    });
    process.exit(1);
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    const ai = getAiProvider();
    logger.info(`ViralLens API listening on http://localhost:${env.PORT}`, {
      aiProvider: ai.name,
      embeddingModel: ai.embeddingModel,
      chatModel: ai.name === 'openai' ? env.OPENAI_MODEL : 'extractive (offline)',
    });
    if (ai.name === 'local') {
      logger.warn('AI_PROVIDER=local: answers are extractive quotes, not LLM generated. Set OPENAI_API_KEY + AI_PROVIDER=openai for real answers.');
    }
  });

  // Pick up documents whose processing was interrupted by the last shutdown.
  await ingestionQueue.recover().catch((error) => logger.error('Queue recovery failed', { error: errorMessage(error) }));

  const shutdown = (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void main();
