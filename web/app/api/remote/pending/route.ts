import { connection } from "next/server";
import { getPending, setPending } from "@/lib/remote-state";
import { handle, json, preflight, readJson } from "../../_lib/http";

// Hosted voice tools' "waiting for yes" slot (see lib/remote-state.ts).
// GET → { pending } · PUT { tool, args, expires } → { ok } · DELETE → { ok }

export async function GET() {
  await connection();
  return handle(async () => json({ pending: await getPending() }));
}

export async function PUT(request: Request) {
  return handle(async () => {
    const body = (await readJson(request)) as { tool?: unknown; args?: unknown; expires?: unknown };
    if (typeof body.tool !== "string" || typeof body.expires !== "number" || !body.args || typeof body.args !== "object") {
      return json({ error: "Send { tool, args, expires }" }, 400);
    }
    await setPending({ tool: body.tool, args: body.args as Record<string, unknown>, expires: body.expires });
    return json({ ok: true });
  });
}

export async function DELETE() {
  return handle(async () => {
    await setPending(null);
    return json({ ok: true });
  });
}

export const OPTIONS = preflight;
