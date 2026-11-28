import { addShape } from "@/lib/scene-store";
import { handle, json, preflight, readJson } from "../_lib/http";

// POST /api/shapes  body: shape without id → the created shape (201)
export async function POST(request: Request) {
  return handle(async () => json(await addShape(await readJson(request)), 201));
}

export const OPTIONS = preflight;
