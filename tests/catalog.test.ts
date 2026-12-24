import assert from "node:assert/strict";
import { test } from "node:test";
import { readCatalog } from "../src/mcp/catalog.ts";

test("catalog offers valid, unique tools from callable cloud apps regardless of read-only hints", () => {
  const apps = [
    { id: "teams", enabled: true, callable: true },
    { id: "sharepoint", enabled: true, callable: true },
    { id: "other", enabled: false, callable: false },
  ];
  function tool(
    name: string,
    connector_id?: string,
    annotations = { readOnlyHint: true, destructiveHint: false },
  ) {
    return {
      name,
      _meta: { connector_id },
      annotations,
      inputSchema: { type: "object", additionalProperties: false },
    };
  }
  const catalog = readCatalog(apps, [
    tool("teams.read", "teams"),
    tool("sharepoint.read", "sharepoint"),
    tool("duplicate", "teams"),
    tool("duplicate", "sharepoint"),
    tool("teams.write", "teams", { readOnlyHint: false, destructiveHint: true }),
    { ...tool("teams.unannotated", "teams"), annotations: undefined },
    tool("other.read", "other"),
    tool("missing"),
    null,
  ]);
  assert.deepEqual(
    [...catalog.get("teams")!.tools.keys()],
    ["teams.read", "teams.write", "teams.unannotated"],
  );
  assert.deepEqual(catalog.get("teams")!.tools.get("teams.write")!.definition.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
  });
  assert.deepEqual([...catalog.get("sharepoint")!.tools.keys()], ["sharepoint.read"]);
  assert.equal(catalog.get("teams")!.tools.get("teams.read")!.validate({ arbitrary: true }), false);
});
