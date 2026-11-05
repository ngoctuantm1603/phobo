import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  DomainEventSystemRepository,
  JobOutboxSystemRepository,
  MediaAssetSystemRepository,
  OrganizationRepository,
} from '@phobo/database';
import { systemContext } from '@phobo/shared';
import { createStorage } from '@phobo/storage';

const exec = promisify(execFile);
const storage = createStorage();
const mediaRepo = new MediaAssetSystemRepository(systemContext('media-process'));
const outboxRepo = new JobOutboxSystemRepository(systemContext('media-process-outbox'));

type Probe = {
  format?: { duration?: string; format_name?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    duration?: string;
  }>;
};

export async function processMediaBatch(limit = 20): Promise<number> {
  const jobs = await outboxRepo.claimBatch(limit);
  let finished = 0;
  for (const job of jobs) {
    if (job.kind !== 'media_process') {
      await outboxRepo.markFailed(job.id, 'OUTBOX-01 chưa có handler');
      continue;
    }
    try {
      const row = await mediaRepo.findById(job.aggregateId);
      if (!row || row.kind !== 'video' || row.status !== 'processing') {
        await outboxRepo.ack([job.id]);
        continue;
      }
      await processVideo(row);
      await outboxRepo.ack([job.id]);
      finished++;
    } catch (error) {
      await outboxRepo.markFailed(job.id, error instanceof Error ? error.message : String(error));
    }
  }
  return finished;
}

async function processVideo(row: Awaited<ReturnType<MediaAssetSystemRepository['findById']>>) {
  if (!row) return;
  const dir = await mkdtemp(join(tmpdir(), 'phobo-probe-'));
  const file = join(dir, 'video');
  try {
    await pipeline(await storage.streamGet(row.storageKey), createWriteStream(file, { flags: 'wx' }));
    let metadata: Probe;
    try {
      const { stdout } = await exec(
        process.env.FFPROBE_PATH?.trim() || 'ffprobe',
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
        { timeout: 60_000, maxBuffer: 1024 * 1024, windowsHide: true },
      );
      metadata = JSON.parse(stdout) as Probe;
    } catch (error) {
      if (isMissingExecutable(error)) {
        await mediaRepo.markReady(row.id, { probe: { format: 'video', note: 'ffprobe_missing' } });
        return;
      }
      throw error;
    }
    const video = metadata.streams?.find((stream) => stream.codec_type === 'video');
    if (!video) throw new Error('Không tìm thấy video stream');
    const seconds = Number(video.duration ?? metadata.format?.duration);
    await mediaRepo.markReady(row.id, {
      width: video.width ?? null,
      height: video.height ?? null,
      durationMs: Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null,
      probe: { format: metadata.format?.format_name ?? 'video', codec: video.codec_name ?? null },
    });
  } catch (error) {
    await mediaRepo.markInvalid(row.id, error instanceof Error ? error.message : String(error));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Cảnh báo dung lượng dưới 10%: event key theo ngày UTC cho từng organization. */
export async function checkMediaDisk(now = new Date()): Promise<void> {
  const path = process.env.MEDIA_PATH?.trim() || '/var/phobo/media';
  let stats: Awaited<ReturnType<typeof statfs>>;
  try {
    stats = await statfs(path);
  } catch {
    return;
  }
  const freePct = stats.blocks > 0 ? (Number(stats.bavail) / Number(stats.blocks)) * 100 : 0;
  if (freePct >= 10) return;
  const context = systemContext('media-disk-monitor');
  const organizations = await new OrganizationRepository(context).listActiveIds();
  const events = new DomainEventSystemRepository(context);
  const day = now.toISOString().slice(0, 10);
  for (const org of organizations) {
    await events.appendIdempotentForOrganization(
      org.id,
      {
        type: 'media.disk_low',
        aggregateType: 'media_disk',
        aggregateId: `disk-low:${day}`,
        payload: { freePct: Math.round(freePct * 100) / 100, checkedAt: now.toISOString() },
      },
      ['notify'],
    );
  }
}

function isMissingExecutable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
