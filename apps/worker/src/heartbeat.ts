// Heartbeat ghi Redis key TTL; api/admin đọc để phát worker.heartbeat_missed (ARCHITECTURE-v0.2 §2).
export const HEARTBEAT_KEY_PREFIX = 'phobo:worker:heartbeat:';
export const HEARTBEAT_TTL_SEC = 60;
export const HEARTBEAT_INTERVAL_MS = 15_000;

export interface HeartbeatStore {
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>;
}

export function heartbeatKey(workerId: string): string {
  return `${HEARTBEAT_KEY_PREFIX}${workerId}`;
}

export async function beat(
  store: HeartbeatStore,
  workerId: string,
  version: string,
  now = new Date(),
): Promise<void> {
  await store.set(
    heartbeatKey(workerId),
    JSON.stringify({ at: now.toISOString(), version }),
    'EX',
    HEARTBEAT_TTL_SEC,
  );
}
