import { teardownDatabaseFixtures } from './fixtures/db.js';

export default async function globalTeardown() {
  await teardownDatabaseFixtures();
}
