# @gmacko/agent-feedback

## 0.1.0

### Minor Changes

- b6f73a2: New package `@gmacko/agent-feedback`: the `provide_feedback` MCP tool for any MCP server, not only apps built from this template. It holds the tool definition and argument validation, files the issue in the app's Kanbanger project, and has the launch-time setup helpers `resolveTeam`, `ensureProject` and `ensureLabels`. It has no dependencies and uses `fetch`. Generated apps now file feedback through it, and every feedback issue also gets the `mcp-feedback` label.
