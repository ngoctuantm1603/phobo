import { GrokAiAdapter } from '../dist/index.js';
if (!process.env.XAI_API_KEY) {
  console.error('Missing XAI_API_KEY');
  process.exit(1);
}
try {
  const adapter = new GrokAiAdapter({
    apiKey: process.env.XAI_API_KEY,
    model: process.env.XAI_MODEL,
    baseUrl: process.env.XAI_BASE_URL,
  });
  const result = await adapter.generateCaptions({
    brandName: 'PhoBo demo',
    examples: [],
    brief: 'Giới thiệu công cụ quản lý nội dung Facebook, mời tìm hiểu.',
    tone: 'than_thien',
    length: 'vua',
    count: 3,
  });
  console.log(JSON.stringify({ model: result.model, lengths: result.drafts.map((x) => x.length) }));
} catch (error) {
  console.error(error.code ?? 'AI_PROVIDER_ERROR');
  process.exitCode = 1;
}
