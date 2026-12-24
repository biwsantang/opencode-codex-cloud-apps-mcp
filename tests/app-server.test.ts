import assert from "node:assert/strict";
import { test } from "node:test";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppServer } from "../src/app-server.ts";

test("drops an in-flight result when the active workspace changes", async () => {
  const path = process.env.PATH ?? "";
  process.env.PATH = fileURLToPath(new URL("./fixtures", import.meta.url)) + delimiter + path;
  let checks = 0;
  const session = await openAppServer(
    {
      initial: { accessToken: "fixture-initial", chatgptAccountId: "fixture-workspace" },
      refresh: async () => ({
        accessToken: "fixture-renewed",
        chatgptAccountId: "fixture-workspace",
      }),
      assertCurrent: async () => {
        if (++checks === 4) throw new Error("Workspace changed after dispatch.");
      },
      invalidate() {},
    },
    new AbortController().signal,
  ).finally(() => {
    process.env.PATH = path;
  });
  try {
    const signal = new AbortController().signal;
    await assert.rejects(
      session.call("teams", "microsoft_sharepoint.get_profile", {}, signal),
      /Tool unavailable/,
    );
    await assert.rejects(
      session.call("sharepoint", "microsoft_teams.write_fixture", {}, signal),
      /Tool unavailable/,
    );
    await assert.rejects(
      session.call("teams", "microsoft_teams.get_profile", {}, signal),
      /Workspace changed after dispatch/,
    );
    assert.equal(checks, 4);
  } finally {
    await session.close();
  }
});
