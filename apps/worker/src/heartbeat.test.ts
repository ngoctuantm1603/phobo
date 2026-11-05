import { describe, expect, it } from 'vitest';
import { beat, HEARTBEAT_TTL_SEC, heartbeatKey } from './heartbeat.js';

describe('heartbeat', () => {
  it('ghi key có TTL và payload at/version', async () => {
    const calls: unknown[] = [];
    await beat({ set: async (...a) => void calls.push(a) }, 'w1', '0.0.1', new Date('2026-11-05T00:00:00Z'));
    expect(calls[0]).toEqual([
      heartbeatKey('w1'),
      '{"at":"2026-11-05T00:00:00.000Z","version":"0.0.1"}',
      'EX',
      HEARTBEAT_TTL_SEC,
    ]);
  });
});
