// Preloaded (via `node --require`) into every CLI process the tests start.
// Only requests to the test's own mock API may leave the process, so a test
// can never reach the real Boum API, whatever the config under test says.
// The blocked URL is part of the error, which lets tests assert where the CLI
// would have sent a request.
const allowedOrigin = process.env.BOUM_TEST_ALLOWED_ORIGIN ?? "";
const realFetch = globalThis.fetch;

globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (allowedOrigin.length === 0 || !url.startsWith(`${allowedOrigin}/`)) {
    throw new Error(`test guard: blocked request to ${url}`);
  }
  return realFetch(input, init);
}) as typeof fetch;

export {};
