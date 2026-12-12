/**
 * How the feedback service reaches Kanbanger. Filing itself lives in
 * `@gmacko/agent-feedback`, shared with every MCP server in the fleet;
 * this module only lets a test swap the transport.
 */
import type { KanbangerFetch } from "@gmacko/agent-feedback";
import { Context } from "effect";

export type { KanbangerFetch } from "@gmacko/agent-feedback";

/**
 * How requests reach Kanbanger: `fetch` unless a test provides a stub. A
 * `Reference` has a default, so reading it adds no requirement.
 */
export const KanbangerTransport = Context.Reference<KanbangerFetch>(
  "@gmacko/api/KanbangerTransport",
  { defaultValue: () => (input, init) => globalThis.fetch(input, init) },
);
