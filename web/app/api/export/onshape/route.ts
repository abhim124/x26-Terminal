import { getScene, ValidationError, type Scene } from "@/lib/scene-store";
import { connection } from "next/server";
import { diagnoseOnshape, exportSceneToOnshape, OnshapeConfigError, OnshapeError } from "@/lib/onshape";
import { handle, json, preflight, readJson } from "../../_lib/http";

// POST /api/export/onshape → { url, featureStatus, fallback, ... }
// Rebuilds the current scene as real solids in a NEW Onshape document (see lib/onshape.ts).
// Optional body { scene } exports that scene instead (used by the viewer in DEMO mode).
// Needs ONSHAPE_ACCESS_KEY / ONSHAPE_SECRET_KEY on the server.

export const maxDuration = 60; // several sequential Onshape calls

export async function POST(request: Request) {
  return handle(async () => {
    let scene: Scene | null = null;
    if (request.headers.get("content-length") !== "0" && request.headers.get("content-type")?.includes("json")) {
      const body = (await readJson(request).catch(() => null)) as { scene?: Scene } | null;
      if (body?.scene && Array.isArray(body.scene.shapes)) scene = body.scene;
    }
    scene ??= await getScene();
    const solids = scene.shapes.filter((s) => s.op !== "subtract");
    if (!solids.length) throw new ValidationError("Nothing to export yet: the model has no solid shapes.");

    const first = solids[0]?.name || "Part";
    const stamp = new Date().toLocaleString("en-CA", {
      timeZone: "America/Toronto",
      hour: "2-digit",
      minute: "2-digit",
      month: "short",
      day: "numeric",
    });
    try {
      const result = await exportSceneToOnshape(scene, `Forge · ${first} · ${stamp}`);
      return json({ ...result, shapes: scene.shapes.length });
    } catch (err) {
      if (err instanceof OnshapeConfigError) return json({ error: err.message }, 503);
      if (err instanceof OnshapeError) return json({ error: err.message, step: err.step }, 502);
      throw err;
    }
  });
}

// GET /api/export/onshape → setup check (never shows the keys): open it in a browser when export fails.
export async function GET() {
  await connection();
  return handle(async () => json(await diagnoseOnshape()));
}

export const OPTIONS = preflight;
