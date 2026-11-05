import { createApp } from './app.js';
import { getConfig } from './config.js';

const app = await createApp();
const cfg = getConfig();
await app.listen(cfg.API_PORT, '0.0.0.0');
console.log(`PhoBo API lắng nghe http://localhost:${cfg.API_PORT}/api/v1`);
