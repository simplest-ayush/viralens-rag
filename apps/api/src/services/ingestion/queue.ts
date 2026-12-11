import { prisma } from '@viral-lens/database';
import { env } from '../../config/env';
import { errorMessage, logger } from '../../utils/logger';
import { processVersion } from './pipeline';

/**
 * In-process background queue with bounded concurrency.
 *
 * The queue itself holds no durable state: the source of truth is each
 * version's `status` column. If the server dies mid-job, `recover()` re-enqueues
 * everything that is still UPLOADED / PROCESSING on the next boot.
 *
 * Trade-off: a single API instance is assumed. For multiple instances swap this
 * for a real queue (BullMQ, SQS, pg-boss) — the pipeline's atomic claim step
 * already makes double delivery safe.
 */
class IngestionQueue {
  private readonly pending: string[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private waiters: Array<() => void> = [];
  private active = 0;

  enqueue(versionId: string, delayMs = 0) {
    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.enqueue(versionId);
      }, delayMs);
      this.timers.add(timer);
      return;
    }
    this.pending.push(versionId);
    this.pump();
  }

  private pump() {
    while (this.active < env.INGEST_CONCURRENCY && this.pending.length > 0) {
      const versionId = this.pending.shift()!;
      this.active++;
      processVersion(versionId)
        .then((result) => {
          if (result.retryInMs !== undefined) this.enqueue(versionId, result.retryInMs);
        })
        .catch((error) => logger.error('Ingestion job crashed', { versionId, error: errorMessage(error) }))
        .finally(() => {
          this.active--;
          this.pump();
          this.notifyIfIdle();
        });
    }
  }

  private get idle() {
    return this.active === 0 && this.pending.length === 0 && this.timers.size === 0;
  }

  private notifyIfIdle() {
    if (!this.idle) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Resolves once nothing is running, queued or scheduled for retry. */
  onIdle(): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Re-enqueue work that was interrupted by a restart. */
  async recover() {
    await prisma.documentVersion.updateMany({ where: { status: 'PROCESSING' }, data: { status: 'UPLOADED' } });
    const unfinished = await prisma.documentVersion.findMany({
      where: { status: 'UPLOADED' },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const version of unfinished) this.enqueue(version.id);
    if (unfinished.length > 0) logger.info('Recovered unfinished ingestion jobs', { count: unfinished.length });
  }
}

export const ingestionQueue = new IngestionQueue();
