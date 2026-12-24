import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const host = JSON.parse(readFileSync(require.resolve("@opencode/cli/package.json"), "utf8"));
const nativePackage = `@opencode/cli-${process.platform}-${process.arch}`;
const nativeManifest = require.resolve(`${nativePackage}/package.json`);
assert.equal(
  JSON.parse(readFileSync(nativeManifest, "utf8")).version,
  host.optionalDependencies[nativePackage],
);
const binary = join(dirname(nativeManifest), "bin/opencode");
const stage = mkdtempSync(join(tmpdir(), "codex-cloud-package-"));
try {
  const manifest = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" }),
  )[0];
  const names = manifest.files.map(({ path }) => path).sort();
  assert.deepEqual(names, [
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "SECURITY.md",
    "dist/app-server.js",
    "dist/auth.js",
    "dist/index.js",
    "dist/mcp/catalog.js",
    "dist/mcp/ipc.js",
    "dist/mcp/worker.js",
    "package.json",
  ]);
  const tarball = process.argv[2] ? resolve(process.argv[2]) : join(stage, manifest.filename);
  if (!process.argv[2]) {
    execFileSync("npm", ["pack", "--pack-destination", stage], { cwd: root, stdio: "inherit" });
  }
  const pilot = join(stage, "pilot");
  const wrapper = join(pilot, "wrapper");
  mkdirSync(wrapper, { recursive: true });
  execFileSync("npm", ["install", "--prefix", pilot, "--ignore-scripts", tarball], {
    stdio: "inherit",
  });
  const plugin = pathToFileURL(join(pilot, "node_modules/opencode-codex-cloud-mcp/dist/index.js"));
  writeFileSync(
    join(wrapper, "package.json"),
    JSON.stringify({ name: "test-wrapper", type: "module", exports: "./index.mjs" }),
  );
  writeFileSync(
    join(wrapper, "index.mjs"),
    `
    import plugin from ${JSON.stringify(plugin.href)};
    export default {
      ...plugin,
      setup(ctx) {
        let reads = 0;
        return plugin.setup({
          ...ctx,
          integration: { connection: {
            active: async () => ({ type: "credential", id: "fixture-credential", label: "Fixture", method: "oauth" }),
            resolve: async () => {
              const access = reads++ ? "fixture-renewed" : "fixture-initial";
              await new Promise((resolve) => setTimeout(resolve, 25));
              return { type: "oauth", methodID: "chatgpt-browser", access, metadata: { accountID: "fixture-workspace" } };
            },
          } },
        });
      },
    };
  `,
  );
  writeFileSync(
    join(pilot, "opencode.json"),
    JSON.stringify({
      plugins: ["./wrapper"],
      mcp: {
        servers: {
          "local-fixture": {
            type: "local",
            command: ["python3", join(root, "tests/fixtures/fixture.py")],
            protocol: "legacy",
          },
        },
      },
    }),
  );
  execFileSync("python3", [join(root, "scripts/check-opencode.py"), pilot, binary], {
    stdio: "inherit",
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
