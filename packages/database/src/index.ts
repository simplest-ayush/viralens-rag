import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

const globalForPrisma = globalThis as unknown as { __viralLensPrisma?: PrismaClient };

/** Single shared Prisma client (survives hot reloads in dev). */
export const prisma: PrismaClient =
  globalForPrisma.__viralLensPrisma ??
  new PrismaClient({ log: process.env.PRISMA_LOG === 'query' ? ['query', 'warn', 'error'] : ['warn', 'error'] });

if (process.env.NODE_ENV !== 'production') globalForPrisma.__viralLensPrisma = prisma;
