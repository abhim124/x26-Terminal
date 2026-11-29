// Onshape → Forge sync (server-only).
//
// After an export, the Onshape document is "linked" to the scene. The generated "Forge model" feature
// exposes every part's size, position and include flag as parameters, and stores the final values in
// the context variable "forge". To sync we:
//   1. check whether the Part Studio changed (its element microversion),
//   2. read "forge" with Onshape's Evaluate FeatureScript API,
//   3. apply only the fields that changed IN ONSHAPE since the last sync (3-way merge against a
//      snapshot), so an Onshape edit never overwrites a newer voice/viewer edit to something else.
//
// The link lives in row id = 2 of the `scene` table (row 1 is the scene itself; the viewer's realtime
// subscription filters on id = 1, so this row never triggers viewer updates).

import { forgePosition, partValues, type OnshapePartValues } from "@/lib/export";
import { call, config, OnshapeError } from "@/lib/onshape";
import { deleteShape, getScene, updateShape, type Dims, type Shape } from "@/lib/scene-store";
import { getServerDb } from "@/lib/db";

// Row 2 holds the live Onshape link; a local test server uses its own (FORGE_LINK_ROW=4).
const LINK_ROW = Number(process.env.FORGE_LINK_ROW) || 2;
const EPS = 1e-6;

export type OnshapeLink = {
  did: string;
  wid: string;
  psid: string;
  fsid: string;
  url: string;
  /** Part Studio element microversion at the last sync. */
  mv?: string;
  /** Values Onshape had at the last sync, keyed by Forge shape id. */
  snapshot: Record<string, OnshapePartValues>;
  linkedAt: string;
  webhookId?: string;
  /** Features other than "Forge model" at the last sync (kept so every poll can report it). */
  extraFeatures?: number;
};

export type SyncChange = { id: string; name: string; what: string };
export type SyncResult = {
  linked: boolean;
  changed: boolean;
  url?: string;
  changes: SyncChange[];
  /** Features in the Part Studio other than "Forge model" (fillets, sketches…), for the geometry mirror. */
  extraFeatures?: number;
  mv?: string;
};

// ---------- link storage ----------

export async function getLink(): Promise<OnshapeLink | null> {
  const { data, error } = await getServerDb().from("scene").select("data").eq("id", LINK_ROW).maybeSingle();
  if (error) throw new Error(`Failed to load the Onshape link: ${error.message}`);
  const link = (data?.data as { onshapeLink?: OnshapeLink } | undefined)?.onshapeLink;
  return link?.did && link.wid && link.psid ? link : null;
}

export async function saveLink(link: OnshapeLink | null): Promise<void> {
  // Row 2 is shared with the hosted voice tools' state (lib/remote-state.ts): keep their keys.
  const { data: current } = await getServerDb().from("scene").select("data").eq("id", LINK_ROW).maybeSingle();
  const rest = current?.data && typeof current.data === "object" ? (current.data as Record<string, unknown>) : {};
  const { error } = await getServerDb()
    .from("scene")
    .upsert({ id: LINK_ROW, data: { ...rest, onshapeLink: link } });
  if (error) throw new Error(`Failed to save the Onshape link: ${error.message}`);
}

// ---------- Onshape reads ----------

/** The Part Studio tab's current microversion (changes on every edit in that tab). */
export async function partStudioMicroversion(link: Pick<OnshapeLink, "did" | "wid" | "psid">): Promise<string | undefined> {
  const tabs = await call<Array<{ id: string; microversionId?: string }>>(
    "check for changes",
    "GET",
    `/documents/d/${link.did}/w/${link.wid}/elements?elementId=${link.psid}`,
  );
  return tabs.find((e) => e.id === link.psid)?.microversionId;
}

/** Decode Onshape's typed FeatureScript values (BTFSValueMap / Array / Number / Boolean / String) to plain JSON. */
export function decodeFs(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  const o = v as { btType?: string; typeName?: string; value?: unknown; message?: unknown; key?: unknown };
  if (o.message !== undefined && o.value === undefined) return decodeFs(o.message);
  const type = String(o.btType ?? o.typeName ?? "");
  if (Array.isArray(o.value)) {
    if (/Map/i.test(type)) {
      const out: Record<string, unknown> = {};
      for (const entry of o.value as Array<{ key?: unknown; value?: unknown }>) {
        out[String(decodeFs(entry.key))] = decodeFs(entry.value);
      }
      return out;
    }
    return o.value.map(decodeFs);
  }
  return o.value;
}

/** Read the values the "Forge model" feature reported on its last regeneration. */
// Reads the Forge model feature's values, plus how far each tagged solid has been moved by later
// features (Transform etc.): its centre now minus its centre at the end of the Forge feature.
const READ_SCRIPT = `function(context is Context, queries is map) {
  var moves = {};
  for (var b in evaluateQuery(context, qBodyType(qEverything(EntityType.BODY), BodyType.SOLID))) {
    for (var a in getAttributes(context, { "entities" : b })) {
      if (a is map && a.forgeId is string && a.c is array && moves[a.forgeId] == undefined) {
        var bb = evBox3d(context, { "topology" : b, "tight" : true });
        var c = (bb.minCorner + bb.maxCorner) / 2;
        moves[a.forgeId] = [c[0] / millimeter - a.c[0], c[1] / millimeter - a.c[1], c[2] / millimeter - a.c[2]];
      }
    }
  }
  return { "forge" : getVariable(context, "forge"), "moves" : moves };
}`;

type Vec = [number, number, number];
const round = (x: number) => (Math.abs(x) < 1e-3 ? 0 : Math.round(x * 1e4) / 1e4);

/** Rough bounding radius from the part values (mm), to tell which solid a hole belongs to. */
function radiusOf(v: OnshapePartValues): number {
  if (v.x !== undefined) return Math.hypot(v.x, v.y ?? 0, v.z ?? 0) / 2;
  if (v.h !== undefined) return Math.hypot(v.r ?? 0, v.h / 2);
  return v.r ?? 0;
}

export async function readOnshapeValues(link: OnshapeLink): Promise<Record<string, OnshapePartValues>> {
  const evaluate = async (script: string) =>
    decodeFs(
      (
        await call<{ result?: unknown }>(
          "read values",
          "POST",
          `/partstudios/d/${link.did}/w/${link.wid}/e/${link.psid}/featurescript`,
          // `queries` must be a map (Onshape rejects an array here with a 400).
          { script, queries: {} },
        )
      ).result,
    );
  let decoded: { forge?: unknown; moves?: unknown } | undefined;
  try {
    decoded = (await evaluate(READ_SCRIPT)) as typeof decoded;
  } catch {
    decoded = undefined;
  }
  // Safety net: if the move-tracking read fails, fall back to the plain values read (sizes and
  // positions from the feature dialog still sync).
  if (!decoded?.forge || typeof decoded.forge !== "object") {
    decoded = { forge: await evaluate('function(context is Context, queries is map) { return getVariable(context, "forge"); }') };
  }
  const forge = decoded?.forge;
  if (!forge || typeof forge !== "object" || Array.isArray(forge)) return {};
  const out: Record<string, OnshapePartValues> = {};
  for (const [id, raw] of Object.entries(forge as Record<string, Record<string, unknown>>)) {
    if (!raw || typeof raw !== "object") continue;
    const num = (k: string) => (typeof raw[k] === "number" && Number.isFinite(raw[k]) ? (raw[k] as number) : undefined);
    out[id] = {
      on: raw.on !== false,
      x: num("x"),
      y: num("y"),
      z: num("z"),
      r: num("r"),
      h: num("h"),
      px: num("px") ?? 0,
      py: num("py") ?? 0,
      pz: num("pz") ?? 0,
    };
  }

  // Moves from later features. Solids carry their own tag; holes have no body left (they were cut),
  // so a hole moves with the solid it overlaps, as long as that's the only solid it overlaps.
  const moves: Record<string, Vec> = {};
  const rawMoves = decoded?.moves;
  if (rawMoves && typeof rawMoves === "object" && !Array.isArray(rawMoves)) {
    for (const [id, m] of Object.entries(rawMoves as Record<string, unknown>)) {
      if (Array.isArray(m) && m.length === 3 && m.every((x) => typeof x === "number" && Number.isFinite(x))) {
        moves[id] = (m as number[]).map(round) as Vec;
      }
    }
  }
  const solidIds = Object.keys(moves).filter((id) => out[id]);
  const delta: Record<string, Vec> = {};
  for (const id of solidIds) if (moves[id].some((x) => x !== 0)) delta[id] = moves[id];
  for (const [id, v] of Object.entries(out)) {
    if (id in moves || !v.on) continue; // a solid, or switched off
    const touching = solidIds.filter((sid) => {
      const s = out[sid];
      return Math.hypot(v.px - s.px, v.py - s.py, v.pz - s.pz) < radiusOf(v) + radiusOf(s);
    });
    if (touching.length === 1 && delta[touching[0]]) delta[id] = delta[touching[0]];
  }
  for (const [id, [dx, dy, dz]] of Object.entries(delta)) {
    const v = out[id];
    v.px = round(v.px + dx);
    v.py = round(v.py + dy);
    v.pz = round(v.pz + dz);
  }
  return out;
}

/** How many Part Studio features aren't our "Forge model" feature (used to decide on the mesh mirror). */
export async function countExtraFeatures(link: OnshapeLink): Promise<number> {
  try {
    const res = await call<{ features?: Array<{ featureType?: string; suppressed?: boolean }> }>(
      "list features",
      "GET",
      `/partstudios/d/${link.did}/w/${link.wid}/e/${link.psid}/features`,
    );
    return (res.features ?? []).filter((f) => f.featureType !== "forgeModel" && !f.suppressed).length;
  } catch {
    return 0;
  }
}

// ---------- merge ----------

const differs = (a?: number, b?: number) => a !== undefined && b !== undefined && Math.abs(a - b) > EPS;
const fmt = (n: number) => `${Math.round(n * 10) / 10}`;

function patchFor(shape: Shape, before: OnshapePartValues, now: OnshapePartValues): { patch: Record<string, unknown>; what: string[] } {
  const patch: Record<string, unknown> = {};
  const what: string[] = [];
  const d = shape.dims as Record<string, number>;

  // Size: only keys that changed in Onshape.
  const dims: Record<string, number> = { ...d };
  const sizeKeys: Array<[keyof OnshapePartValues, string, string]> =
    shape.type === "box" || shape.type === "pyramid"
      ? [
          ["x", "x", "width"],
          ["y", "y", "height"],
          ["z", "z", "depth"],
        ]
      : shape.type === "sphere"
        ? [["r", "radius", "radius"]]
        : [
            ["r", "radius", "radius"],
            ["h", "height", "height"],
          ];
  for (const [k, dimKey, label] of sizeKeys) {
    const b = before[k] as number | undefined;
    const n = now[k] as number | undefined;
    if (differs(b, n) && n! > 0) {
      dims[dimKey] = n!;
      what.push(`${label} ${fmt(n!)} mm`);
    }
  }
  if (what.length) patch.dims = dims as Dims;

  // Position: per Onshape axis, starting from the shape's CURRENT position.
  const cur = partValues(shape);
  const pos = { px: cur.px, py: cur.py, pz: cur.pz };
  let moved = false;
  for (const k of ["px", "py", "pz"] as const) {
    if (differs(before[k], now[k])) {
      pos[k] = now[k];
      moved = true;
    }
  }
  if (moved) {
    patch.position = forgePosition(pos);
    what.push("moved");
  }
  return { patch, what };
}

/**
 * Pull edits made in Onshape into the Forge scene. Cheap when nothing changed (one Onshape call).
 * `force` skips the microversion check.
 */
export async function syncFromOnshape(force = false): Promise<SyncResult> {
  const link = await getLink();
  if (!link) return { linked: false, changed: false, changes: [] };

  const mv = await partStudioMicroversion(link);
  // Unchanged since the last sync (by us or by the webhook): still report the stored feature count,
  // so a viewer that missed the change (the webhook got there first) knows to show the Onshape view.
  if (!force && mv && mv === link.mv) {
    return { linked: true, changed: false, url: link.url, changes: [], extraFeatures: link.extraFeatures ?? 0, mv };
  }

  const extraFeatures = await countExtraFeatures(link);
  let values: Record<string, OnshapePartValues>;
  try {
    values = await readOnshapeValues(link);
  } catch (err) {
    // Couldn't read the part values: keep the feature count (for the mesh view) but don't mark this
    // version as seen, so the next poll tries the values again.
    await saveLink({ ...link, extraFeatures });
    throw err;
  }
  const scene = await getScene();
  const changes: SyncChange[] = [];

  for (const [id, now] of Object.entries(values)) {
    const before = link.snapshot[id];
    const shape = scene.shapes.find((s) => s.id === id);
    if (!before || !shape) continue; // part deleted in Forge, or unknown: leave it

    if (before.on && !now.on) {
      try {
        await deleteShape(id);
        changes.push({ id, name: shape.name, what: "removed" });
      } catch {
        /* already gone */
      }
      continue;
    }
    const { patch, what } = patchFor(shape, before, now);
    if (Object.keys(patch).length) {
      try {
        await updateShape(id, patch);
        changes.push({ id, name: shape.name, what: what.join(", ") });
      } catch {
        /* invalid or concurrent: skip this part */
      }
    }
  }

  await saveLink({ ...link, mv: mv ?? link.mv, snapshot: { ...link.snapshot, ...values }, extraFeatures });
  return { linked: true, changed: changes.length > 0, url: link.url, changes, extraFeatures, mv };
}

// ---------- webhook (instant sync; polling stays as the safety net) ----------

/** Public base URL Onshape can call back. Undefined when we only know a local address. */
export function publicBaseUrl(request: Request): string | undefined {
  const explicit = process.env.FORGE_PUBLIC_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  const host = request.headers.get("x-forwarded-host") ?? new URL(request.url).host;
  if (!host || /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(host)) return undefined;
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  return `${proto}://${host}`;
}

/** Best effort: register a change webhook for the linked Part Studio. Returns its id, or undefined. */
export async function registerWebhook(link: OnshapeLink, baseUrl: string | undefined): Promise<string | undefined> {
  if (!baseUrl) return undefined;
  try {
    const res = await call<{ id?: string }>("register webhook", "POST", "/webhooks", {
      url: `${baseUrl}/api/onshape/webhook`,
      events: ["onshape.model.lifecycle.changed"],
      documentId: link.did,
      filter: `{$DocumentId} = '${link.did}' && {$WorkspaceId} = '${link.wid}' && {$ElementId} = '${link.psid}'`,
      options: { collapseEvents: false },
      isTransient: false,
    });
    return res.id;
  } catch (err) {
    console.error("[onshape] webhook registration failed (polling still works)", err);
    return undefined;
  }
}

/** Best effort: remove the previous link's webhook so they don't pile up. */
export async function unregisterWebhook(webhookId: string | undefined): Promise<void> {
  if (!webhookId) return;
  try {
    await call("unregister webhook", "DELETE", `/webhooks/${webhookId}`);
  } catch {
    /* already gone */
  }
}

// ---------- geometry mirror ----------

/**
 * The linked Part Studio as binary STL in millimetres (Onshape axes, Z-up). Onshape answers with a
 * 307 redirect to an export server; fetch would drop the auth header on that cross-host hop, so we
 * follow it by hand.
 */
export async function fetchPartStudioStl(link: OnshapeLink): Promise<ArrayBuffer> {
  const { base, auth } = config();
  const headers = { Authorization: auth, Accept: "application/octet-stream" };
  let url = `${base}/api/v10/partstudios/d/${link.did}/w/${link.wid}/e/${link.psid}/stl?mode=binary&grouping=true&units=millimeter`;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(url, { headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(25_000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) break;
      url = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) throw new OnshapeError(`Onshape STL export failed (${res.status}).`, "export mesh");
    return await res.arrayBuffer();
  }
  throw new OnshapeError("Onshape STL export redirected too many times.", "export mesh");
}
