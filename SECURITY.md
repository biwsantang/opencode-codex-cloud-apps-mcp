# Security

Use [GitHub's private vulnerability reporting](https://github.com/biwsantang/opencode-codex-cloud-apps-mcp/security/advisories/new) when it is available. If it is unavailable, contact the repository owner privately and request a secure channel. Do not open a public issue containing a token, tenant identifier, profile response, or a full log.

The plugin only supports the current pilot version. Authentication stays with the active OpenCode connection; the external-token protocol is experimental. CI uses synthetic credentials and cloud data. Do not run a live customer or work account in CI.
