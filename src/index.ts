import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { openAppServer } from "./app-server.ts";
import { openOAuth } from "./auth.ts";
import { openSocket } from "./mcp/ipc.ts";

const worker = fileURLToPath(new URL("./mcp/worker.js", import.meta.url));

export default Plugin.define({
  id: "opencode-codex-cloud-apps-mcp",
  async setup(ctx) {
    const { connectOnStartup } = ctx.options;
    const startupApps = Array.isArray(connectOnStartup) ? connectOnStartup : [];
    const lifetime = new AbortController();
    let session: Awaited<ReturnType<typeof openAppServer>> | undefined;
    let socket: Awaited<ReturnType<typeof openSocket>> | undefined;
    async function cleanup() {
      lifetime.abort();
      await Promise.all([socket?.close(), session?.close()]);
    }
    try {
      const oauth = await openOAuth(ctx.integration.connection);
      void (async () => {
        for await (const event of ctx.event.subscribe({
          types: ["credential.updated"],
          signal: lifetime.signal,
        })) {
          if (event.data.integrationID !== "openai") continue;
          await oauth.assertCurrent().catch(() => oauth.invalidate());
        }
      })().catch(() => {});
      session = await openAppServer(oauth, lifetime.signal);
      if (!session.connectors.size) {
        await cleanup();
        return;
      }
      socket = await openSocket(session, lifetime.signal);
      const path = socket.path;
      const apps = [...session.connectors].map(([id, app]) => ({
        id,
        slug:
          app.name
            ?.toLowerCase()
            .replace(/^microsoft\s+/, "")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")
            .slice(0, 40) || "app",
      }));
      await ctx.mcp.transform((editor) => {
        for (const { id, slug } of apps) {
          const collision = apps.some((other) => other.id !== id && other.slug === slug);
          const suffix = collision
            ? `-${createHash("sha256").update(id).digest("hex").slice(0, 12)}`
            : "";
          const name = `codex-${slug}${suffix}`;
          if (editor.get(name)) continue;
          editor.set(name, {
            type: "local",
            command: ["node", worker, path, id],
            protocol: "legacy",
            disabled: !startupApps.includes(name),
            timeout: { startup: 25_000, catalog: 25_000, execution: 70_000 },
          });
        }
      });
      return cleanup;
    } catch (error) {
      await cleanup();
      const hint =
        error instanceof Error && error.message.startsWith("Connect OpenAI with")
          ? error.message
          : "Could not start Codex Cloud Apps MCP. Check Codex CLI and the OpenCode OpenAI connection, then reload.";
      console.warn(`Codex Cloud Apps MCP: ${hint}`);
    }
  },
});
