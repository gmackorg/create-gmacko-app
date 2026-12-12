import type { TransformDefinition } from "../transform.js";
import { parseMcpConfig, writeJson } from "./shared.js";

export const MCP_CONFIG_PATH = ".mcp.json";
export const OPERATOR_MCP_SERVER = "gmacko-app";

/**
 * The operator lane's `.mcp.json` server. The template's `.mcp.json` ships
 * empty, so this cannot be a json region copied from the template. Written
 * only with the AI pack (scaffold.ts `customizeMcpConfig`); taken back out
 * when either goes.
 */
export const operatorMcpEntry: TransformDefinition = {
  name: "operator-mcp-entry",
  phase: "content",
  run(ctx) {
    if (!ctx.app.exists(MCP_CONFIG_PATH)) return;
    const config = parseMcpConfig(ctx.app.readText(MCP_CONFIG_PATH));
    const servers = { ...config.mcpServers };
    if (!(ctx.spec.operatorLane && ctx.spec.aiPack)) {
      if (!(OPERATOR_MCP_SERVER in servers)) return;
      delete servers[OPERATOR_MCP_SERVER];
      writeJson(ctx, MCP_CONFIG_PATH, { ...config, mcpServers: servers });
      return;
    }
    const server = "@gmacko/mcp-server";
    servers[OPERATOR_MCP_SERVER] = {
      command: "pnpm",
      args: [
        "--filter",
        ctx.mode === "create" ? server : ctx.render(server),
        "exec",
        "tsx",
        "src/index.ts",
      ],
      env: {
        GMACKO_API_URL: "http://localhost:3001",
        GMACKO_API_KEY: "change-me",
      },
    };
    writeJson(ctx, MCP_CONFIG_PATH, { ...config, mcpServers: servers });
  },
};
