import { connection } from "next/server";
import { getScene } from "@/lib/scene-store";
import { DENSITIES, sceneMass } from "../../_lib/mass";
import { handle, json, preflight } from "../../_lib/http";

// GET /api/model/mass → { volume_mm3, volume_cm3, pieces: [{id, name, volume_cm3}], weights_g: {aluminum, steel, …}, materials }
// Holes are subtracted and overlapping solids counted once.

export async function GET() {
  await connection();
  return handle(async () => {
    const scene = await getScene();
    try {
      return json({ ...sceneMass(scene), materials: DENSITIES });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });
}

export const OPTIONS = preflight;
