import { resetScene } from "@/lib/scene-store";
import { handle, json, preflight } from "../_lib/http";

// POST /api/reset → the empty scene
export async function POST() {
  return handle(async () => json(await resetScene()));
}

export const OPTIONS = preflight;
