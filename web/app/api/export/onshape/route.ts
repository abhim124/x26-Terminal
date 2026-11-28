import { getScene, ValidationError, type Scene } from "@/lib/scene-store";
import { connection } from "next/server";
import { diagnoseOnshape, exportSceneToOnshape, OnshapeConfigError, OnshapeError } from "@/lib/onshape";
import { partSnapshot } from "@/lib/export";
import {
  getLink,
  partStudioMicroversion,
  publicBaseUrl,
  registerWebhook,
  saveLink,
  unregisterWebhook,
} from "@/lib/onshape-sync";
import { handle, json, preflight, readJson } from "../../_lib/http";

// POST /api/export/onshape → { url, featureStatus, fallback, ... }
// Rebuilds the current scene as real solids in a NEW Onshape document (see lib/onshape.ts).
// Optional body { scene } exports that scene instead (used by the viewer in DEMO mode).
// Needs ONSHAPE_ACCESS_KEY / ONSHAPE_SECRET_KEY on the server.

export const maxDuration = 60; // several sequential Onshape calls

export async function POST(request: Request) {
  return handle(async () => {
    let scene: Scene | null = null;
    let fromBody = false;
    if (request.headers.get("content-length") !== "0" && request.headers.get("content-type")?.includes("json")) {
      const body = (await readJson(request).catch(() => null)) as { scene?: Scene } | null;
      if (body?.scene && Array.isArray(body.scene.shapes)) {
        scene = body.scene;
        fromBody = true;
      }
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
      // A named part keeps its name as the Onshape document name; otherwise a dated default.
      const named = typeof scene.name === "string" && scene.name.trim() ? scene.name.trim().slice(0, 80) : "";
      const result = await exportSceneToOnshape(scene, named || `Forge · ${first} · ${stamp}`);

      // Link this document to the scene so edits made in Onshape sync back (lib/onshape-sync.ts).
      // Not for DEMO-mode exports: that scene isn't stored on the server, so there's nothing to sync into.
      let linked = false;
      let webhook = false;
      if (!result.fallback && !fromBody) {
        try {
          const previous = await getLink().catch(() => null);
          await unregisterWebhook(previous?.webhookId);
          const link = {
            did: result.documentId,
            wid: result.workspaceId,
            psid: result.partStudioId,
            fsid: result.featureStudioId,
            url: result.url,
            mv: await partStudioMicroversion({ did: result.documentId, wid: result.workspaceId, psid: result.partStudioId }).catch(() => undefined),
            snapshot: partSnapshot(scene),
            linkedAt: new Date().toISOString(),
          };
          const webhookId = await registerWebhook(link, publicBaseUrl(request));
          await saveLink({ ...link, webhookId });
          linked = true;
          webhook = !!webhookId;
        } catch (err) {
          console.error("[onshape] could not link document for sync", err);
        }
      }
      return json({ ...result, shapes: scene.shapes.length, linked, webhook });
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
