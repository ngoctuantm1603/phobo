import { setupDatabaseFixtures } from './fixtures/db.js';

export default async function globalSetup() {
  await setupDatabaseFixtures();
}
