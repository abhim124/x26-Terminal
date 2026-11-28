import { connection } from "next/server";
import { getScene, renameScene } from "@/lib/scene-store";
import { handle, json, preflight } from "../_lib/http";

// GET /api/scene → the scene
export async function GET() {
  await connection(); // always read live data, never prerender
  return handle(async () => json(await getScene()));
}

// PATCH /api/scene { name } → the scene with the part renamed ("" clears the name)
export async function PATCH(request: Request) {
  return handle(async () => {
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    if (!body || !("name" in body)) return json({ error: "Send { name }" }, 400);
    return json(await renameScene(body.name));
  });
}

export const OPTIONS = preflight;
