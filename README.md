# OpenCode Codex Cloud Apps MCP

Use connected Codex cloud apps as separate MCP servers in OpenCode. The plugin discovers cloud apps automatically and lists them in `/mcps`; you do not have to configure an MCP server for each app.

## Requirements

- OpenCode **2.6.7**, Codex CLI **0.179.0**, and Node.js **24 or 26**. These are the initial target versions. See the CI matrix for fixture coverage.
- A connected OpenAI account in OpenCode using **Codex browser (legacy)**, with the desired cloud apps already connected to that account and workspace. The plugin uses the OpenCode sign-in. A separate `codex login` is not required; the Codex binary still needs to be on the OpenCode host's `PATH`.
- macOS or Linux. The plugin uses a private Unix socket; Windows is not supported.

## Install

Install with the OpenCode CLI (global):

```sh
opencode plugin add opencode-codex-cloud-apps-mcp
```

To install only for one workspace, add the package to its `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-codex-cloud-apps-mcp"]
}
```

To try a checkout, run `npm ci` and `npm run build`, then use its absolute path in the workspace's `plugins` array.

## Connect and disconnect apps

Open `/mcps` and connect the app you want, for example `codex-teams` or `codex-sharepoint`. These changes apply to the current OpenCode location until the next full reload. They do not change which apps connect on startup.

To connect selected apps automatically, replace the plugin's string entry with an object in your global or project `opencode.json`:

```json
{
  "plugins": [
    {
      "package": "opencode-codex-cloud-apps-mcp",
      "options": {
        "connectOnStartup": ["codex-teams", "codex-writing-style"]
      }
    }
  ]
}
```

Use the exact names shown in `/mcps`. Only listed apps available in the current Codex account and workspace connect on startup. Unlisted apps start disabled, and names that do not match a discovered app are ignored. Existing locally configured MCP servers keep their own settings.

To stop an app from connecting on startup, remove its name from the list and reload OpenCode. Disconnecting it from `/mcps` stops the current connection; it will reconnect after a full reload if it is still listed.

## OAuth and data flow

OpenCode owns the stored credential and refreshes it through its integration API. The plugin passes only the access token and account/workspace identifier to an isolated Codex App Server over stdio using the documented experimental external-token login. Codex runs an ephemeral connector thread, without a model turn. The local worker receives tool schemas and results, never OAuth tokens. In a normal session, the connector output can enter OpenCode history and go to the model provider selected for that session.

The plugin exposes the tools Codex makes available for each callable app, including tools that write or delete data. It preserves upstream MCP annotations when supplied and checks connector ownership and the input schema at invocation. OpenCode permissions and the connected app’s permissions still apply. The App Server’s read-only filesystem sandbox does not make remote connector actions read-only.

If nothing appears, check that `node` and `codex` are on the OpenCode host's `PATH`, that the correct legacy OAuth method is active, and that the app is callable in Codex. Sign in with ChatGPT token sharing and legacy device-code auth are not supported by this release. If authentication was rejected or the OpenCode account changed, reconnect OpenAI if needed and reload OpenCode. To remove the plugin, remove its entry and reload.

## Development and release

```sh
npm ci
npm run check
npm test
npm run build
npm run test:package
```

The last command requires Python 3 on `PATH` and uses the locked OpenCode CLI dev dependency. It installs the packed package into an isolated workspace and exercises native MCP controls and Code Mode with a synthetic OAuth account, Codex RPC fixture and local model. It does not use live credentials.

Use `publish.yml` in validation mode before release. For automated staging, configure npm Trusted Publishing for `biwsantang/opencode-codex-cloud-apps-mcp`, `publish.yml` and the `npm-publish` environment with stage-only permission. A new package may require a maintainer to stage the first publish interactively before the workflow can be bound. Use the `validate` mode first. Record a live OAuth renewal result before setting the repository variable `LIVE_OAUTH_VERIFIED_TAG` to the approved `vX.Y.Z` tag on `main`. Then stage that tag, review the archive in npm and approve with 2FA. Use a new version or adjust dist-tags to recover from a bad release. Automatic npm provenance requires a public repository and public package.

## License

[MIT](LICENSE).
