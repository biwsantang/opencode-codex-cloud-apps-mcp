# Changelog

## 0.4.0

- Add `connectOnStartup` to connect selected cloud apps after startup or reload. `/mcps` still controls the current connection.

## 0.3.1

- Accept successful Codex tool responses with `structuredContent: null`, preserving text and resource links from Writing Style and Sound.

## 0.3.0 — 2026-12-24

- Rename the package to `opencode-codex-cloud-apps-mcp`.
- Expose available cloud app tools regardless of read-only annotations, including tools that change remote data.

## 0.2.0 — 2026-12-24

- Use OpenCode's legacy Codex browser OAuth via an isolated Codex App Server.
- Discover separate native MCP entries and expose only read tools.
- Add input validation, account/workspace checks, refresh handling, packaged integration checks and release workflow.
