import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { openOAuth } from "./auth.ts";
import { reconnect } from "./auth.ts";
import { appsSchema, readCatalog } from "./mcp/catalog.ts";

const cloud = "codex_apps";
const maxFrame = 16 * 1024 * 1024;
type OAuth = Awaited<ReturnType<typeof openOAuth>>;

const envelope = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
const pageSchema = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      tools: z.record(z.string(), z.unknown()).optional(),
      toolsError: z.unknown().optional(),
    }),
  ),
  nextCursor: z.string().nullish(),
});

export async function openAppServer(oauth: OAuth, lifetime: AbortSignal) {
  const home = await mkdtemp(join(tmpdir(), "opencode-cloud-app-"));
  const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      CODEX_HOME: home,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let nextId = 0;
  let closed = false;
  let refreshFailed = false;
  let closing: Promise<void> | undefined;
  const pending = new Map<number, (error?: Error, value?: unknown) => void>();
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  function invalidate() {
    closed = true;
    for (const finish of pending.values()) finish(new Error("Codex App Server disconnected."));
  }
  child.on("error", invalidate);
  child.stdin.on("error", invalidate);
  child.once("close", invalidate);

  function send(value: object) {
    if (!closed) child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  async function handle(line: string) {
    let message;
    try {
      message = envelope.parse(JSON.parse(line));
    } catch {
      invalidate();
      return;
    }
    const { id, method, params, result, error } = message;
    if (id === undefined) return;
    if (!method) {
      if (typeof id === "number")
        pending.get(id)?.(error ? new Error("Request rejected by Codex.") : undefined, result);
      return;
    }
    if (method === "account/chatgptAuthTokens/refresh") {
      try {
        send({ id, result: await oauth.refresh(params?.previousAccountId) });
      } catch {
        refreshFailed = true;
        send({ id, error: { code: -32000, message: reconnect } });
      }
    } else if (method === "mcpServer/elicitation/request") {
      send({ id, result: { action: "decline", content: null, _meta: null } });
    } else {
      send({ id, error: { code: -32601, message: "Server request not supported." } });
    }
  }

  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    let end = buffer.indexOf("\n");
    while (end >= 0 && end <= maxFrame) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line) void handle(line).catch(invalidate);
      end = buffer.indexOf("\n");
    }
    if (buffer.length > maxFrame) {
      buffer = "";
      invalidate();
      child.kill();
    }
  });

  function request(method: string, params: object = {}, signal = lifetime, timeout = 25_000) {
    if (closed || signal.aborted)
      return Promise.reject(new Error("Codex request is unavailable; reconnect."));
    if (refreshFailed) return Promise.reject(new Error(reconnect));
    const id = ++nextId;
    return new Promise<unknown>((resolve, reject) => {
      const abort = () => finish(new Error("Codex request cancelled."));
      const timer = setTimeout(() => finish(new Error("Codex request timed out.")), timeout);
      function finish(error?: Error, result?: unknown) {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        pending.delete(id);
        if (refreshFailed) reject(new Error(reconnect));
        else if (error) reject(new Error(`${method}: ${error.message}`));
        else resolve(result);
      }
      pending.set(id, finish);
      signal.addEventListener("abort", abort, { once: true });
      send({ id, method, params });
    });
  }

  function close() {
    closing ??= (async () => {
      invalidate();
      child.stdin.end();
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 1500);
        try {
          await exited;
        } finally {
          clearTimeout(force);
        }
      }
      // This directory was created exclusively for this App Server.
      await rm(home, { recursive: true, force: true });
    })();
    return closing;
  }
  const abort = () => {
    void close().catch(() => {});
  };
  lifetime.addEventListener("abort", abort, { once: true });
  void exited.then(() => close()).catch(() => {});

  try {
    const startup = AbortSignal.any([lifetime, AbortSignal.timeout(40_000)]);
    await request(
      "initialize",
      {
        clientInfo: { name: "opencode_codex_cloud_apps_mcp", version: "0.4.0" },
        capabilities: { experimentalApi: true },
      },
      startup,
    );
    send({ method: "initialized" });
    z.object({ type: z.literal("chatgptAuthTokens") }).parse(
      await request(
        "account/login/start",
        { type: "chatgptAuthTokens", ...oauth.initial },
        startup,
      ),
    );
    const { thread } = z.object({ thread: z.object({ id: z.string().min(1) }) }).parse(
      await request(
        "thread/start",
        {
          cwd: home,
          ephemeral: true,
          approvalPolicy: "never",
          sandbox: "read-only",
          config: {
            "features.hooks": false,
            "features.memories": false,
            "features.multi_agent": false,
            web_search: "disabled",
          },
        },
        startup,
      ),
    );
    const threadId = thread.id;
    const { apps } = appsSchema.parse(
      await request("app/installed", { threadId, forceRefresh: true }, startup),
    );
    const tools: unknown[] = [];
    let cursor: string | null | undefined;
    for (let i = 0; i < 20; i++) {
      const page = pageSchema.parse(
        await request(
          "mcpServerStatus/list",
          {
            threadId,
            serverName: cloud,
            detail: "toolsAndAuthOnly",
            limit: 100,
            cursor,
          },
          startup,
        ),
      );
      for (const server of page.data) {
        if (server.name !== cloud) continue;
        if (server.toolsError) throw new Error("Codex could not load cloud app tools.");
        tools.push(...Object.values(server.tools ?? {}));
      }
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    if (cursor) throw new Error("Codex cloud app catalog exceeded its page limit.");
    const connectors = readCatalog(apps, tools);
    await oauth.assertCurrent();
    return {
      connectors,
      close,
      assertCurrent: oauth.assertCurrent,
      async call(
        connector: string,
        name: string,
        args: Record<string, unknown>,
        signal: AbortSignal,
      ) {
        const tool = connectors.get(connector)?.tools.get(name);
        if (!tool?.validate(args))
          throw new Error("Tool unavailable for this connector or arguments invalid.");
        await oauth.assertCurrent();
        const { apps } = appsSchema.parse(await request("app/installed", { threadId }, signal));
        if (!apps.some((app) => app.id === connector && app.enabled && app.callable)) {
          throw new Error("The Codex app is no longer callable; reload OpenCode.");
        }
        await oauth.assertCurrent();
        const result = await request(
          "mcpServer/tool/call",
          {
            threadId,
            server: cloud,
            tool: name,
            arguments: args,
          },
          signal,
          60_000,
        );
        await oauth.assertCurrent();
        return result;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
