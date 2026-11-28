import { syncFromOnshape } from "@/lib/onshape-sync";

// POST /api/onshape/webhook — Onshape calls this on `onshape.model.lifecycle.changed` for the linked
// document (registered on export, see app/api/export/onshape/route.ts). We answer 200 straight away
// for registration/ping, and run a sync for change events. Spoofed calls can only trigger a sync,
// which reads from Onshape with our own keys, so they're harmless.

export const maxDuration = 30;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { event?: string };
  const event = String(body.event ?? "");
  if (event.startsWith("onshape.model.lifecycle.changed")) {
    try {
      await syncFromOnshape();
    } catch (err) {
      console.error("[onshape webhook] sync failed", err);
    }
  }
  return Response.json({ ok: true, event }, { headers: { "Cache-Control": "no-store" } });
}
