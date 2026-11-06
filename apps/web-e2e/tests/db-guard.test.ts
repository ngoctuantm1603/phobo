import { describe, expect, it } from 'vitest';
import { assertSafeE2eDatabaseEnvironment } from '../fixtures/db.js';

const local = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://phobo:phobo@localhost:5432/phobo',
} satisfies NodeJS.ProcessEnv;

describe('QA-01 database environment guard', () => {
  it.each([
    'postgresql://phobo:phobo@localhost:5432/phobo',
    'postgresql://phobo:phobo@127.0.0.1:5432/phobo',
    'postgresql://phobo:phobo@[::1]:5432/phobo',
    'postgresql://phobo:phobo@postgres:5432/phobo',
  ])('cho phép DB test an toàn: %s', (DATABASE_URL) => {
    expect(() => assertSafeE2eDatabaseEnvironment({ ...local, DATABASE_URL })).not.toThrow();
  });

  it('chặn production và DB remote', () => {
    expect(() => assertSafeE2eDatabaseEnvironment({ ...local, NODE_ENV: 'production' })).toThrow(
      /NODE_ENV=production/u,
    );
    expect(() =>
      assertSafeE2eDatabaseEnvironment({
        ...local,
        DATABASE_URL: 'postgresql://phobo:phobo@db.example.com:5432/phobo',
      }),
    ).toThrow(/db\.example\.com/u);
  });

  it('chỉ bypass khi E2E_ALLOW_REMOTE_DB=1', () => {
    expect(() =>
      assertSafeE2eDatabaseEnvironment({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://phobo:phobo@db.example.com:5432/phobo',
        E2E_ALLOW_REMOTE_DB: '1',
      }),
    ).not.toThrow();
  });
});
