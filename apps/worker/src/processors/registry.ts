import { Queue, Worker, type Job } from 'bullmq';
import {
  AuditLogSystemRepository,
  DomainEventSystemRepository,
  FacebookPageRepository,
  JobOutboxSystemRepository,
  MediaAssetRepository,
  MediaAssetSystemRepository,
  MetaConnectionRepository,
  OrganizationRepository,
  type OutboxKind,
} from '@phobo/database';
import type { MetaAdapter } from '@phobo/meta-adapter';
import { systemContext, tenantContext } from '@phobo/shared';
import type { StorageAdapter } from '@phobo/storage';
import type { Logger } from 'pino';
import type { WorkerSecrets } from '../secrets.js';
import type { OutboxJob } from '../dispatcher/dispatcher.js';

export interface ProcessorContext {
  systemDb: ProcessorSystemRepositories;
  tenant(organizationId: string): ProcessorTenantRepositories;
  secrets: WorkerSecrets;
  adapter: MetaAdapter | null;
  storage: StorageAdapter;
  logger: Logger;
  events: EventWriter;
}

export interface ProcessorSystemRepositories {
  outbox: JobOutboxSystemRepository;
  events: DomainEventSystemRepository;
  media: MediaAssetSystemRepository;
  organizations: OrganizationRepository;
  audit: AuditLogSystemRepository;
}

export interface ProcessorTenantRepositories {
  pages: FacebookPageRepository;
  media: MediaAssetRepository;
  metaConnections: MetaConnectionRepository;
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

function makeSystemRepositories(ctx: ReturnType<typeof systemContext>): ProcessorSystemRepositories {
  return {
    outbox: new JobOutboxSystemRepository(ctx),
    events: new DomainEventSystemRepository(ctx),
    media: new MediaAssetSystemRepository(ctx),
    organizations: new OrganizationRepository(ctx),
    audit: new AuditLogSystemRepository(ctx),
  };
}

function makeTenantRepositories(organizationId: string): ProcessorTenantRepositories {
  const ctx = tenantContext(organizationId, null);
  return {
    pages: new FacebookPageRepository(ctx),
    media: new MediaAssetRepository(ctx),
    metaConnections: new MetaConnectionRepository(ctx),
  };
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
        const events = new EventWriter(new DomainEventSystemRepository(sysCtx), jobLogger);
        const ctx: ProcessorContext = {
          systemDb: makeSystemRepositories(sysCtx),
          tenant: makeTenantRepositories,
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

export async function scheduleMaintenance(queue: Queue, now = new Date()): Promise<void> {
  const hour = now.toISOString().slice(0, 13);
  const jobKey = 'maintenance:' + hour;
  await queue.upsertJobScheduler(
    'maintenance-hourly',
    { pattern: '0 * * * *' },
    {
      name: 'maintenance',
      data: {
        outboxId: jobKey,
        organizationId: '00000000-0000-0000-0000-000000000000',
        kind: 'maintenance',
        aggregateId: jobKey,
        generation: 1,
        payload: {},
      } satisfies OutboxJob,
      opts: {
        removeOnComplete: { age: 24 * 60 * 60 },
        removeOnFail: { age: 7 * 24 * 60 * 60 },
        attempts: 1,
      },
    },
  );
}

export class EventWriter {
  constructor(
    private readonly repo: DomainEventSystemRepository,
    private readonly logger?: Logger,
  ) {}

  async jobFailed(job: OutboxJob, error: unknown): Promise<void> {
    if (job.organizationId === '00000000-0000-0000-0000-000000000000') {
      this.logger?.warn(
        { kind: job.kind, aggregateId: job.aggregateId },
        'worker job failed for non-tenant job; domain event skipped',
      );
      return;
    }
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
