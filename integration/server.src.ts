// Forge VoiceOS integration: an MCP server (stdio) that turns voice tool calls into Forge API calls.
// Source of truth for tool names, descriptions and schemas: voiceos.integration.json.
// Build the runnable single file with `bun run build` (VoiceOS runs `bun server.ts`).

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import manifest from "./voiceos.integration.json" with { type: "json" };

// Where Forge runs. Default: the shared Vercel site. For a local test server, add `--api http://localhost:3000`
// to the launch command (or set FORGE_API_URL).
const argApi = (() => {
  const i = process.argv.indexOf("--api");
  return i > 0 ? process.argv[i + 1] : process.argv.find((x) => x.startsWith("--api="))?.slice(6);
})();
const API_URL = (argApi || process.env.FORGE_API_URL || "https://web-roan-ten-19.vercel.app").replace(/\/$/, "");
/** Running on Vercel behind /api/mcp (no local Mac: no files, no `open`, no memory between requests). */
const hosted = () => process.env.FORGE_HOSTED === "1" || process.env.VERCEL === "1";
const TIMEOUT_MS = 8000;
const EXPORT_TIMEOUT_MS = 60000; // export makes several Onshape calls server-side

// ---------- types (mirror CLAUDE.md) ----------

type ShapeType = "box" | "cylinder" | "sphere" | "cone" | "pyramid";
type Vec3 = [number, number, number];
type Dims = { x?: number; y?: number; z?: number; radius?: number; height?: number };
type Shape = {
  id: string;
  name: string;
  type: ShapeType;
  dims: Dims;
  position: Vec3;
  rotation: Vec3;
  color: string;
  op: "add" | "subtract";
};
type Scene = { name?: string; shapes: Shape[] };
type Args = Record<string, unknown>;

class ToolError extends Error {}

// ---------- API ----------

async function api<T>(method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new ToolError(timedOut ? `Forge didn't answer within ${Math.round(timeoutMs / 1000)} seconds.` : "Couldn't reach Forge.");
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ToolError(data.error ?? `Forge returned ${res.status}.`);
  return data;
}

const getScene = () => api<Scene>("GET", "/api/scene");

// ---------- argument helpers ----------

/** Numbers may arrive as strings when edited on a confirmation card. Empty → undefined. */
function num(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : Number(String(v).replace(/mm$/i, "").trim());
  if (!Number.isFinite(n)) throw new ToolError(`${field} must be a number of millimetres.`);
  return n;
}

/** "the base plate" → "Base plate": names are stored without a leading article, first letter capitalised. */
function cleanName(v: unknown): string | undefined {
  const t = str(v)?.replace(/^(the|a|an)\s+/i, "").trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : undefined;
}

function str(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s ? s : undefined;
}

function shapeType(v: unknown): ShapeType {
  const t = str(v)?.toLowerCase().replace(/^an? /, "");
  const map: Record<string, ShapeType> = {
    box: "box", cube: "box", block: "box", plate: "box", cuboid: "box",
    cylinder: "cylinder", rod: "cylinder", disc: "cylinder", disk: "cylinder",
    sphere: "sphere", ball: "sphere",
    cone: "cone",
    pyramid: "pyramid", "square pyramid": "pyramid", "rectangular pyramid": "pyramid", "rectangle pyramid": "pyramid",
  };
  if (!t || !map[t]) throw new ToolError("Type must be box, cylinder, sphere, cone or pyramid.");
  return map[t];
}

/** Build dims for a type from flattened width/height/depth/radius, falling back to `current`. */
function buildDims(type: ShapeType, a: Args, current?: Dims): Dims {
  const width = num(a.width, "width");
  const height = num(a.height, "height");
  const depth = num(a.depth, "depth");
  const radius = num(a.radius, "radius");
  let dims: Dims;
  if (type === "box" || type === "pyramid") dims = { x: width ?? current?.x, y: height ?? current?.y, z: depth ?? current?.z };
  else if (type === "sphere") dims = { radius: radius ?? current?.radius };
  else dims = { radius: radius ?? current?.radius, height: height ?? current?.height };

  const missing = Object.entries(dims).filter(([, v]) => v === undefined).map(([k]) => k);
  if (missing.length) {
    const words: Record<string, string> = { x: "width", y: "height", z: "depth", radius: "radius", height: "height" };
    throw new ToolError(`A ${type} needs ${missing.map((k) => words[k]).join(", ")} in millimetres.`);
  }
  return dims;
}

// ---------- shape resolution ("the cylinder", "base plate", "s2", "it") ----------

function normalise(s: string): string {
  return s.toLowerCase().replace(/^(the|a|an|that|this)\s+/, "").replace(/\s+(shape|one|part)$/, "").trim();
}

function resolveShape(scene: Scene, ref: unknown): Shape {
  const shapes = scene.shapes;
  if (!shapes.length) throw new ToolError("The model is empty.");
  const raw = str(ref);
  if (!raw || ["it", "that", "this", "last", "the last one", "latest"].includes(raw.toLowerCase())) {
    return shapes[shapes.length - 1]!;
  }
  const q = normalise(raw);
  const newest = (list: Shape[]) => list[list.length - 1]!;

  const byId = shapes.find((s) => s.id.toLowerCase() === q);
  if (byId) return byId;
  const byName = shapes.filter((s) => s.name.toLowerCase() === q);
  if (byName.length) return newest(byName);

  const wantsHole = /\bhole\b/.test(q);
  const typeWord = (["box", "cylinder", "sphere", "cone", "pyramid"] as ShapeType[]).find((t) => q.includes(t));
  if (typeWord) {
    const ofType = shapes.filter((s) => s.type === typeWord);
    const preferred = ofType.filter((s) => (wantsHole ? s.op === "subtract" : s.op === "add"));
    if (preferred.length || ofType.length) return newest(preferred.length ? preferred : ofType);
  }
  if (wantsHole) {
    const holes = shapes.filter((s) => s.op === "subtract");
    if (holes.length) return newest(holes);
  }
  const partial = shapes.filter((s) => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase()));
  if (partial.length) return newest(partial);

  throw new ToolError(`No shape called "${raw}". The model has: ${shapes.map((s) => `${s.name} (${s.id})`).join(", ")}.`);
}

// ---------- descriptions for narration ----------

const round = (n: number) => Math.round(n * 10) / 10;

function sizeText(s: Shape): string {
  const d = s.dims;
  if (s.type === "box") return `${round(d.x!)} × ${round(d.y!)} × ${round(d.z!)} mm`;
  if (s.type === "pyramid") return `${round(d.x!)} × ${round(d.z!)} mm base, ${round(d.y!)} mm tall`;
  if (s.type === "sphere") return `radius ${round(d.radius!)} mm`;
  return `radius ${round(d.radius!)} mm, height ${round(d.height!)} mm`;
}

function summarise(s: Shape) {
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    op: s.op,
    size: sizeText(s),
    position_mm: s.position.map(round),
    rotation_deg: s.rotation.map(round),
    dims: s.dims,
  };
}

/** Solid volume of one shape in mm³ (holes not subtracted). */
function shapeVolume(type: ShapeType, d: Dims): number {
  switch (type) {
    case "box": return d.x! * d.y! * d.z!;
    case "pyramid": return (d.x! * d.y! * d.z!) / 3;
    case "cylinder": return Math.PI * d.radius! ** 2 * d.height!;
    case "cone": return (Math.PI * d.radius! ** 2 * d.height!) / 3;
    case "sphere": return (4 / 3) * Math.PI * d.radius! ** 3;
  }
}

function shapeHeightOf(type: ShapeType, d: Dims): number {
  if (type === "box" || type === "pyramid") return d.y!;
  if (type === "sphere") return d.radius! * 2;
  return d.height!;
}

/** Half-size of a shape along each axis (rotation ignored; good enough to size through-holes). */
function halfExtents(s: Shape): Vec3 {
  const d = s.dims;
  if (s.type === "box" || s.type === "pyramid") return [d.x! / 2, d.y! / 2, d.z! / 2];
  if (s.type === "sphere") return [d.radius!, d.radius!, d.radius!];
  return [d.radius!, d.height! / 2, d.radius!];
}

// ---------- tool handlers ----------

type Result = { message: string; [key: string]: unknown };

// ---------- result cards (VoiceOS "glance": 1–3 blocks under _voiceos_glance in the JSON text) ----------

type Glance = { _voiceos_glance: { blocks: unknown[] } };

function card(status: string, pairs: Array<[string, string]>): Glance {
  return {
    _voiceos_glance: {
      blocks: [
        { type: "header", title: "Forge", trailing: status },
        { type: "keyValue", pairs: pairs.slice(0, 5) },
      ],
    },
  };
}

const shapeLabel = (s: Shape) => (s.op === "subtract" ? "Hole" : s.type[0]!.toUpperCase() + s.type.slice(1));
const total = (n: number): [string, string] => ["Total shapes", String(n)];

/** Header + key/value card for a result, chosen per tool from what it returned. */
function cardFor(tool: string, r: Result): Glance {
  const n = (r.total_shapes as number | undefined) ?? 0;
  if (r.needs_confirmation) {
    const p = r.preview as { type: ShapeType; dims: Dims; name?: string } | undefined;
    if (p) {
      const label = p.type[0]!.toUpperCase() + p.type.slice(1);
      return card("Confirm?", [
        ["Shape", p.name ? `${label} · ${p.name}` : label],
        ["Size", sizeText({ type: p.type, dims: p.dims } as Shape)],
        ["Next", "Say yes to build it"],
      ]);
    }
    if (r.part) return card("Confirm?", [["Part", String(r.part)], ["Pieces", String(r.pieces)], ["Next", "Say yes to build it"]]);
    return card("Confirm?", [["Clears", `${n} shape${n === 1 ? "" : "s"}`], ["Next", "Say yes to clear"]]);
  }
  if (r.needs_confirmation === undefined && r.part && Array.isArray(r.pieces)) {
    return card("Built", [["Part", String(r.part)], ["Pieces", String((r.pieces as unknown[]).length)], total(n)]);
  }
  if (tool === "confirm_action") tool = r.shape ? "add_shape" : "reset_scene";
  const shape = (r.shape ?? r.removed ?? r.deleted) as ReturnType<typeof summarise> | undefined;
  const status: Record<string, string> = {
    add_shape: "Added", modify_shape: "Updated", delete_shape: "Deleted", cut_hole: "Hole cut",
    undo: "Undone", get_scene: "Model", reset_scene: "Cleared", export_model: "In Onshape", send_to_printer: "To printer",
  };
  if (tool === "name_part") {
    return card(r.part_name ? "Named" : "Name cleared", [["Part", String(r.part_name ?? "Untitled part")], total(n)]);
  }
  if (typeof r.slicer === "string") {
    return card(r.opened ? `In ${r.slicer}` : "Couldn't open", [
      ["Slicer", r.opened ? `${r.slicer} opened with the model` : `${r.slicer} didn't open`],
      ["Next", !r.opened ? "Double-click the saved file" : r.straight_to_print ? "Check the printer, press Send" : "Slice, then Print"],
      ["File", String(r.file ?? "").replace(/^.*[\\/](Forge[\\/])/, "~/$1")],
      total(r.total_shapes as number ?? 0),
    ]);
  }
  if (tool === "weigh_model" && r.weights) {
    const w = r.weights as Record<string, { grams: number; label: string }>;
    const fmt = (g: number) => (g >= 1000 ? `${round(g / 1000)} kg` : `${Math.round(g)} g`);
    return card("Weight", [["Volume", `${r.volume_cm3} cm³`], ...Object.values(w).slice(0, 4).map((x): [string, string] => [x.label, fmt(x.grams)])]);
  }
  if (tool === "export_model" && typeof r.url === "string") {
    return card(r.fallback ? "Code in Onshape" : "In Onshape", [
      ["Onshape", r.opened ? "Opened in your browser" : "Open the link below"],
      ["Link", r.url],
      total(n),
    ]);
  }
  if (shape) {
    return card(status[tool] ?? "Done", [
      ["Shape", `${shapeLabel(shape as unknown as Shape)} · ${shape.name}`],
      ["Size", shape.size],
      total(n),
    ]);
  }
  if (tool === "get_scene" && Array.isArray(r.shapes) && r.shapes.length) {
    const list = r.shapes as Array<ReturnType<typeof summarise>>;
    const recent = list.slice(-4).map((s): [string, string] => [s.name, s.size]);
    return card("Model", [...recent, total(n)]);
  }
  return card(status[tool] ?? "Done", [total(n)]);
}

// ---------- straight to print (macOS) ----------

// AppleScript: wait for the slicer's window, give the model a moment to load, press Slice plate
// (Cmd+R), then press Print plate (Cmd+Shift+G) every few seconds until the Print dialog opens
// (a new window appears). Print plate does nothing until slicing finishes, so retrying is safe.
// Needs Accessibility permission for VoiceOS (System Settings > Privacy & Security > Accessibility).
const AUTO_PRINT_SCRIPT = `
on findProc(needle)
  tell application "System Events"
    repeat with p in (every process whose background only is false)
      if name of p contains needle then return name of p
    end repeat
  end tell
  return ""
end findProc

on run argv
  set needle to item 1 of argv
  set procName to ""
  repeat 120 times
    set procName to my findProc(needle)
    if procName is not "" then
      tell application "System Events"
        if (count of windows of process procName) > 0 then exit repeat
      end tell
    end if
    delay 0.5
  end repeat
  if procName is "" then return "slicer not found"
  delay 5
  tell application "System Events"
    tell process procName
      set frontmost to true
      delay 0.5
      keystroke "r" using command down
      delay 1
      set baseCount to count of windows
    end tell
  end tell
  repeat 20 times
    delay 3
    tell application "System Events"
      tell process procName
        set frontmost to true
        delay 0.3
        keystroke "g" using {command down, shift down}
        delay 1.5
        if (count of windows) > baseCount then return "print dialog open"
      end tell
    end tell
  end repeat
  return "sliced; print dialog did not open"
end run
`;

function startAutoPrint(match: string, logFile: string) {
  try {
    const log = openSync(logFile, "w");
    const child = spawn("osascript", ["-e", AUTO_PRINT_SCRIPT, match], { detached: true, stdio: ["ignore", log, log] });
    child.unref();
  } catch {
    /* best effort: the slicer is open either way */
  }
}

const handlers: Record<string, (a: Args) => Promise<Result>> = {
  async add_shape(a) {
    const { body, where } = await buildAddBody(a);
    if (SPOKEN_CONFIRM) {
      await setPending("add_shape", a);
      return {
        message: `Ready to add ${describeAddBody(body, where)}. Ask the user to confirm, and call confirm_action only after they say yes.`,
        needs_confirmation: true,
        preview: body,
      };
    }
    return doAddShape(body);
  },

  async build_part(a) {
    const { partName, pieces } = parsePart(a);
    const scene = await getScene();
    // Every on_top_of / through must name an existing shape or an earlier piece of this part.
    const known = new Set(scene.shapes.map((s) => s.name.toLowerCase()));
    for (const piece of pieces) {
      const ref = str(piece.on_top_of) ?? str(piece.through);
      if (ref && !known.has(ref.toLowerCase())) {
        try { resolveShape(scene, ref); } catch {
          throw new ToolError(`Piece "${piece.name}" refers to "${ref}", which isn't an earlier piece or an existing shape. List pieces bottom-up.`);
        }
      }
      known.add(String(piece.name).toLowerCase());
    }
    if (SPOKEN_CONFIRM) {
      await setPending("build_part", a);
      return {
        message: `Ready to build ${partName} from ${pieces.length} piece${pieces.length === 1 ? "" : "s"}: ${pieces.map(describePiece).join("; ")}. Ask the user to confirm, and call confirm_action only after they say yes.`,
        needs_confirmation: true,
        part: partName,
        pieces: pieces.length,
        total_shapes: scene.shapes.length,
      };
    }
    return doBuildPart(a);
  },

  async confirm_action() {
    const p = await takePending();
    if (!p) throw new ToolError("There's nothing waiting to be confirmed. Ask again what to build.");
    if (p.tool === "add_shape") return doAddShape((await buildAddBody(p.args)).body);
    if (p.tool === "build_part") return doBuildPart(p.args);
    return doReset();
  },

  async modify_shape(a) {
    const scene = await getScene();
    const target = resolveShape(scene, a.shape);
    const patch: Record<string, unknown> = {};

    const name = cleanName(a.name);
    if (name) patch.name = name;
    // Relative size changes ("10 taller", "20 narrower") become absolute sizes here, so the Agent never does the maths.
    const sized: Args = { ...a };
    const d = target.dims;
    const boxy = target.type === "box" || target.type === "pyramid";
    const rel: Array<[string, string, number | undefined]> = [
      ["add_width", "width", boxy ? d.x : undefined],
      ["add_height", "height", shapeHeightOf(target.type, d)],
      ["add_depth", "depth", boxy ? d.z : undefined],
      ["add_radius", "radius", d.radius],
    ];
    for (const [key, field, current] of rel) {
      const delta = num(a[key], key);
      if (delta === undefined) continue;
      if (current === undefined) throw new ToolError(`A ${target.type} has no ${field} to change.`);
      if (target.type === "sphere" && key === "add_height") { sized.radius = d.radius! + delta / 2; continue; }
      sized[field] = current + delta;
    }
    // "Half the surface area": scale the footprint (box/pyramid: X and Z by √f; cylinder/cone: radius by √f).
    const areaScale = num(a.area_scale, "area_scale");
    if (areaScale !== undefined) {
      if (areaScale <= 0) throw new ToolError("area_scale must be more than 0 (0.5 = half the footprint).");
      const k = Math.sqrt(areaScale);
      if (boxy) { sized.width = d.x! * k; sized.depth = d.z! * k; }
      else if (target.type === "cylinder" || target.type === "cone") sized.radius = d.radius! * k;
      else throw new ToolError("A sphere has no footprint to scale.");
    }
    // "…but keep the same weight": keep the volume by solving for the height.
    let keptNote = "";
    if (a.keep_weight === true || a.keep_weight === "true") {
      if (target.type === "sphere") throw new ToolError("A sphere's weight is fixed by its radius; change the radius instead.");
      if (a.height !== undefined && a.height !== "") throw new ToolError("Give either a new height or keep_weight, not both.");
      const vol = shapeVolume(target.type, d);
      const nb = buildDims(target.type, { ...sized, height: shapeHeightOf(target.type, d) }, d);
      const perHeight = shapeVolume(target.type, { ...nb, y: 1, height: 1 });
      sized.height = vol / perHeight;
      keptNote = ` Same volume (${round(vol / 1000)} cm³), so the same weight.`;
    }
    if ([sized.width, sized.height, sized.depth, sized.radius].some((v) => v !== undefined && v !== "")) {
      for (const f of ["width", "height", "depth", "radius"]) if (typeof sized[f] === "number") sized[f] = round(sized[f] as number);
      patch.dims = buildDims(target.type, sized, target.dims);
    }

    const pos: Vec3 = [...target.position];
    let moved = false;
    (["x", "y", "z"] as const).forEach((axis, idx) => {
      const i = idx as 0 | 1 | 2;
      const abs = num(a[`pos_${axis}`], `pos_${axis}`);
      const rel = num(a[`move_${axis}`], `move_${axis}`);
      if (abs !== undefined) { pos[i] = abs; moved = true; }
      if (rel !== undefined) { pos[i] += rel; moved = true; }
    });
    // "Make it taller": keep the bottom where it was unless the user also gave a Y position.
    const newDims = patch.dims as Dims | undefined;
    if (newDims && a.pos_y === undefined && a.move_y === undefined) {
      const grow = (shapeHeightOf(target.type, newDims) - shapeHeightOf(target.type, target.dims)) / 2;
      if (grow !== 0) { pos[1] += grow; moved = true; }
    }
    if (moved) patch.position = pos.map(round) as Vec3;

    const rot: Vec3 = [...target.rotation];
    let rotated = false;
    (["x", "y", "z"] as const).forEach((axis, idx) => {
      const i = idx as 0 | 1 | 2;
      const r = num(a[`rot_${axis}`], `rot_${axis}`);
      if (r !== undefined) { rot[i] = r; rotated = true; }
    });
    if (rotated) patch.rotation = rot;

    const color = str(a.color);
    if (color) patch.color = color;

    // "Put it on top of the base plate": re-seat it on another shape (using its new size if that changed too).
    let placedWhere = "";
    if (str(a.on_top_of)) {
      const support = resolveShape(scene, a.on_top_of);
      if (support.id === target.id) throw new ToolError(`${target.name} can't sit on top of itself.`);
      const placed = placeOnTop(support, target.type, (patch.dims as Dims | undefined) ?? target.dims, a);
      patch.position = placed.pos;
      placedWhere = ` ${placed.where}`;
    }

    if (!Object.keys(patch).length) throw new ToolError(`Nothing to change on ${target.name}. Say what size, position, rotation or colour you want.`);

    const updated = await api<Shape>("PATCH", `/api/shapes/${encodeURIComponent(target.id)}`, patch);
    return {
      message: `Updated ${updated.name}${placedWhere}: now ${sizeText(updated)} at (${updated.position.map(round).join(", ")}) mm.${keptNote}`,
      shape: summarise(updated),
      changed: Object.keys(patch),
      total_shapes: scene.shapes.length,
    };
  },

  async delete_shape(a) {
    const scene = await getScene();
    const target = resolveShape(scene, a.shape);
    await api("DELETE", `/api/shapes/${encodeURIComponent(target.id)}`);
    const left = scene.shapes.length - 1;
    return {
      message: `Deleted ${target.name}. ${left} shape${left === 1 ? "" : "s"} left.`,
      deleted: summarise(target),
      total_shapes: left,
    };
  },

  async cut_hole(a) {
    const radius = num(a.radius, "radius");
    if (radius === undefined || radius <= 0) throw new ToolError("Say how big the hole is: a radius or diameter in millimetres.");
    const axisName = (str(a.axis)?.toLowerCase() ?? "y") as "x" | "y" | "z";
    if (!["x", "y", "z"].includes(axisName)) throw new ToolError("Axis must be x, y or z.");
    const axis = ({ x: 0, y: 1, z: 2 } as const)[axisName];

    const scene = await getScene();
    const solids = scene.shapes.filter((s) => s.op === "add");
    const pos: Vec3 = [num(a.pos_x, "pos_x") ?? 0, num(a.pos_y, "pos_y") ?? 0, num(a.pos_z, "pos_z") ?? 0];

    // Through-hole: span the model along the hole's axis, plus a little extra on each side.
    let length = num(a.depth, "depth");
    let through = "";
    if (str(a.through)) {
      // Through one named part: centred on it (plus offsets), as long as that part along the axis.
      const part = resolveShape(scene, a.through);
      through = ` through ${part.name}`;
      const half = halfExtents(part);
      length ??= half[axis] * 2 + 2;
      (["x", "y", "z"] as const).forEach((ax, idx) => {
        const i = idx as 0 | 1 | 2;
        const abs = num(a[`pos_${ax}`], `pos_${ax}`);
        pos[i] = abs ?? part.position[i] + (ax === "y" ? 0 : num(a[`offset_${ax}`], `offset_${ax}`) ?? 0);
      });
    } else if (solids.length) {
      const lo = Math.min(...solids.map((s) => s.position[axis] - halfExtents(s)[axis]));
      const hi = Math.max(...solids.map((s) => s.position[axis] + halfExtents(s)[axis]));
      if (length === undefined) length = hi - lo + 2;
      if (num(a[`pos_${axisName}`], `pos_${axisName}`) === undefined) pos[axis] = (lo + hi) / 2;
      pos[0] += num(a.offset_x, "offset_x") ?? 0;
      pos[2] += num(a.offset_z, "offset_z") ?? 0;
    }
    length ??= 50;

    // Cylinders run along Y; rotate to run along X or Z.
    const rotation: Vec3 = axisName === "x" ? [0, 0, 90] : axisName === "z" ? [90, 0, 0] : [0, 0, 0];
    // "Two holes, 35 either side of centre": mirror_x / mirror_z add the twin at the opposite offset.
    const positions: Vec3[] = [pos];
    const ox = num(a.offset_x, "offset_x") ?? 0, oz = num(a.offset_z, "offset_z") ?? 0;
    if (a.mirror_x === true || a.mirror_x === "true") {
      if (!ox) throw new ToolError("To mirror holes left and right, give offset_x (how far from the centre).");
      positions.push([pos[0] - 2 * ox, pos[1], pos[2]]);
    }
    if (a.mirror_z === true || a.mirror_z === "true") {
      if (!oz) throw new ToolError("To mirror holes front and back, give offset_z (how far from the centre).");
      positions.push(...positions.map((p): Vec3 => [p[0], p[1], p[2] - 2 * oz]));
    }

    let holes = scene.shapes.filter((s) => s.op === "subtract").length;
    const base = cleanName(a.name);
    const made: Shape[] = [];
    for (const [k, p] of positions.entries()) {
      made.push(await api<Shape>("POST", "/api/shapes", {
        name: base ? (positions.length > 1 ? `${base} ${k + 1}` : base) : `Hole ${++holes}`,
        type: "cylinder",
        dims: { radius, height: round(length) },
        position: p.map(round),
        rotation,
        color: "#ef4444",
        op: "subtract",
      }));
    }
    const shape = made[0]!;
    const where = made.map((m) => `(${m.position.map(round).join(", ")})`).join(" and ");
    return {
      message: made.length === 1
        ? `Cut ${shape.name}${through}: ${round(radius * 2)} mm diameter, ${round(length)} mm deep along ${axisName.toUpperCase()}, centred at ${where} mm.`
        : `Cut ${made.length} holes${through}, ${round(radius * 2)} mm diameter, ${round(length)} mm deep along ${axisName.toUpperCase()}, centred at ${where} mm.`,
      shape: summarise(shape),
      holes: made.map(summarise),
      total_shapes: scene.shapes.length + made.length,
    };
  },

  async undo() {
    const removed = await api<Shape | { ok: false }>("POST", "/api/undo");
    if ("ok" in removed) return { message: "Nothing to undo; the model is empty.", total_shapes: 0 };
    const scene = await getScene();
    return {
      message: `Undid ${removed.name}. ${scene.shapes.length} shape${scene.shapes.length === 1 ? "" : "s"} left.`,
      removed: summarise(removed),
      total_shapes: scene.shapes.length,
    };
  },

  async name_part(a) {
    // Name the part. The name shows in Forge and becomes the Onshape document name and the print file
    // name in Bambu Studio. An empty name goes back to "Untitled part".
    const name = (str(a.name) ?? "").replace(/^["'“”‘’]+|["'“”‘’.]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    const scene = await api<Scene>("PATCH", "/api/scene", { name });
    return {
      message: name
        ? `Named the part “${name}”. Onshape and Bambu Studio will use that name.`
        : "Cleared the name: it's Untitled part again.",
      part_name: scene.name ?? null,
      total_shapes: scene.shapes.length,
    };
  },

  async get_scene() {
    const scene = await getScene();
    const called = scene.name ? `The part is called “${scene.name}”. ` : "The part has no name yet. ";
    if (!scene.shapes.length) return { message: `${called}The model is empty.`, part_name: scene.name ?? null, shapes: [], total_shapes: 0 };
    return {
      part_name: scene.name ?? null,
      message: `${called}${scene.shapes.length} shape${scene.shapes.length === 1 ? "" : "s"}: ${scene.shapes
        .map((s) => `${s.name} (${s.id}, ${s.op === "subtract" ? "hole" : s.type}, ${sizeText(s)})`)
        .join("; ")}.`,
      shapes: scene.shapes.map(summarise),
      total_shapes: scene.shapes.length,
    };
  },

  async send_to_printer(a) {
    // Download the model as an STL onto THIS machine (the demo Mac) and open it in the slicer, the same
    // as double-clicking the file. Slicing and pressing Print happen in the slicer: there's no sliced
    // job to send to the printer until the slicer makes one.
    const which = (str(a.slicer)?.toLowerCase() ?? "bambu").includes("orca") ? "orca" : "bambu";
    const name = which === "orca" ? "OrcaSlicer" : "Bambu Studio";

    const scene = await getScene();
    const solids = scene.shapes.filter((s) => s.op === "add");
    if (!solids.length) throw new ToolError("The model is empty: build something before printing it.");

    if (hosted()) {
      // No Mac here: the open Forge page shows an "Open in <slicer>" button with the slicer's web link.
      const file3mf = `${API_URL}/api/print/forge-model.3mf`;
      const link = which === "orca" ? `orcaslicer://open?file=${encodeURIComponent(file3mf)}` : `bambustudioopen://${encodeURIComponent(file3mf)}`;
      await api("POST", "/api/remote/action", { kind: "slicer", label: `Open in ${name}`, url: link, file: file3mf });
      return {
        message: `The print file is ready. Click "Open in ${name}" on the Forge page to open it, then press Slice and Print.`,
        slicer: name,
        opened: false,
        file: file3mf,
        total_shapes: scene.shapes.length,
      };
    }

    // 1. Download the print file (holes cut, millimetres, on the bed). The desktop slicers get an STL:
    //    every slicer imports it as plain geometry, with none of the 3MF project handling that made
    //    Bambu Studio report "no geometry". The 3MF stays for the browser link (Bambu only takes 3MF by URL).
    const fileUrl = `${API_URL}/api/print/forge-model.3mf`;
    const stlUrl = `${API_URL}/api/print/forge-model.stl`;
    let bytes: Uint8Array;
    try {
      const res = await fetch(stlUrl, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      throw new ToolError(`Forge couldn't build the print file (${err instanceof Error ? err.message : String(err)}). Try again in a moment.`);
    }
    // Check it really is a binary STL with triangles before handing it to the slicer.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triangles = bytes.length >= 84 ? view.getUint32(80, true) : 0;
    if (!triangles || bytes.length !== 84 + 50 * triangles) {
      throw new ToolError("The print file came back empty or damaged, so it wasn't opened. Try again in a moment.");
    }
    // ~/Forge, not ~/Downloads: macOS asks permission before a background app writes to Downloads.
    const dir = join(homedir(), "Forge");
    const base = (scene.name || solids[0]!.name || "forge-model").replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "forge-model";
    const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
    const file = join(dir, `${base}-${stamp}.stl`);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, bytes);
    } catch (err) {
      throw new ToolError(`Couldn't save the print file: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 2. Open it in the slicer. Try each way in turn and report which one worked.
    const ok = (cmd: string, args: string[]) => {
      try {
        return spawnSync(cmd, args, { timeout: 10000 }).status === 0;
      } catch {
        return false;
      }
    };
    let how = "";
    if (process.platform === "darwin") {
      const apps = which === "orca" ? ["OrcaSlicer"] : ["BambuStudio", "Bambu Studio"];
      for (const app of apps) {
        if (ok("open", ["-a", app, file])) { how = `opened in ${app}`; break; }
      }
      if (!how && ok("open", [file])) how = "opened with the default app for STL files";
      if (!how) {
        const link = which === "orca"
          ? `orcaslicer://open?file=${encodeURIComponent(fileUrl)}`
          : `bambustudioopen://${encodeURIComponent(fileUrl)}`;
        if (ok("open", [link])) how = "opened through the slicer's web link";
      }
    } else if (process.platform === "win32") {
      // `start` opens the file with whatever app handles .stl (Bambu Studio offers to be that app).
      if (ok("cmd", ["/c", "start", "", file])) how = "opened with the default app for STL files";
    } else if (ok("xdg-open", [file])) {
      how = "opened with the default app for STL files";
    }

    const opened = !!how;
    // 3. Straight to print (macOS): once the slicer is up, press Slice (Cmd+R) and then Print plate
    //    (Cmd+Shift+G), which brings up the slicer's own Print dialog. The user checks the printer and
    //    presses Send there, so a person always confirms before the printer starts.
    const straight = opened && a.straight_to_print !== false && process.platform === "darwin";
    if (straight) startAutoPrint(which === "orca" ? "Orca" : "Bambu", join(dir, "last-print.log"));
    const where = file.replace(homedir(), "~");
    const plural = `${solids.length} solid${solids.length === 1 ? "" : "s"}, holes cut`;
    return {
      message: !opened
        ? `Saved the print file to ${where}, but ${name} didn't open: it may not be installed. Double-click that file to open it in your slicer.`
        : straight
          ? `Sent to ${name} (${plural}). It's slicing now, and the Print dialog will pop up in a few seconds: check the printer and filament, then press Send. If nothing pops up, press Slice and then Print in ${name}.`
          : `Opened in ${name} (${plural}), on the build plate. Press Slice, then Print.`,
      slicer: name,
      opened,
      how,
      straight_to_print: straight,
      file,
      total_shapes: scene.shapes.length,
    };
  },

  // Older name for send_to_printer, kept so an older VoiceOS manifest still works.
  async print_model(a) {
    return handlers.send_to_printer!(a);
  },

  async export_model(a) {
    // One "export" tool for every destination, so whatever the user says ("export it to Bambu",
    // "send it to my printer", "open it in Onshape") lands in the right place.
    const dest = (str(a.destination) ?? "onshape").toLowerCase();
    if (/bambu|print|slic|3mf|stl/.test(dest)) return handlers.send_to_printer!({ slicer: "bambu" });
    if (/orca/.test(dest)) return handlers.send_to_printer!({ slicer: "orca" });

    const r = await api<{ url: string; fallback?: boolean; featureStatus?: string; shapes?: number }>(
      "POST",
      "/api/export/onshape",
      undefined,
      EXPORT_TIMEOUT_MS,
    );
    // Open it on this machine (the demo Mac) so the model is on screen in Onshape straight away.
    // Hosted: no machine to open it on, so the open Forge page offers an "Open in Onshape" button.
    let opened = false;
    if (hosted()) {
      await api("POST", "/api/remote/action", { kind: "onshape", label: "Open in Onshape", url: r.url }).catch(() => {});
    } else try {
      const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      const child = spawn(cmd, [r.url], { detached: true, stdio: "ignore" });
      child.on("error", () => {}); // a missing opener must never crash the MCP server
      child.unref();
      opened = true;
    } catch {
      opened = false;
    }
    const n = r.shapes ?? 0;
    return {
      message: r.fallback
        ? `Sent the model to Onshape, but it didn't build automatically (${r.featureStatus}). The code is in the Feature Studio; open the Part Studio and add the Forge model feature.`
        : `Exported ${n} shape${n === 1 ? "" : "s"} to Onshape as real solids${opened ? " and opened it in your browser" : hosted() ? '. Click "Open in Onshape" on the Forge page' : ""}.`,
      url: r.url,
      fallback: !!r.fallback,
      opened,
      total_shapes: n,
    };
  },

  async weigh_model(a) {
    const r = await api<{ volume_cm3: number; weights_g: Record<string, number>; materials: Record<string, { label: string; density: number }>; pieces: Array<{ name: string; volume_cm3: number }> }>(
      "GET", "/api/model/mass", undefined, 20_000,
    );
    const aliases: Record<string, string> = { aluminium: "aluminum", al: "aluminum", alu: "aluminum", "stainless steel": "stainless", ti: "titanium", plastic: "pla" };
    const asked = (Array.isArray(a.materials) ? a.materials : str(a.material) ? [a.material] : ["aluminum", "steel"])
      .map((m) => String(m).toLowerCase().trim())
      .map((m) => aliases[m] ?? m);
    const unknown = asked.filter((m) => !(m in r.weights_g));
    if (unknown.length) throw new ToolError(`I don't have a density for ${unknown.join(", ")}. I know ${Object.keys(r.weights_g).join(", ")}.`);
    const fmt = (g: number) => (g >= 1000 ? `${round(g / 1000)} kg` : `${Math.round(g)} g`);
    const parts = asked.map((m) => `${r.materials[m]!.label}: ${fmt(r.weights_g[m]!)}`);
    return {
      message: `The model is ${r.volume_cm3} cm³ of material (holes subtracted). ${parts.join("; ")}.`,
      volume_cm3: r.volume_cm3,
      weights: Object.fromEntries(asked.map((m) => [m, { grams: r.weights_g[m], label: r.materials[m]!.label }])),
      pieces: r.pieces,
      total_shapes: r.pieces.length,
    };
  },

  async reset_scene(a) {
    if (SPOKEN_CONFIRM) {
      const scene = await getScene();
      await setPending("reset_scene", a);
      return {
        message: `Ready to clear the whole model (${scene.shapes.length} shape${scene.shapes.length === 1 ? "" : "s"}). This can't be undone. Ask the user to confirm, and call confirm_action only after they say yes.`,
        needs_confirmation: true,
        total_shapes: scene.shapes.length,
      };
    }
    return doReset();
  },
};


// ---------- build_part: a described object, decomposed by the Agent into pieces ----------

const MAX_PIECES = 16;

function parsePart(a: Args): { partName: string; pieces: Args[] } {
  const partName = str(a.name) ?? "the part";
  const raw = a.pieces;
  if (!Array.isArray(raw) || !raw.length) throw new ToolError("Give the part as a list of pieces (boxes, cylinders, holes…).");
  if (raw.length > MAX_PIECES) throw new ToolError(`That's ${raw.length} pieces; keep a part to ${MAX_PIECES} or fewer.`);
  const names = new Set<string>();
  const pieces = raw.map((p, i) => {
    if (!p || typeof p !== "object") throw new ToolError(`Piece ${i + 1} isn't an object.`);
    const piece = { ...(p as Args) };
    const isHole = piece.kind === "hole" || piece.type === "hole";
    piece.kind = isHole ? "hole" : "solid";
    piece.name = cleanName(piece.name) ?? `${partName} ${isHole ? "hole" : "piece"} ${i + 1}`;
    const key = String(piece.name).toLowerCase();
    if (names.has(key)) throw new ToolError(`Two pieces are called "${piece.name}"; give each piece its own name.`);
    names.add(key);
    if (isHole) {
      const r = num(piece.radius, "radius");
      if (r === undefined || r <= 0) throw new ToolError(`Hole "${piece.name}" needs a radius in mm.`);
    } else {
      buildDims(shapeType(piece.type), piece); // validate type and sizes now, before anything is built
    }
    return piece;
  });
  return { partName, pieces };
}

function describePiece(p: Args): string {
  if (p.kind === "hole") {
    const r = num(p.radius, "radius")!;
    return `${p.name}: ${round(r * 2)} mm hole${str(p.through) ? ` through ${p.through}` : ""}`;
  }
  const type = shapeType(p.type);
  const size = sizeText({ type, dims: buildDims(type, p) } as Shape);
  const where = str(p.on_top_of) ? ` on ${p.on_top_of}${str(p.align) && p.align !== "center" ? ` (${p.align})` : ""}` : "";
  return `${p.name}: ${type} ${size}${where}`;
}

async function doBuildPart(a: Args): Promise<Result> {
  const { partName, pieces } = parsePart(a);
  const created: Shape[] = [];
  try {
    for (const piece of pieces) {
      if (piece.kind === "hole") {
        const r = await handlers.cut_hole!(piece);
        created.push({ id: (r.shape as { id: string }).id } as Shape);
      } else {
        const { body } = await buildAddBody(piece);
        created.push(await api<Shape>("POST", "/api/shapes", body));
      }
    }
  } catch (err) {
    // Roll back so a half-built part never stays in the model.
    for (const s of created.reverse()) await api("DELETE", `/api/shapes/${encodeURIComponent(s.id)}`).catch(() => {});
    const why = err instanceof Error ? err.message : String(err);
    throw new ToolError(`Couldn't build ${partName}, so nothing was added: ${why}`);
  }
  let scene = await getScene();
  // A freshly built object names an untitled part ("design a phone stand" → "Phone stand").
  if (!scene.name && str(a.name)) {
    scene = await api<Scene>("PATCH", "/api/scene", { name: str(a.name)!.slice(0, 80) }).catch(() => scene);
  }
  const holes = pieces.filter((p) => p.kind === "hole").length;
  return {
    message: `Built ${partName}: ${pieces.length - holes} solid piece${pieces.length - holes === 1 ? "" : "s"}${holes ? ` and ${holes} hole${holes === 1 ? "" : "s"}` : ""}. The model has ${scene.shapes.length} shapes.`,
    part: partName,
    pieces: pieces.map((p) => String(p.name)),
    built_ids: created.map((s) => s.id),
    total_shapes: scene.shapes.length,
  };
}

// ---------- spoken confirmation ----------
// VoiceOS only shows manifest confirmation cards for apps installed from a folder. When Forge runs as a
// custom MCP server those cards don't exist, so add_shape and reset_scene return a preview instead and
// wait for confirm_action. Installed from a folder, the manifest passes --no-spoken-confirm and the
// cards do the confirming.

const SPOKEN_CONFIRM = !process.argv.includes("--no-spoken-confirm");
const PENDING_TTL_MS = 2 * 60 * 1000;
type PendingTool = "add_shape" | "reset_scene" | "build_part";
let pending: { tool: PendingTool; args: Args; expires: number } | null = null;

async function setPending(tool: PendingTool, args: Args) {
  pending = { tool, args: { ...args }, expires: Date.now() + PENDING_TTL_MS };
  if (hosted()) await api("PUT", "/api/remote/pending", pending);
}

/** The add / build / clear waiting for "yes" (cleared once taken), or null. */
async function takePending(): Promise<{ tool: PendingTool; args: Args; expires: number } | null> {
  let p = pending;
  if (hosted()) {
    p = (await api<{ pending: typeof pending }>("GET", "/api/remote/pending")).pending;
    await api("DELETE", "/api/remote/pending");
  }
  pending = null;
  return p && p.expires >= Date.now() ? p : null;
}

/** Validates add_shape arguments and builds the API body (throws ToolError on bad input). */
async function buildAddBody(a: Args): Promise<{ body: Record<string, unknown> & { type: ShapeType; dims: Dims }; where: string }> {
  const type = shapeType(a.type);
  const dims = buildDims(type, a);
  const body: Record<string, unknown> & { type: ShapeType; dims: Dims } = { type, dims };
  const name = cleanName(a.name);
  if (name) body.name = name;
  const color = str(a.color);
  if (color) body.color = color;

  let where = "sitting on the grid at the centre";
  if (str(a.on_top_of)) {
    const scene = await getScene();
    const target = resolveShape(scene, a.on_top_of);
    const placed = placeOnTop(target, type, dims, a);
    body.position = placed.pos;
    where = placed.where;
  } else {
    const px = num(a.pos_x, "pos_x"), py = num(a.pos_y, "pos_y"), pz = num(a.pos_z, "pos_z");
    const ox = num(a.offset_x, "offset_x") ?? 0, oz = num(a.offset_z, "offset_z") ?? 0;
    if (px !== undefined || py !== undefined || pz !== undefined || ox || oz) {
      body.position = [round((px ?? 0) + ox), round(py ?? shapeHeightOf(type, dims) / 2), round((pz ?? 0) + oz)];
      where = `with its centre at (${(body.position as number[]).join(", ")}) mm`;
    }
  }
  return { body, where };
}

// ---------- stacking ----------

const ALIGNS = ["center", "left", "right", "front", "back"] as const;
type Align = (typeof ALIGNS)[number];

/**
 * Position for a new shape resting on top of `target`: its bottom on the target's top face, centred on the
 * target unless `align` puts it flush with an edge (left = -X, right = +X, back = -Z, front = +Z).
 * offset_x / offset_z then shift it; pos_x / pos_z override absolutely. Rotations are ignored.
 */
function placeOnTop(target: Shape, type: ShapeType, dims: Dims, a: Args): { pos: Vec3; where: string } {
  const t = halfExtents(target);
  const n = halfExtents({ type, dims } as Shape);
  const raw = (str(a.align)?.toLowerCase() ?? "center").replace("centre", "center");
  if (!ALIGNS.includes(raw as Align)) throw new ToolError("Align must be center, left, right, front or back.");
  const align = raw as Align;

  let x = target.position[0];
  let z = target.position[2];
  if (align === "left") x = target.position[0] - t[0] + n[0];
  if (align === "right") x = target.position[0] + t[0] - n[0];
  if (align === "back") z = target.position[2] - t[2] + n[2];
  if (align === "front") z = target.position[2] + t[2] - n[2];
  const ox = num(a.offset_x, "offset_x") ?? 0;
  const oz = num(a.offset_z, "offset_z") ?? 0;
  x += ox;
  z += oz;
  const px = num(a.pos_x, "pos_x");
  const pz = num(a.pos_z, "pos_z");
  if (px !== undefined) x = px;
  if (pz !== undefined) z = pz;
  const y = target.position[1] + t[1] + n[1];

  let where = `on top of ${target.name}`;
  if (align !== "center") where += `, flush with its ${align} edge`;
  if (ox || oz) where += `, shifted ${[ox ? `${round(ox)} mm in X` : "", oz ? `${round(oz)} mm in Z` : ""].filter(Boolean).join(" and ")}`;
  return { pos: [round(x), round(y), round(z)], where };
}

function describeAddBody(body: { type: ShapeType; dims: Dims; name?: unknown }, where: string): string {
  const fake = { type: body.type, dims: body.dims } as Shape;
  return `a ${body.type} ${sizeText(fake)}${body.name ? ` called ${body.name}` : ""}, ${where}`;
}

async function doAddShape(body: Record<string, unknown>): Promise<Result> {
  const shape = await api<Shape>("POST", "/api/shapes", body);
  const scene = await getScene();
  return {
    message: `Added ${shape.name}, a ${shape.type} ${sizeText(shape)}. The model has ${scene.shapes.length} shape${scene.shapes.length === 1 ? "" : "s"}.`,
    shape: summarise(shape),
    total_shapes: scene.shapes.length,
  };
}

async function doReset(): Promise<Result> {
  await api("POST", "/api/reset");
  return { message: "Cleared the model.", total_shapes: 0 };
}

// ---------- MCP server ----------

type ManifestTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export const tools = (manifest.tools as ManifestTool[]).map(({ name, title, description, inputSchema, annotations }) => ({
  name,
  title,
  description,
  inputSchema,
  ...(annotations ? { annotations } : {}),
}));

export async function callTool(name: string, args: Args = {}) {
  const handler = handlers[name];
  if (!handler) return { content: [{ type: "text" as const, text: `Unknown tool ${name}` }], isError: true };
  try {
    const result = await handler(args);
    // VoiceOS lifts _voiceos_glance out of the JSON text and shows it as the result card.
    return { content: [{ type: "text" as const, text: JSON.stringify({ ...result, ...cardFor(name, result) }) }] };
  } catch (err) {
    const message = err instanceof ToolError ? err.message : `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: message }) }], isError: true };
  }
}

export const toolNames = Object.keys(handlers);

if (import.meta.main) {
  const server = new Server({ name: "forge", version: manifest.version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => callTool(req.params.name, req.params.arguments ?? {}));
  await server.connect(new StdioServerTransport());
}
