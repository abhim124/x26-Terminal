// Pure Three.js geometry builders for Forge. No React in here.
// Contract: see CLAUDE.md. 1 Three.js unit = 1 mm, Y up, position = shape centre,
// rotation in degrees (Euler order "XYZ").

import * as THREE from "three";

export type ShapeType = "box" | "cylinder" | "sphere" | "cone" | "pyramid";

export type BoxDims = { x: number; y: number; z: number };
export type CylinderDims = { radius: number; height: number };
export type ConeDims = { radius: number; height: number };
export type SphereDims = { radius: number };
/** Rectangular base x by z, height y, apex up. */
export type PyramidDims = { x: number; y: number; z: number };
export type ShapeDims = BoxDims | CylinderDims | ConeDims | SphereDims | PyramidDims;

export type Vec3 = [number, number, number];

export type Shape = {
  id: string;
  name: string;
  type: ShapeType;
  dims: ShapeDims;
  position: Vec3;
  rotation: Vec3;
  color: string;
  op: "add" | "subtract";
};

/** `name`: the part name ("Untitled part" when missing). */
export type Scene = { name?: string; shapes: Shape[] };

export const TEST_SCENE: Scene = {
  shapes: [
    {
      id: "demo-1",
      name: "Base plate",
      type: "box",
      dims: { x: 120, y: 20, z: 80 },
      position: [0, 10, 0],
      rotation: [0, 0, 0],
      color: "#9ca3af",
      op: "add",
    },
    {
      id: "demo-2",
      name: "Post",
      type: "cylinder",
      dims: { radius: 25, height: 80 },
      position: [-150, 40, 0],
      rotation: [0, 0, 0],
      color: "#9ca3af",
      op: "add",
    },
    {
      id: "demo-3",
      name: "Ball",
      type: "sphere",
      dims: { radius: 30 },
      position: [150, 30, 0],
      rotation: [0, 0, 0],
      color: "#9ca3af",
      op: "add",
    },
    {
      id: "demo-4",
      name: "Nose cone",
      type: "cone",
      dims: { radius: 30, height: 70 },
      position: [0, 35, -150],
      rotation: [0, 0, 0],
      color: "#9ca3af",
      op: "add",
    },
    {
      id: "demo-5",
      name: "Mounting hole",
      type: "cylinder",
      dims: { radius: 12, height: 40 },
      position: [35, 10, 0],
      rotation: [0, 0, 0],
      color: "#ef4444",
      op: "subtract",
    },
  ],
};

const MIN_DIM = 1;
const FALLBACK_DIM = 10;
const SEGMENTS = 48;

/** Positive finite number, or the fallback (clamped to at least MIN_DIM). */
function safeDim(value: unknown, fallback = FALLBACK_DIM): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_DIM, n);
}

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Sanitise a possibly-bad [x, y, z] payload into three finite numbers. */
export function toVec3(value: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (!Array.isArray(value)) return [...fallback];
  return [
    finiteOr(value[0], fallback[0]),
    finiteOr(value[1], fallback[1]),
    finiteOr(value[2], fallback[2]),
  ];
}

/** Degrees → radians for an "XYZ" Euler. Non-finite entries become 0. */
export function degToRadEuler(rotation: [number, number, number]): [number, number, number] {
  const [x, y, z] = toVec3(rotation);
  return [
    THREE.MathUtils.degToRad(x),
    THREE.MathUtils.degToRad(y),
    THREE.MathUtils.degToRad(z),
  ];
}

const fmt = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : "?";
};

/** Human dimension readout in mm, e.g. "100 × 20 × 60", "Ø50 × 80", "Ø60". */
export function formatDims(shape: Shape): string {
  const d = (shape?.dims ?? {}) as Partial<Record<"x" | "y" | "z" | "radius" | "height", unknown>>;
  const dia = (r: unknown) => {
    const n = typeof r === "number" ? r : Number(r);
    return Number.isFinite(n) ? `Ø${fmt(n * 2)}` : "Ø?";
  };
  switch (shape?.type) {
    case "cylinder":
    case "cone":
      return `${dia(d.radius)} × ${fmt(d.height)}`;
    case "sphere":
      return dia(d.radius);
    case "box":
    default:
      return `${fmt(d.x)} × ${fmt(d.y)} × ${fmt(d.z)}`;
  }
}

/** Radius of the shape's bounding sphere around its centre (mm). Rotation-independent. */
export function boundingRadius(shape: Shape): number {
  const d = (shape?.dims ?? {}) as Partial<Record<"x" | "y" | "z" | "radius" | "height", unknown>>;
  switch (shape?.type) {
    case "cylinder":
    case "cone": {
      const r = safeDim(d.radius);
      const h = safeDim(d.height);
      return Math.hypot(r, h / 2);
    }
    case "sphere":
      return safeDim(d.radius);
    case "box":
    default:
      return Math.hypot(safeDim(d.x), safeDim(d.y), safeDim(d.z)) / 2;
  }
}

export const SHAPE_TYPE_LABEL: Record<ShapeType, string> = {
  box: "Box",
  cylinder: "Cylinder",
  sphere: "Sphere",
  cone: "Cone",
  pyramid: "Pyramid",
};

/** Build the Three.js geometry for one shape. Never throws on bad dims. */
export function createShapeGeometry(shape: Shape): THREE.BufferGeometry {
  // Read dims loosely: payloads come from the API and may be missing fields.
  const d = (shape?.dims ?? {}) as Partial<Record<"x" | "y" | "z" | "radius" | "height", unknown>>;

  switch (shape?.type) {
    case "cylinder": {
      const r = safeDim(d.radius);
      return new THREE.CylinderGeometry(r, r, safeDim(d.height), SEGMENTS);
    }
    case "cone":
      return new THREE.ConeGeometry(safeDim(d.radius), safeDim(d.height), SEGMENTS);
    case "sphere":
      return new THREE.SphereGeometry(safeDim(d.radius), SEGMENTS, 32);
    case "pyramid": {
      // A 4-sided cone is a square pyramid rotated 45°; turn it square-on, then stretch to x by z.
      // Radius √½ with 4 segments gives a unit-side base; height 1 spans -0.5..0.5 like the other shapes.
      const g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4, 1);
      g.rotateY(Math.PI / 4);
      g.scale(safeDim(d.x), safeDim(d.y), safeDim(d.z));
      g.computeVertexNormals();
      return g;
    }
    case "box":
    default:
      return new THREE.BoxGeometry(safeDim(d.x), safeDim(d.y), safeDim(d.z));
  }
}
