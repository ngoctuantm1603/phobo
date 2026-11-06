// Loaded only into the Playwright API process. A fake bot must never contact Telegram.
const fetchImpl = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (/^https:\/\/api\.telegram\.org\/bot[^/]+\/sendMessage$/u.test(url)) {
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }
  return fetchImpl(input, init);
};
