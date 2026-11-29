import { connection } from "next/server";
import { getAction, setAction } from "@/lib/remote-state";
import { handle, json, preflight, readJson } from "../../_lib/http";

// The latest thing the hosted voice tools want the open Forge page to offer (Open in Onshape / Bambu).
// GET → { action } · POST { kind, label, url, file? } → { action }

export async function GET() {
  await connection();
  return handle(async () => json({ action: await getAction() }));
}

export async function POST(request: Request) {
  return handle(async () => {
    const b = (await readJson(request)) as { kind?: unknown; label?: unknown; url?: unknown; file?: unknown };
    if ((b.kind !== "onshape" && b.kind !== "slicer") || typeof b.label !== "string" || typeof b.url !== "string") {
      return json({ error: "Send { kind: onshape|slicer, label, url }" }, 400);
    }
    return json({ action: await setAction({ kind: b.kind, label: b.label, url: b.url, file: typeof b.file === "string" ? b.file : undefined }) });
  });
}

export const OPTIONS = preflight;
