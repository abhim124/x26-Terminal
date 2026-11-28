// Entry for the hosted build: the same tools as server.ts, without the stdio server.
// Bundled into web/lib/forge-core.generated.mjs by `bun run build` and served at /api/mcp.
export { callTool, tools } from "./server.src.ts";
export { default as manifest } from "./voiceos.integration.json" with { type: "json" };
