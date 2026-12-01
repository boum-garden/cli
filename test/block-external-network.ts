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
  // request, and with a 307 or 308 its body, to another server. So a request
  // is never allowed to follow one. "manual" follows nothing and hands the
  // 3xx answer to the caller, which is what the CLI asks for; anything else
  // becomes an error.
  return realFetch(input, { ...init, redirect: init?.redirect === "manual" ? "manual" : "error" });
}) as typeof fetch;

export {};
