import { connection } from "next/server";
import { OnshapeConfigError, OnshapeError } from "@/lib/onshape";
import { syncFromOnshape } from "@/lib/onshape-sync";
import { handle, json, preflight } from "../../_lib/http";

// GET /api/onshape/sync[?force=1] → { linked, changed, url, changes[], extraFeatures }
// Pulls edits made in the linked Onshape document into the scene. The viewer polls this every few
// seconds while a document is linked (safety net for the webhook). Cheap when nothing changed.

export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();
  const force = new URL(request.url).searchParams.get("force") === "1";
  return handle(async () => {
    try {
      return json(await syncFromOnshape(force));
    } catch (err) {
      if (err instanceof OnshapeConfigError) return json({ linked: false, changed: false, changes: [], error: err.message });
      if (err instanceof OnshapeError) return json({ error: err.message, step: err.step }, 502);
      throw err;
    }
  });
}

export const OPTIONS = preflight;
