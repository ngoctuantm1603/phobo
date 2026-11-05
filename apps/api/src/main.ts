import { createApp } from './app.js';
import { getConfig } from './config.js';

const app = await createApp();
const cfg = getConfig();
await app.listen(cfg.API_PORT, '0.0.0.0');
app.getHttpAdapter().getInstance().log.info({ port: cfg.API_PORT }, 'PhoBo API listening');
