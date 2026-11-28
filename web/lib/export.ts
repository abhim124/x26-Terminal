// Scene → FeatureScript (Onshape) and Scene → STL. Pure functions, safe on server and client.
//
// Onshape export strategy: instead of a mesh, we generate a tiny FeatureScript custom feature that
// rebuilds every shape as a real solid (fCuboid / fCylinder / fCone / opSphere), places it with
// opTransform, cuts every `op: "subtract"` shape out of the `add` shapes with opBoolean, and names
// each part after the shape. The /api/export/onshape route uploads it to a new Onshape document.
//
// Axes: Forge is Y-up (Three.js), Onshape is Z-up. A +90° rotation about X maps
// Forge (x, y, z) → Onshape (x, -z, y). Units: millimetres, rotations in degrees (Euler XYZ).

import { boundingRadius, toVec3, type Scene, type Shape } from "@/lib/geometry";

/** FeatureScript identifier of the generated custom feature. */
export const FEATURE_NAME = "forgeModel";

/** Used only if Onshape doesn't give us a header from a fresh Feature Studio. */
export const FALLBACK_HEADER = `FeatureScript 2581;\nimport(path : "onshape/std/common.fs", version : "2581.0");\n`;

const n = (v: number) => {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? "0" : String(r);
};
const mm = (x: number, y: number, z: number) => `vector(${n(x)}, ${n(y)}, ${n(z)}) * millimeter`;
const len = (v: number) => `${n(v)} * millimeter`;
const fsString = (s: string) => JSON.stringify(s); // FeatureScript string literals use the same escapes

function dimsOf(shape: Shape) {
  const d = (shape.dims ?? {}) as Partial<Record<"x" | "y" | "z" | "radius" | "height", unknown>>;
  const pos = (v: unknown, fallback = 10) => {
    const x = typeof v === "number" ? v : Number(v);
    return Number.isFinite(x) && x > 0 ? x : fallback;
  };
  return { x: pos(d.x), y: pos(d.y), z: pos(d.z), r: pos(d.radius), h: pos(d.height) };
}

/** FeatureScript call that creates the shape centred at the origin, in Forge (Y-up) local axes. */
function primitive(shape: Shape, fid: string): string {
  const { x, y, z, r, h } = dimsOf(shape);
  switch (shape.type) {
    case "cylinder":
      return `fCylinder(context, ${fid}, { "bottomCenter" : ${mm(0, -h / 2, 0)}, "topCenter" : ${mm(0, h / 2, 0)}, "radius" : ${len(r)} });`;
    case "cone":
      // Three.js ConeGeometry: base at -h/2, apex at +h/2. fCone: bottomRadius 0 = pointed end.
      return `fCone(context, ${fid}, { "bottomCenter" : ${mm(0, h / 2, 0)}, "bottomRadius" : 0 * millimeter, "topCenter" : ${mm(0, -h / 2, 0)}, "topRadius" : ${len(r)} });`;
    case "sphere":
      return `opSphere(context, ${fid}, { "center" : ${mm(0, 0, 0)}, "radius" : ${len(r)} });`;
    case "pyramid": {
      // No pyramid primitive in Onshape: loft from an x-by-z rectangle on the base plane (y = -h/2)
      // to an apex point (0, +h/2, 0), then delete the helper sketch and point.
      const sub = (suffix: string) => fid.replace(/"$/, `${suffix}"`);
      return [
        `{ var sk = newSketchOnPlane(context, ${sub("sk")}, { "sketchPlane" : plane(${mm(0, -y / 2, 0)}, vector(0, 1, 0), vector(1, 0, 0)) });`,
        `skRectangle(sk, "base", { "firstCorner" : vector(${n(-x / 2)}, ${n(-z / 2)}) * millimeter, "secondCorner" : vector(${n(x / 2)}, ${n(z / 2)}) * millimeter });`,
        `skSolve(sk);`,
        `opPoint(context, ${sub("pt")}, { "point" : ${mm(0, y / 2, 0)} });`,
        `opLoft(context, ${fid}, { "profileSubqueries" : [qSketchRegion(${sub("sk")}), qCreatedBy(${sub("pt")}, EntityType.VERTEX)], "bodyType" : ToolBodyType.SOLID });`,
        `opDeleteBodies(context, ${sub("cleanup")}, { "entities" : qUnion([qCreatedBy(${sub("sk")}), qCreatedBy(${sub("pt")})]) }); }`,
      ].join(" ");
    }
    case "box":
    default:
      return `fCuboid(context, ${fid}, { "corner1" : ${mm(-x / 2, -y / 2, -z / 2)}, "corner2" : ${mm(x / 2, y / 2, z / 2)} });`;
  }
}

/**
 * Transform from Forge-local to Onshape world, as a FeatureScript expression.
 * `b * a` applies a first, so read right to left: rotate Z, Y, X (Three.js "XYZ" Euler),
 * then swap Y-up → Z-up, then move to the shape's position.
 */
function placement(shape: Shape): string {
  const [px, py, pz] = toVec3(shape.position);
  const [rx, ry, rz] = toVec3(shape.rotation);
  const parts = [`transform(${mm(px, -pz, py)})`, `rotationAround(X_AXIS, 90 * degree)`];
  if (rx) parts.push(`rotationAround(X_AXIS, ${n(rx)} * degree)`);
  if (ry) parts.push(`rotationAround(Y_AXIS, ${n(ry)} * degree)`);
  if (rz) parts.push(`rotationAround(Z_AXIS, ${n(rz)} * degree)`);
  return parts.join(" * ");
}

/**
 * The full FeatureScript source for a scene. `header` should be the contents of a fresh Feature Studio
 * (its "FeatureScript NNNN;" + std import), so the version always matches the user's Onshape.
 */
export function sceneToFeatureScript(scene: Scene, header: string = FALLBACK_HEADER): string {
  const shapes = (scene?.shapes ?? []).filter((s) => s && typeof s === "object");
  const adds: string[] = [];
  const subs: string[] = [];
  const body: string[] = [];

  shapes.forEach((shape, i) => {
    const fid = `id + "b${i}"`;
    const isHole = shape.op === "subtract";
    const label = `${shape.id ?? `#${i}`} ${shape.name ?? ""} (${shape.type}${isHole ? ", hole" : ""})`.replace(/\*\//g, "");
    body.push(`        // ${label}`);
    body.push(`        ${primitive(shape, fid)}`);
    body.push(
      `        opTransform(context, id + "t${i}", { "bodies" : qCreatedBy(${fid}, EntityType.BODY), "transform" : ${placement(shape)} });`,
    );
    if (isHole) {
      subs.push(`qCreatedBy(${fid}, EntityType.BODY)`);
    } else {
      adds.push(`qCreatedBy(${fid}, EntityType.BODY)`);
      if (shape.name) {
        body.push(
          `        try silent { setProperty(context, { "entities" : qCreatedBy(${fid}, EntityType.BODY), "propertyType" : PropertyType.NAME, "value" : ${fsString(String(shape.name).slice(0, 80))} }); }`,
        );
      }
    }
    body.push("");
  });

  if (subs.length && adds.length) {
    body.push(`        // Cut each hole out of every solid it overlaps (one at a time, so a hole that misses can't block the rest)`);
    subs.forEach((tool, k) => {
      body.push(
        `        try silent { opBoolean(context, id + "cut${k}", { "tools" : ${tool}, "targets" : qUnion([${adds.join(", ")}]), "operationType" : BooleanOperationType.SUBTRACTION }); }`,
      );
    });
  }
  if (subs.length) {
    body.push(`        // Remove any hole body that didn't cut anything`);
    body.push(`        try silent { opDeleteBodies(context, id + "cleanup", { "entities" : qUnion([${subs.join(", ")}]) }); }`);
  }

  const head = header.trim() ? header.trimEnd() + "\n" : FALLBACK_HEADER;
  return `${head}
// Generated by Forge from ${shapes.length} shape${shapes.length === 1 ? "" : "s"}. Units: mm. Forge is Y-up; Onshape is Z-up.
annotation { "Feature Type Name" : "Forge model" }
export const ${FEATURE_NAME} = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
    }
    {
        const X_AXIS = line(vector(0, 0, 0) * meter, vector(1, 0, 0));
        const Y_AXIS = line(vector(0, 0, 0) * meter, vector(0, 1, 0));
        const Z_AXIS = line(vector(0, 0, 0) * meter, vector(0, 0, 1));

${body.join("\n")}
    });
`;
}

/** Rough overall size in mm (for messages): the largest bounding diameter among solids. */
export function approxSize(scene: Scene): number {
  const solids = (scene?.shapes ?? []).filter((s) => s.op !== "subtract");
  return solids.length ? Math.max(...solids.map((s) => boundingRadius(s) * 2)) : 0;
}
