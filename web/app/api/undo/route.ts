import { popShape } from "@/lib/scene-store";
import { handle, json, preflight } from "../_lib/http";

// POST /api/undo → the removed shape, or { ok: false } if the scene is empty
export async function POST() {
  return handle(async () => json((await popShape()) ?? { ok: false }));
}

export const OPTIONS = preflight;
