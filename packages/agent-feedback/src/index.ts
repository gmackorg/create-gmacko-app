/**
 * `@gmacko/agent-feedback`: the `provide_feedback` MCP tool for any MCP
 * server. Agents report problems; each call files an issue in the app's
 * Kanbanger project (Backlog, labels `mcp-feedback`, `agent-feedback`,
 * `agent:bob`) for Bob to triage. No dependencies; uses `fetch`.
 *
 * - `feedbackTool` / `handleFeedbackToolCall`: the MCP tool.
 * - `readFeedbackConfig` / `createFeedbackFiler` / `fileFeedback`: filing.
 * - `resolveTeam` / `ensureProject` / `ensureLabels`: launch-time setup.
 */
export * from "./config";
export * from "./contract";
export * from "./file";
export * from "./kanbanger";
export * from "./provision";
export * from "./tool";
