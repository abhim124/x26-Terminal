import { connection } from "next/server";
import { getScene } from "@/lib/scene-store";
import { handle, json, preflight } from "../_lib/http";

// GET /api/scene → the scene
export async function GET() {
  await connection(); // always read live data, never prerender
  return handle(async () => json(await getScene()));
}

export const OPTIONS = preflight;
