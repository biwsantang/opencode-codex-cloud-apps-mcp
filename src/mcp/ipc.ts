import { createServer, request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { openAppServer } from "../app-server.ts";

const requestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("list"), connector: z.string().min(1) }),
  z.object({
    operation: z.literal("call"),
    connector: z.string().min(1),
    name: z.string().min(1),
    args: z.record(z.string(), z.unknown()),
  }),
]);
type Session = Awaited<ReturnType<typeof openAppServer>>;

async function jsonBody(stream: AsyncIterable<Buffer>, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error("Local MCP message exceeded its size limit.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function openSocket(session: Session, lifetime: AbortSignal) {
  // macOS caps Unix socket paths at 103 bytes.
  const base = Buffer.byteLength(tmpdir()) < 72 ? tmpdir() : "/tmp";
  const directory = await mkdtemp(join(base, "ocm-"));
  const path = join(directory, "mcp.sock");
  const server = createServer(
    { requestTimeout: 15_000, headersTimeout: 10_000 },
    async (req, res) => {
      const disconnected = new AbortController();
      res.on("close", () => disconnected.abort());
      const signal = AbortSignal.any([lifetime, disconnected.signal, AbortSignal.timeout(65_000)]);
      try {
        if (req.method !== "POST" || req.url !== "/") {
          res.writeHead(404).end();
          return;
        }
        const input = requestSchema.parse(await jsonBody(req, 256 * 1024));
        await session.assertCurrent();
        const connector = session.connectors.get(input.connector);
        if (!connector) throw new Error("Unknown Codex connector.");
        const result =
          input.operation === "list"
            ? [...connector.tools.values()].map((tool) => tool.definition)
            : await session.call(input.connector, input.name, input.args, signal);
        res.end(JSON.stringify({ result }));
      } catch (error) {
        if (!res.destroyed) {
          const message =
            error instanceof Error && !(error instanceof z.ZodError)
              ? error.message
              : "Invalid local MCP request.";
          res.end(JSON.stringify({ error: message }));
        }
      }
    },
  );
  function close() {
    server.closeAllConnections();
    return new Promise<void>((resolve) => {
      server.close(() => {
        void rm(directory, { recursive: true, force: true }).then(
          () => resolve(),
          () => resolve(),
        );
      });
    });
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await close();
    throw error;
  }
  return { path, close };
}

export async function rpc(path: string, input: z.infer<typeof requestSchema>, signal: AbortSignal) {
  const payload = JSON.stringify(input);
  return new Promise<unknown>((resolve, reject) => {
    const req = request(
      {
        socketPath: path,
        path: "/",
        method: "POST",
        signal,
        headers: {
          "Content-Length": Buffer.byteLength(payload),
          "Content-Type": "application/json",
        },
      },
      (response) => {
        void jsonBody(response, 16 * 1024 * 1024)
          .then((value) => {
            const data = z
              .object({ result: z.unknown().optional(), error: z.string().optional() })
              .parse(value);
            if (data.error) reject(new Error(data.error));
            else resolve(data.result);
          })
          .catch(reject);
      },
    );
    req.on("error", () =>
      reject(new Error("OpenCode cloud connector is unavailable; reload OpenCode.")),
    );
    req.end(payload);
  });
}
