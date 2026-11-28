import { connection } from "next/server";
import { OnshapeConfigError, OnshapeError } from "@/lib/onshape";
import { fetchPartStudioStl, getLink } from "@/lib/onshape-sync";
import { json } from "../../_lib/http";

// GET /api/onshape/mesh → the linked Part Studio as binary STL (mm, Z-up). Used by the viewer's
// "Onshape view" to mirror geometry Forge can't represent (fillets, sketches, extrudes…).

export const maxDuration = 30;

export async function GET() {
  await connection();
  try {
    const link = await getLink();
    if (!link) return json({ error: "No Onshape document is linked. Export to Onshape first." }, 404);
    const stl = await fetchPartStudioStl(link);
    return new Response(stl, {
      headers: { "Content-Type": "model/stl", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
    });
  } catch (err) {
    if (err instanceof OnshapeConfigError) return json({ error: err.message }, 503);
    if (err instanceof OnshapeError) return json({ error: err.message, step: err.step }, 502);
    return json({ error: err instanceof Error ? err.message : "Internal error" }, 500);
  }
}
