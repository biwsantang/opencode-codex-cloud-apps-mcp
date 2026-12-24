import assert from "node:assert/strict";
import { test } from "node:test";
import { openOAuth } from "../src/auth.ts";

function fixture() {
  let id = "connection-one";
  let workspace = "workspace-a";
  let access = "fixture-old";
  let methodID = "chatgpt-browser";
  let reads = 0;
  type Adapter = Parameters<typeof openOAuth>[0];
  type Method = Extract<Awaited<ReturnType<Adapter["resolve"]>>, { type: "oauth" }>["methodID"];
  const connections: Adapter = {
    active: async () => ({ type: "credential", id, method: "oauth", label: "Fixture" }),
    resolve: async () => {
      reads++;
      return {
        type: "oauth",
        methodID: methodID as Method,
        access,
        refresh: "fixture-refresh",
        expires: 1,
        metadata: { accountID: workspace },
      };
    },
  };
  return {
    connections,
    reads: () => reads,
    rotate: () => {
      access = "fixture-new";
    },
    switchAccount: () => {
      id = "connection-two";
    },
    switchWorkspace: () => {
      workspace = "workspace-b";
    },
    useTokenSharing: () => {
      methodID = "chatgpt-token-sharing";
    },
  };
}

test("refresh coalesces concurrent requests and returns only a fresh token", async () => {
  const mock = fixture();
  const auth = await openOAuth(mock.connections);
  assert.equal(auth.initial.accessToken, "fixture-old");
  mock.rotate();
  const first = auth.refresh("workspace-a");
  const second = auth.refresh("workspace-a");
  assert.equal(first, second);
  assert.deepEqual(await first, { accessToken: "fixture-new", chatgptAccountId: "workspace-a" });
  assert.equal(mock.reads(), 2);
});

test("rejects unchanged refresh and permanently invalidates the old session", async () => {
  const mock = fixture();
  const auth = await openOAuth(mock.connections);
  await assert.rejects(auth.refresh("workspace-a"), /expired/);
  mock.rotate();
  await assert.rejects(auth.assertCurrent(), /expired/);
});

test("rejects an upstream refresh request for a different workspace", async () => {
  const mock = fixture();
  const auth = await openOAuth(mock.connections);
  mock.rotate();
  await assert.rejects(auth.refresh("workspace-b"), /changed/);
});

test("invalidates sessions on account and workspace changes", async () => {
  for (const switchIdentity of ["switchAccount", "switchWorkspace"] as const) {
    const mock = fixture();
    const auth = await openOAuth(mock.connections);
    mock[switchIdentity]();
    await assert.rejects(auth.assertCurrent(), /changed/);
  }
});

test("rejects token-sharing credentials", async () => {
  const mock = fixture();
  mock.useTokenSharing();
  await assert.rejects(openOAuth(mock.connections), /Codex browser/);
});
