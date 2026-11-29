import { getServerSupabase } from "@/lib/supabase";

// Scene format and rules: see CLAUDE.md. Server-only (uses the secret key).

export type ShapeType = "box" | "cylinder" | "sphere" | "cone" | "pyramid";
export type ShapeOp = "add" | "subtract";
export type Vec3 = [number, number, number];

export type BoxDims = { x: number; y: number; z: number };
export type RoundDims = { radius: number; height: number };
export type SphereDims = { radius: number };
export type Dims = BoxDims | RoundDims | SphereDims;

export type Shape = {
  id: string;
  name: string;
  type: ShapeType;
  dims: Dims;
  position: Vec3;
  rotation: Vec3;
  color: string;
  op: ShapeOp;
};

/** `name` is the part's name (optional; "Untitled part" when missing). It names the Onshape document and print files. */
export type Scene = { name?: string; shapes: Shape[] };

export class ValidationError extends Error {}
export class NotFoundError extends Error {}

// Row 1 is the shared scene (Vercel). A local test server can use its own row so it never touches the
// live demo: set NEXT_PUBLIC_FORGE_SCENE_ROW=3 in web/.env.local.
const SCENE_ROW_ID = Number(process.env.NEXT_PUBLIC_FORGE_SCENE_ROW) || 1;
const SHAPE_TYPES: ShapeType[] = ["box", "cylinder", "sphere", "cone", "pyramid"];
const OPS: ShapeOp[] = ["add", "subtract"];
const DEFAULT_COLOR = "#9ca3af";
const DIM_KEYS: Record<ShapeType, string[]> = {
  box: ["x", "y", "z"],
  cylinder: ["radius", "height"],
  cone: ["radius", "height"],
  sphere: ["radius"],
  pyramid: ["x", "y", "z"],
};

// ---------- persistence ----------

export async function getScene(): Promise<Scene> {
  const { data, error } = await getServerSupabase()
    .from("scene")
    .select("data")
    .eq("id", SCENE_ROW_ID)
    .maybeSingle();
  if (error) throw new Error(`Failed to load scene: ${error.message}`);
  const scene = data?.data as Scene | undefined;
  const name = typeof scene?.name === "string" && scene.name.trim() ? scene.name.trim() : undefined;
  return { ...(name ? { name } : {}), shapes: Array.isArray(scene?.shapes) ? scene.shapes : [] };
}

export async function saveScene(scene: Scene): Promise<Scene> {
  const { error } = await getServerSupabase()
    .from("scene")
    .upsert({ id: SCENE_ROW_ID, data: scene });
  if (error) throw new Error(`Failed to save scene: ${error.message}`);
  return scene;
}

// ---------- validation ----------

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseVec3(value: unknown, field: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(isFiniteNumber)) {
    throw new ValidationError(`${field} must be an array of 3 numbers`);
  }
  return [value[0], value[1], value[2]];
}

function parseType(value: unknown): ShapeType {
  if (!SHAPE_TYPES.includes(value as ShapeType)) {
    throw new ValidationError(`type must be one of ${SHAPE_TYPES.join(", ")}`);
  }
  return value as ShapeType;
}

function parseOp(value: unknown): ShapeOp {
  if (!OPS.includes(value as ShapeOp)) {
    throw new ValidationError(`op must be one of ${OPS.join(", ")}`);
  }
  return value as ShapeOp;
}

function parseDims(type: ShapeType, value: unknown): Dims {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`dims must be an object with ${DIM_KEYS[type].join(", ")}`);
  }
  const src = value as Record<string, unknown>;
  const dims: Record<string, number> = {};
  for (const key of DIM_KEYS[type]) {
    const n = src[key];
    if (!isFiniteNumber(n) || n <= 0) {
      throw new ValidationError(`dims.${key} must be a positive number (mm) for a ${type}`);
    }
    dims[key] = n;
  }
  return dims as Dims;
}

function parseName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError("name must be a non-empty string");
  }
  return value.trim().slice(0, 80);
}

function parseColor(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError("color must be a CSS colour string, e.g. #9ca3af");
  }
  return value.trim();
}

/** Height of the shape along Y, used to rest a new shape on the grid by default. */
export function shapeHeight(type: ShapeType, dims: Dims): number {
  if (type === "box" || type === "pyramid") return (dims as BoxDims).y;
  if (type === "sphere") return (dims as SphereDims).radius * 2;
  return (dims as RoundDims).height;
}

function defaultName(type: ShapeType, shapes: Shape[]): string {
  const label = type[0].toUpperCase() + type.slice(1);
  const count = shapes.filter((s) => s.type === type).length + 1;
  return `${label} ${count}`;
}

function nextId(shapes: Shape[]): string {
  const max = shapes.reduce((m, s) => {
    const n = Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0);
    return n > m ? n : m;
  }, 0);
  return `s${max + 1}`;
}

// ---------- operations ----------

/**
 * Add a shape. Body is a shape without `id`.
 * Required: type, dims. Defaults: name ("Box 1"…), position (resting on the grid at the origin),
 * rotation [0,0,0], color #9ca3af, op "add".
 */
export async function addShape(input: unknown): Promise<Shape> {
  if (!input || typeof input !== "object") throw new ValidationError("Body must be a JSON object");
  const body = input as Record<string, unknown>;
  const scene = await getScene();

  const type = parseType(body.type);
  const dims = parseDims(type, body.dims);
  const shape: Shape = {
    id: nextId(scene.shapes),
    name: body.name === undefined ? defaultName(type, scene.shapes) : parseName(body.name),
    type,
    dims,
    position:
      body.position === undefined ? [0, shapeHeight(type, dims) / 2, 0] : parseVec3(body.position, "position"),
    rotation: body.rotation === undefined ? [0, 0, 0] : parseVec3(body.rotation, "rotation"),
    color: body.color === undefined ? DEFAULT_COLOR : parseColor(body.color),
    op: body.op === undefined ? "add" : parseOp(body.op),
  };

  scene.shapes.push(shape);
  await saveScene(scene);
  return shape;
}

/** Update any of name, dims, position, rotation, color, op. `dims` is replaced as a whole. */
export async function updateShape(id: string, input: unknown): Promise<Shape> {
  if (!input || typeof input !== "object") throw new ValidationError("Body must be a JSON object");
  const body = input as Record<string, unknown>;
  const scene = await getScene();
  const index = scene.shapes.findIndex((s) => s.id === id);
  if (index === -1) throw new NotFoundError(`No shape with id ${id}`);

  const current = scene.shapes[index];
  const updated: Shape = { ...current };
  if (body.name !== undefined) updated.name = parseName(body.name);
  if (body.dims !== undefined) updated.dims = parseDims(current.type, body.dims);
  if (body.position !== undefined) updated.position = parseVec3(body.position, "position");
  if (body.rotation !== undefined) updated.rotation = parseVec3(body.rotation, "rotation");
  if (body.color !== undefined) updated.color = parseColor(body.color);
  if (body.op !== undefined) updated.op = parseOp(body.op);

  scene.shapes[index] = updated;
  await saveScene(scene);
  return updated;
}

export async function deleteShape(id: string): Promise<void> {
  const scene = await getScene();
  const next = scene.shapes.filter((s) => s.id !== id);
  if (next.length === scene.shapes.length) throw new NotFoundError(`No shape with id ${id}`);
  await saveScene({ ...scene, shapes: next });
}

/** Remove and return the last shape, or null if the scene is empty. */
export async function popShape(): Promise<Shape | null> {
  const scene = await getScene();
  const removed = scene.shapes.pop() ?? null;
  if (removed) await saveScene(scene);
  return removed;
}

export async function resetScene(): Promise<Scene> {
  return saveScene({ shapes: [] }); // starting over also clears the part name
}

export const MAX_PART_NAME = 80;

/** Rename the part. An empty name clears it (back to "Untitled part"). */
export async function renameScene(input: unknown): Promise<Scene> {
  if (input !== null && input !== undefined && typeof input !== "string") throw new ValidationError("name must be a string");
  const name = String(input ?? "").replace(/\s+/g, " ").trim();
  if (name.length > MAX_PART_NAME) throw new ValidationError(`name must be at most ${MAX_PART_NAME} characters`);
  const scene = await getScene();
  const next: Scene = name ? { name, shapes: scene.shapes } : { shapes: scene.shapes };
  return saveScene(next);
}

/** The part name as a safe file name stem ("Headphone stand" → "Headphone-stand"). */
export function partFileStem(scene: Scene, fallback = "forge-model"): string {
  const stem = (scene.name ?? "").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60);
  return stem || fallback;
}
