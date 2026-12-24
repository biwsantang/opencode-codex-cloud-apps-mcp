# OpenCode Codex Cloud MCP

Use connected Codex cloud apps as separate read-only MCP servers in OpenCode. The plugin discovers cloud apps automatically and lists them in `/mcps`; you do not have to configure an MCP server for each app.

## Requirements

- OpenCode **2.6.7**, Codex CLI **0.179.0**, and Node.js **24 or 26**. These are the initial target versions. See the CI matrix for fixture coverage.
- A connected OpenAI account in OpenCode using **Codex browser (legacy)**, with the desired cloud apps already connected to that account and workspace. The plugin uses the OpenCode sign-in. A separate `codex login` is not required; the Codex binary still needs to be on the OpenCode host's `PATH`.
- macOS or Linux. The plugin uses a private Unix socket; Windows is not supported.

## Try a private build

Build from the repository using `npm ci`, then `npm run build`. In a test workspace, add the package directory to `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-codex-cloud-mcp"]
}
```

Open `/mcps` and connect the app you want, for example `codex-teams` or `codex-sharepoint`. App entries start disabled. After a full reload, reconnect the apps you want. Ask the agent to use an enabled connector directly; standard MCP discovery supplies the tool schemas. Existing locally configured MCP servers keep their own settings.

When an npm version is released, it can be loaded with `opencode plugin add opencode-codex-cloud-mcp@<version>` or by adding that versioned package to the workspace's `plugins` list. The CLI form adds it to global configuration.

## OAuth and data flow

OpenCode owns the stored credential and refreshes it through its integration API. The plugin passes only the access token and account/workspace identifier to an isolated Codex App Server over stdio using the documented experimental external-token login. Codex runs an ephemeral connector thread, without a model turn. The local worker receives tool schemas and results, never OAuth tokens. In a normal session, the connector output can enter OpenCode history and go to the model provider selected for that session.

Tools must be marked read-only and not marked destructive to be exposed. The plugin checks connector ownership and input schema again at invocation. Read-only annotations are provided upstream; they do not independently establish that a tool is safe or that its result is public.

If nothing appears, check that `node` and `codex` are on the OpenCode host's `PATH`, that the correct legacy OAuth method is active, and that the app is callable in Codex. Sign in with ChatGPT token sharing and legacy device-code auth are not supported by this release. If authentication was rejected or the OpenCode account changed, reconnect OpenAI if needed, reload OpenCode, and reconnect the desired server. To remove the plugin, remove its entry and reload.

## Development and release

```sh
npm ci
npm run check
npm test
npm run build
npm run test:package
```

The last command requires Python 3 on `PATH` and uses the locked OpenCode CLI dev dependency. It installs the packed package into an isolated workspace and exercises native MCP controls and Code Mode with a synthetic OAuth account, Codex RPC fixture and local model. It does not use live credentials.

The private repository uses `publish.yml` in validation mode before release. After project visibility, license and npm package ownership are confirmed, configure npm Trusted Publishing for `biwsantang/opencode-codex-cloud-mcp`, `publish.yml` and the `npm-publish` environment with stage-only permission. A new package may require a maintainer to stage the first publish interactively before the workflow can be bound. Use the `validate` mode first. Record a live OAuth renewal result before setting the repository variable `LIVE_OAUTH_VERIFIED_TAG` to the approved `vX.Y.Z` tag on `main`. Then stage that tag, review the archive in npm and approve with 2FA. Use a new version or adjust dist-tags to recover from a bad release. Automatic npm provenance requires a public repository and public package.
