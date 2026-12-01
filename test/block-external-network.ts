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
  // fetch follows redirects by itself, without coming back through this
  // wrapper. A redirect answered by the mock could therefore carry the
  // request, and with a 307 or 308 its body, to another server. Refuse
  // redirects altogether.
  return realFetch(input, { ...init, redirect: "error" });
}) as typeof fetch;

export {};
