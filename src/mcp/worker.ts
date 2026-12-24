import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ListToolsRequestSchema,
  ToolSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { rpc } from "./ipc.ts";

const [, , path, connector] = process.argv;
if (!path || !connector) throw new Error("Open the connector from OpenCode /mcps.");
const server = new Server(
  { name: "opencode-codex-cloud-apps-mcp", version: "0.3.0" },
  { capabilities: { tools: {} } },
);
const lifetime = new AbortController();
server.setRequestHandler(ListToolsRequestSchema, async (_, { signal }) => ({
  tools: z
    .array(ToolSchema)
    .parse(
      await rpc(
        path,
        { operation: "list", connector },
        AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(20_000)]),
      ),
    ),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  try {
    return CallToolResultSchema.parse(
      await rpc(
        path,
        {
          operation: "call",
          connector,
          name: params.name,
          args: params.arguments ?? {},
        },
        AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(65_000)]),
      ),
    );
  } catch (error) {
    const text =
      error instanceof Error && !(error instanceof z.ZodError)
        ? error.message
        : "Invalid Codex tool response.";
    return { isError: true, content: [{ type: "text", text }] };
  }
});
function stop() {
  lifetime.abort();
  void server.close().catch(() => {
    process.exitCode = 1;
  });
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.stdin.once("end", stop);
await server.connect(new StdioServerTransport());
