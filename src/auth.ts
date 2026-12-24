import type { Context } from "@opencode/plugin/promise/plugin";

type Connections = Context["integration"]["connection"];

type Tokens = {
  accessToken: string;
  chatgptAccountId: string;
};

type Identity = {
  connection: string;
  workspace: string;
};

export const reconnect =
  "OpenCode OAuth changed or expired. Reconnect OpenAI in /connect, then reload OpenCode.";

export async function openOAuth(connections: Pick<Connections, "active" | "resolve">) {
  async function read() {
    const connection = await connections.active("openai");
    const credential = connection && (await connections.resolve(connection));
    if (
      connection?.type !== "credential" ||
      credential?.type !== "oauth" ||
      credential.methodID !== "chatgpt-browser"
    ) {
      throw new Error("Connect OpenAI with Codex browser (legacy) in OpenCode, then reload.");
    }
    const workspace = credential.metadata?.accountID;
    if (typeof workspace !== "string" || !workspace || !credential.access)
      throw new Error(reconnect);
    const latest = await connections.active("openai");
    if (latest?.type !== "credential" || latest.id !== connection.id) throw new Error(reconnect);
    return {
      identity: { connection: connection.id, workspace },
      tokens: { accessToken: credential.access, chatgptAccountId: workspace },
    };
  }

  const initial = await read();
  const identity: Identity = initial.identity;
  let current = initial.tokens;
  let failed = false;
  let refreshing: Promise<Tokens> | undefined;

  async function sameIdentity() {
    if (failed) throw new Error(reconnect);
    try {
      const active = await read();
      if (
        active.identity.connection !== identity.connection ||
        active.identity.workspace !== identity.workspace
      ) {
        throw new Error(reconnect);
      }
      return active.tokens;
    } catch {
      failed = true;
      throw new Error(reconnect);
    }
  }

  return {
    initial: initial.tokens,
    invalidate() {
      failed = true;
    },
    async assertCurrent() {
      await sameIdentity();
    },
    refresh(previousAccountId: unknown): Promise<Tokens> {
      if (failed || (previousAccountId != null && previousAccountId !== identity.workspace)) {
        failed = true;
        return Promise.reject(new Error(reconnect));
      }
      refreshing ??= (async () => {
        const fresh = await sameIdentity();
        if (failed || fresh.accessToken === current.accessToken) {
          failed = true;
          throw new Error(reconnect);
        }
        current = fresh;
        return fresh;
      })().finally(() => {
        refreshing = undefined;
      });
      return refreshing;
    },
  };
}
