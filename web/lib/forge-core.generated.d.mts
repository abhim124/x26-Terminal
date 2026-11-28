// Types for the generated hosted-tools bundle (see integration/core-entry.ts).
export const tools: Array<{ name: string; title?: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }>;
export function callTool(name: string, args?: Record<string, unknown>): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }>;
export const manifest: { name: string; version: string };
