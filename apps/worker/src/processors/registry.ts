import { Queue, Worker, type Job } from 'bullmq';
import {
  createSystemClient,
  createTenantClient,
  DomainEventSystemRepository,
  type SystemClient,
  type TenantClient,
  type OutboxKind,
} from '@phobo/database';
import type { MetaAdapter } from '@phobo/meta-adapter';
import { systemContext, tenantContext } from '@phobo/shared';
import type { StorageAdapter } from '@phobo/storage';
import type { Logger } from 'pino';
import type { WorkerSecrets } from '../secrets.js';
import type { OutboxJob } from '../dispatcher/dispatcher.js';

export interface ProcessorContext {
  systemDb: SystemClient;
  tenant(organizationId: string): TenantClient;
  secrets: WorkerSecrets;
  adapter: MetaAdapter | null;
  storage: StorageAdapter;
  logger: Logger;
  events: EventWriter;
}

export type ProcessorHandler = (job: OutboxJob, ctx: ProcessorContext) => Promise<void>;

const registry = new Map<OutboxKind, ProcessorHandler>();

export function registerProcessor(kind: OutboxKind, handler: ProcessorHandler): void {
  if (registry.has(kind)) throw new Error(`Processor ${kind} đã được đăng ký`);
  registry.set(kind, handler);
}

export function clearProcessorRegistryForTests(): void {
  registry.clear();
}

export interface StartProcessorsOptions {
  redisUrl: string;
  logger: Logger;
  secrets: WorkerSecrets;
  adapter: MetaAdapter | null;
  storage: StorageAdapter;
  concurrency: Partial<Record<OutboxKind, number>>;
}

export async function startRegisteredProcessors(options: StartProcessorsOptions): Promise<{
  workers: Worker[];
  queues: Queue[];
}> {
  const workers: Worker[] = [];
  const queues: Queue[] = [];
  for (const [kind, handler] of registry.entries()) {
    const connection = { url: options.redisUrl, maxRetriesPerRequest: null };
    const worker = new Worker<OutboxJob>(
      kind,
      async (bullJob: Job<OutboxJob>) => {
        const jobLogger = options.logger.child({
          jobId: bullJob.id,
          organizationId: bullJob.data.organizationId,
          kind,
        });
        const sysCtx = systemContext(`worker:${kind}`);
        const events = new EventWriter(new DomainEventSystemRepository(sysCtx));
        const ctx: ProcessorContext = {
          systemDb: createSystemClient(sysCtx),
          tenant: (organizationId) => createTenantClient(tenantContext(organizationId, null)),
          secrets: options.secrets,
          adapter: options.adapter,
          storage: options.storage,
          logger: jobLogger,
          events,
        };
        try {
          await handler(bullJob.data, ctx);
        } catch (error) {
          jobLogger.error(
            {
              aggregateId: bullJob.data.aggregateId,
              errorClass: error instanceof Error ? error.name : typeof error,
            },
            'worker processor failed',
          );
          await events.jobFailed(bullJob.data, error);
          throw error;
        }
      },
      { connection, concurrency: options.concurrency[kind] ?? (kind === 'publish' ? 1 : 2) },
    );
    worker.on('error', (error) => options.logger.error({ kind, err: error.message }, 'bullmq worker error'));
    workers.push(worker);
    queues.push(new Queue(kind, { connection: { url: options.redisUrl, maxRetriesPerRequest: 1 } }));
  }
  return { workers, queues };
}

export class EventWriter {
  constructor(private readonly repo: DomainEventSystemRepository) {}

  async jobFailed(job: OutboxJob, error: unknown): Promise<void> {
    await this.repo.appendForOrganization(
      job.organizationId,
      {
        type: 'worker.job_failed',
        aggregateType: job.kind,
        aggregateId: job.aggregateId,
        payload: {
          kind: job.kind,
          aggregateId: job.aggregateId,
          errorClass: error instanceof Error ? error.name : typeof error,
        },
      },
      ['notify'],
    );
  }
}
