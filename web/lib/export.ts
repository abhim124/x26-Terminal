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
const fsString = (s: string) => JSON.stringify(s); // FeatureScript string literals use the same escapes

function dimsOf(shape: Shape) {
  const d = (shape.dims ?? {}) as Partial<Record<"x" | "y" | "z" | "radius" | "height", unknown>>;
  const pos = (v: unknown, fallback = 10) => {
    const x = typeof v === "number" ? v : Number(v);
    return Number.isFinite(x) && x > 0 ? x : fallback;
  };
  return { x: pos(d.x), y: pos(d.y), z: pos(d.z), r: pos(d.radius), h: pos(d.height) };
}

// ---------- Parametric feature ----------
// Every shape becomes a set of feature parameters (editable in Onshape's "Forge model" dialog):
//   pN_on (Include), pN_x/y/z or pN_r/h (size, Forge-local axes), pN_px/py/pz (position, ONSHAPE axes).
// The feature writes the final values to the context variable "forge" so Forge can read edits back
// (Onshape → Forge sync, see lib/onshape-sync.ts).

/** Values for one shape as they appear in Onshape (mm). Position is in Onshape (Z-up) axes. */
export type OnshapePartValues = {
  on: boolean;
  x?: number;
  y?: number;
  z?: number;
  r?: number;
  h?: number;
  px: number;
  py: number;
  pz: number;
};

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Forge shape → the parameter values we put in Onshape. */
export function partValues(shape: Shape): OnshapePartValues {
  const { x, y, z, r, h } = dimsOf(shape);
  const [px, py, pz] = toVec3(shape.position);
  const pos = { px: round6(px), py: round6(-pz), pz: round6(py) }; // Forge (x, y, z) → Onshape (x, -z, y)
  if (shape.type === "sphere") return { on: true, r, ...pos };
  if (shape.type === "cylinder" || shape.type === "cone") return { on: true, r, h, ...pos };
  return { on: true, x, y, z, ...pos };
}

/** Onshape position (Z-up) → Forge position (Y-up). */
export function forgePosition(v: Pick<OnshapePartValues, "px" | "py" | "pz">): [number, number, number] {
  return [round6(v.px), round6(v.pz), round6(-v.py)];
}

type ParamDef = { key: keyof OnshapePartValues; label: string; kind: "bool" | "size" | "pos" };

function paramDefs(shape: Shape): ParamDef[] {
  const size: ParamDef[] =
    shape.type === "sphere"
      ? [{ key: "r", label: "radius", kind: "size" }]
      : shape.type === "cylinder" || shape.type === "cone"
        ? [
            { key: "r", label: "radius", kind: "size" },
            { key: "h", label: "height", kind: "size" },
          ]
        : [
            { key: "x", label: "width", kind: "size" },
            { key: "y", label: "height", kind: "size" },
            { key: "z", label: "depth", kind: "size" },
          ];
  return [
    { key: "on", label: "include", kind: "bool" },
    ...size,
    { key: "px", label: "position X", kind: "pos" },
    { key: "py", label: "position Y", kind: "pos" },
    { key: "pz", label: "position Z", kind: "pos" },
  ];
}

const pid = (i: number, key: string) => `p${i}_${key}`;
const label = (shape: Shape, i: number) =>
  String(shape.name || `${shape.type} ${i + 1}`)
    .replace(/["\\]/g, "")
    .slice(0, 40);

/** Feature parameters for the "add feature" API call (explicit values = the current Forge model). */
export function featureParameters(scene: Scene) {
  const params: unknown[] = [];
  (scene?.shapes ?? []).forEach((shape, i) => {
    const v = partValues(shape);
    for (const d of paramDefs(shape)) {
      if (d.kind === "bool") {
        params.push({ btType: "BTMParameterBoolean-144", parameterId: pid(i, d.key), value: true });
      } else {
        params.push({ btType: "BTMParameterQuantity-147", parameterId: pid(i, d.key), expression: `${n(v[d.key] as number)} mm`, isInteger: false, value: 0, units: "" });
      }
    }
  });
  return params;
}

/** The values we sent, keyed by Forge shape id (the "last known Onshape state" for 3-way merges). */
export function partSnapshot(scene: Scene): Record<string, OnshapePartValues> {
  const out: Record<string, OnshapePartValues> = {};
  for (const shape of scene?.shapes ?? []) out[shape.id] = partValues(shape);
  return out;
}

const P = (i: number, key: string) => `definition.${pid(i, key)}`;
const vec = (a: string, b: string, c: string) => `vector(${a}, ${b}, ${c})`;
const ZERO = "0 * meter";

/** Primitive in Forge-local (Y-up) axes, sized from the feature's parameters. */
function primitiveParam(shape: Shape, i: number, fid: string): string {
  switch (shape.type) {
    case "cylinder":
      return `fCylinder(context, ${fid}, { "bottomCenter" : ${vec(ZERO, `-${P(i, "h")} / 2`, ZERO)}, "topCenter" : ${vec(ZERO, `${P(i, "h")} / 2`, ZERO)}, "radius" : ${P(i, "r")} });`;
    case "cone":
      return `fCone(context, ${fid}, { "bottomCenter" : ${vec(ZERO, `${P(i, "h")} / 2`, ZERO)}, "bottomRadius" : 0 * millimeter, "topCenter" : ${vec(ZERO, `-${P(i, "h")} / 2`, ZERO)}, "topRadius" : ${P(i, "r")} });`;
    case "sphere":
      return `opSphere(context, ${fid}, { "center" : ${vec(ZERO, ZERO, ZERO)}, "radius" : ${P(i, "r")} });`;
    case "pyramid": {
      // No pyramid primitive in Onshape: loft from an x-by-z rectangle on the base plane (y = -h/2)
      // to an apex point (0, +h/2, 0), then delete the helper sketch and point. Sized from parameters.
      const sub = (suffix: string) => fid.replace(/"$/, `${suffix}"`);
      return [
        `{ var sk = newSketchOnPlane(context, ${sub("sk")}, { "sketchPlane" : plane(${vec(ZERO, `-${P(i, "y")} / 2`, ZERO)}, vector(0, 1, 0), vector(1, 0, 0)) });`,
        `skRectangle(sk, "base", { "firstCorner" : vector(-${P(i, "x")} / 2, -${P(i, "z")} / 2), "secondCorner" : vector(${P(i, "x")} / 2, ${P(i, "z")} / 2) });`,
        `skSolve(sk);`,
        `opPoint(context, ${sub("pt")}, { "point" : ${vec(ZERO, `${P(i, "y")} / 2`, ZERO)} });`,
        `opLoft(context, ${fid}, { "profileSubqueries" : [qSketchRegion(${sub("sk")}), qCreatedBy(${sub("pt")}, EntityType.VERTEX)], "bodyType" : ToolBodyType.SOLID });`,
        `opDeleteBodies(context, ${sub("cleanup")}, { "entities" : qUnion([qCreatedBy(${sub("sk")}), qCreatedBy(${sub("pt")})]) }); }`,
      ].join(" ");
    }
    case "box":
    default:
      return `fCuboid(context, ${fid}, { "corner1" : ${vec(`-${P(i, "x")} / 2`, `-${P(i, "y")} / 2`, `-${P(i, "z")} / 2`)}, "corner2" : ${vec(`${P(i, "x")} / 2`, `${P(i, "y")} / 2`, `${P(i, "z")} / 2`)} });`;
  }
}

/** Position from parameters (already Onshape axes), then the fixed rotation from Forge. */
function placementParam(shape: Shape, i: number): string {
  const [rx, ry, rz] = toVec3(shape.rotation);
  const parts = [`transform(${vec(P(i, "px"), P(i, "py"), P(i, "pz"))})`, `rotationAround(X_AXIS, 90 * degree)`];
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
  const pre: string[] = [];
  const body: string[] = [];
  const out: string[] = [];
  const adds: string[] = [];
  const subs: string[] = [];
  const tags: string[] = [];

  shapes.forEach((shape, i) => {
    const v = partValues(shape);
    const name = label(shape, i);
    for (const d of paramDefs(shape)) {
      if (d.kind === "bool") {
        pre.push(`        annotation { "Name" : "${name}: ${d.label}", "Default" : true }`);
        pre.push(`        ${P(i, d.key)} is boolean;`);
      } else {
        const val = v[d.key] as number;
        const lo = d.kind === "size" ? "0.01" : "-100000";
        pre.push(`        annotation { "Name" : "${name}: ${d.label}" }`);
        pre.push(`        isLength(${P(i, d.key)}, { (millimeter) : [${lo}, ${n(Math.max(val, d.kind === "size" ? 0.01 : -100000))}, 100000] } as LengthBoundSpec);`);
      }
    }

    const fid = `id + "b${i}"`;
    const isHole = shape.op === "subtract";
    const comment = `${shape.id ?? `#${i}`} ${shape.name ?? ""} (${shape.type}${isHole ? ", hole" : ""})`.replace(/\*\//g, "");
    body.push(`        // ${comment}`);
    body.push(`        if (${P(i, "on")})`);
    body.push(`        {`);
    body.push(`            ${primitiveParam(shape, i, fid)}`);
    body.push(
      `            opTransform(context, id + "t${i}", { "bodies" : qCreatedBy(${fid}, EntityType.BODY), "transform" : ${placementParam(shape, i)} });`,
    );
    if (!isHole && shape.name) {
      body.push(
        `            try silent { setProperty(context, { "entities" : qCreatedBy(${fid}, EntityType.BODY), "propertyType" : PropertyType.NAME, "value" : ${fsString(String(shape.name).slice(0, 80))} }); }`,
      );
    }
    body.push(`        }`);
    body.push("");
    (isHole ? subs : adds).push(`qCreatedBy(${fid}, EntityType.BODY)`);
    if (!isHole) {
      // Tag each solid with its Forge id and where it ends up here. Onshape keeps the tag when a later
      // feature (Transform, Move face...) moves the part, so Forge can see how far it went.
      tags.push(
        `        try silent { var b = qCreatedBy(${fid}, EntityType.BODY); if (size(evaluateQuery(context, b)) > 0) { var bb = evBox3d(context, { "topology" : b, "tight" : true }); var c = (bb.minCorner + bb.maxCorner) / 2; setAttribute(context, { "entities" : b, "attribute" : { "forgeId" : ${fsString(String(shape.id ?? `#${i}`))}, "c" : [c[0] / millimeter, c[1] / millimeter, c[2] / millimeter] } }); } }`,
      );
    }

    const fields = paramDefs(shape).map((d) =>
      d.kind === "bool" ? `"${d.key}" : ${P(i, d.key)}` : `"${d.key}" : ${P(i, d.key)} / millimeter`,
    );
    out.push(`        forge[${fsString(String(shape.id ?? `#${i}`))}] = { ${fields.join(", ")} };`);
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
// Edit sizes and positions in the "Forge model" feature dialog, or move parts with a Transform feature:
// Forge picks the changes up automatically.
annotation { "Feature Type Name" : "Forge model" }
export const ${FEATURE_NAME} = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
${pre.join("\n")}
    }
    {
        const X_AXIS = line(vector(0, 0, 0) * meter, vector(1, 0, 0));
        const Y_AXIS = line(vector(0, 0, 0) * meter, vector(0, 1, 0));
        const Z_AXIS = line(vector(0, 0, 0) * meter, vector(0, 0, 1));

${body.join("\n")}
        // Tag the finished solids so moves made by later Onshape features sync back to Forge.
${tags.join("\n")}
        // Report the final values so Forge can sync edits made here back to the viewer.
        var forge = {};
${out.join("\n")}
        setVariable(context, "forge", forge);
    });
`;
}

/** Rough overall size in mm (for messages): the largest bounding diameter among solids. */
export function approxSize(scene: Scene): number {
  const solids = (scene?.shapes ?? []).filter((s) => s.op !== "subtract");
  return solids.length ? Math.max(...solids.map((s) => boundingRadius(s) * 2)) : 0;
}
