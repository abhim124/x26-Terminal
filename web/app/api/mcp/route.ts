import { callTool, manifest, tools } from "@/lib/forge-core.generated.mjs";
import { CORS_HEADERS } from "../_lib/http";

// POST /api/mcp: Forge's voice tools as a hosted MCP server (Streamable HTTP, stateless, JSON responses).
// Anyone with VoiceOS adds it by pasting https://<this site>/api/mcp into Apps → Custom → Create.
// Same tools as integration/ (bundled from it); hosted mode keeps confirmations in Supabase and sends
// "open in Onshape / Bambu" to the open Forge page instead of opening apps on a Mac.

export const maxDuration = 60; // export_model makes several Onshape calls

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };
type RpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const headers = { ...CORS_HEADERS, "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization", "Access-Control-Expose-Headers": "Mcp-Session-Id" };

async function handleOne(req: RpcRequest): Promise<RpcResponse | null> {
  const id = req.id ?? null;
  const ok = (result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (req.id === undefined || req.id === null) return null; // notification: no reply

  switch (req.method) {
    case "initialize": {
      const asked = String(req.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "forge", title: "Forge", version: manifest.version },
        instructions: "Forge is a voice-driven 3D CAD modeller. Sizes are millimetres, Y is up. Adds, part builds and clears are previewed first: read the preview to the user and call confirm_action only after they say yes.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools });
    case "tools/call": {
      const name = String(req.params?.name ?? "");
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      if (!tools.some((t) => t.name === name) && name !== "print_model") return fail(-32602, `Unknown tool: ${name}`);
      return ok(await callTool(name, args));
    }
    default:
      return fail(-32601, `Method not found: ${req.method}`);
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers });
  }
  const batch = Array.isArray(body);
  const requests = (batch ? body : [body]) as RpcRequest[];
  const replies = (await Promise.all(requests.map((r) => handleOne(r)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202, headers });
  return Response.json(batch ? replies : replies[0], { headers: { ...headers, "Cache-Control": "no-store" } });
}

// No server-initiated stream: this server only answers requests.
export function GET() {
  return new Response(JSON.stringify({ error: "Forge MCP: POST JSON-RPC to this URL. Add it in VoiceOS: Apps → Custom → Create → paste this URL." }), {
    status: 405,
    headers: { ...headers, "Content-Type": "application/json", Allow: "POST, OPTIONS" },
  });
}

export function DELETE() {
  return new Response(null, { status: 405, headers: { ...headers, Allow: "POST, OPTIONS" } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers });
}
