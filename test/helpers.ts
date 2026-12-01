import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach } from "node:test";

/** One request the mock API received. */
export interface ApiRequest {
  method: string;
  /** Path below the `/v1` base, still percent-encoded, e.g. `/devices/abc/log`. */
  path: string;
  query: Record<string, string>;
  /** The raw `Authorization` header, if one was sent. */
  auth: string | undefined;
  /** The parsed JSON body, or undefined when the request had none. */
  body: unknown;
}

export interface ApiReply {
  status?: number;
  body?: unknown;
  /** Extra response headers, e.g. `Location`. */
  headers?: Record<string, string>;
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Text piped to the CLI's stdin (answers to prompts). Stdin is closed afterwards unless `keepStdinOpen` is set. */
  stdin?: string;
  /** Leave stdin open after writing `stdin`, like a parent process that never closes its pipe. */
  keepStdinOpen?: boolean;
  /** Extra environment variables, e.g. `TZ`. */
  env?: Record<string, string>;
}

// Compiled layout: .test-build/test/<this file> next to .test-build/src/.
const CLI = path.join(__dirname, "..", "src", "index.js");
export const NETWORK_GUARD = path.join(__dirname, "block-external-network.js");

export const TOKEN = "test-access-token-0123456789";
export const REFRESH_TOKEN = "test-refresh-token-0123456789";
export const DEVICE = "11111111-2222-4333-8444-555555555555";
export const OTHER_DEVICE = "99999999-8888-4777-8666-555555555555";

/**
 * The CLI under test, wired to a mock API on localhost and to a throwaway
 * home directory. Nothing here reads or writes the real `~/.config/boum`, and
 * the network guard stops any request that is not addressed to the mock.
 *
 * The stored config starts signed in, pointing at the mock, with `DEVICE` as
 * the default device.
 */
export class TestCli {
  /** Every request the mock API has received, in order. */
  readonly requests: ApiRequest[] = [];

  /** Decides the mock API's answer. Defaults to `200 { data: {} }`. */
  reply: (req: ApiRequest) => ApiReply = () => ({ body: { data: {} } });

  private constructor(
    private readonly server: http.Server,
    /** Used as both `HOME` and `XDG_CONFIG_HOME` for the CLI. */
    readonly home: string,
    readonly origin: string,
  ) {}

  static async start(): Promise<TestCli> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "boum-test-"));
    let cli!: TestCli;
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://mock");
        const text = Buffer.concat(chunks).toString("utf8");
        const seen: ApiRequest = {
          method: req.method ?? "",
          path: url.pathname.replace(/^\/v1/, ""),
          query: Object.fromEntries(url.searchParams),
          auth: req.headers.authorization,
          body: text.length > 0 ? JSON.parse(text) : undefined,
        };
        cli.requests.push(seen);
        const { status = 200, body, headers } = cli.reply(seen);
        res.writeHead(status, { "Content-Type": "application/json", ...headers });
        res.end(body === undefined ? "" : JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    cli = new TestCli(server, home, `http://127.0.0.1:${port}`);
    cli.writeConfig({
      env: "prod",
      baseUrlOverride: cli.baseUrl,
      accessToken: TOKEN,
      refreshToken: REFRESH_TOKEN,
      defaultDeviceId: DEVICE,
    });
    return cli;
  }

  get baseUrl(): string {
    return `${this.origin}/v1`;
  }

  get configPath(): string {
    return path.join(this.home, "boum", "config.json");
  }

  readConfig(): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(this.configPath, "utf8")) as Record<string, unknown>;
  }

  /** Replace the stored config. */
  writeConfig(config: Record<string, unknown>): void {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2));
  }

  /** Change some keys of the stored config; a value of `undefined` removes the key. */
  patchConfig(patch: Record<string, unknown>): void {
    const next = { ...this.readConfig(), ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    this.writeConfig(next);
  }

  /** The single request the API received; fails if there were none or several. */
  get only(): ApiRequest {
    if (this.requests.length !== 1) {
      throw new Error(`expected exactly one API request, got ${this.requests.length}`);
    }
    return this.requests[0]!;
  }

  /** Run `boum <args>` and wait for it to exit. */
  run(args: string[], opts: RunOptions = {}): Promise<CliResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--require", NETWORK_GUARD, CLI, ...args], {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: this.home,
          XDG_CONFIG_HOME: this.home,
          NO_COLOR: "1",
          BOUM_TEST_ALLOWED_ORIGIN: this.origin,
          ...opts.env,
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`boum ${args.join(" ")} did not exit within 15s`));
      }, 15_000);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      // The CLI may exit before reading stdin; that is not a test failure.
      child.stdin.on("error", () => undefined);
      if (opts.keepStdinOpen) child.stdin.write(opts.stdin ?? "");
      else child.stdin.end(opts.stdin ?? "");
    });
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    fs.rmSync(this.home, { recursive: true, force: true });
  }
}

/**
 * Give every test in the surrounding `describe` its own CLI, mock API and
 * config: `const t = useCli();` then `t.cli` inside each test.
 */
export function useCli(): { readonly cli: TestCli } {
  const context = {} as { cli: TestCli };
  beforeEach(async () => {
    context.cli = await TestCli.start();
  });
  afterEach(async () => {
    await context.cli.stop();
  });
  return context;
}

/** The body the CLI sends for every device change: `{ state: { desired } }`. */
export function desired(fields: Record<string, unknown>): unknown {
  return { state: { desired: fields } };
}
