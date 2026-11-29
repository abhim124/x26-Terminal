import * as THREE from "three";
import { Brush, Evaluator, ADDITION, SUBTRACTION } from "three-bvh-csg";
import { createShapeGeometry, degToRadEuler, type Shape as GeoShape } from "@/lib/geometry";
import type { Scene, Shape } from "@/lib/scene-store";

// Volume and weight of the model, from the same geometry the viewer and exports use:
// holes are cut from every solid they overlap, then the solids are unioned so overlaps count once.

/** g/cm³ (= mg/mm³). */
export const DENSITIES: Record<string, { label: string; density: number }> = {
  aluminum: { label: "Aluminium 6061", density: 2.7 },
  steel: { label: "Steel", density: 7.85 },
  stainless: { label: "Stainless steel", density: 8.0 },
  titanium: { label: "Titanium", density: 4.43 },
  brass: { label: "Brass", density: 8.5 },
  pla: { label: "PLA (100% infill)", density: 1.24 },
  petg: { label: "PETG (100% infill)", density: 1.27 },
  abs: { label: "ABS (100% infill)", density: 1.04 },
};

function brushFor(shape: Shape): Brush {
  const brush = new Brush(createShapeGeometry(shape as unknown as GeoShape));
  brush.position.set(...shape.position);
  brush.rotation.set(...degToRadEuler(shape.rotation), "XYZ");
  brush.updateMatrixWorld();
  return brush;
}

/** Signed volume of a closed mesh (mm³), world transform applied. */
function meshVolume(mesh: THREE.Mesh): number {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = geo.getAttribute("position");
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(pos, i + 1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(pos, i + 2).applyMatrix4(mesh.matrixWorld);
    v += a.dot(b.cross(c)) / 6;
  }
  return Math.abs(v);
}

export type MassReport = {
  volume_mm3: number;
  volume_cm3: number;
  pieces: Array<{ id: string; name: string; volume_cm3: number }>;
  weights_g: Record<string, number>;
};

export function sceneMass(scene: Scene): MassReport {
  const solids = scene.shapes.filter((s) => s.op === "add");
  const holes = scene.shapes.filter((s) => s.op === "subtract").map(brushFor);
  if (!solids.length) throw new Error("The model is empty: there's nothing to weigh.");

  const evaluator = new Evaluator();
  evaluator.attributes = ["position", "normal"];
  const cut = solids.map((shape) => {
    let result = brushFor(shape);
    for (const hole of holes) {
      const a = new THREE.Box3().setFromObject(result), b = new THREE.Box3().setFromObject(hole);
      if (!a.intersectsBox(b)) continue;
      result = evaluator.evaluate(result, hole, SUBTRACTION);
      result.updateMatrixWorld();
    }
    return { shape, brush: result };
  });

  let union = cut[0]!.brush;
  for (const next of cut.slice(1)) {
    union = evaluator.evaluate(union, next.brush, ADDITION);
    union.updateMatrixWorld();
  }

  const volume = meshVolume(union);
  const cm3 = volume / 1000;
  const weights_g: Record<string, number> = {};
  for (const [key, m] of Object.entries(DENSITIES)) weights_g[key] = Math.round(cm3 * m.density * 10) / 10;
  return {
    volume_mm3: Math.round(volume),
    volume_cm3: Math.round(cm3 * 100) / 100,
    pieces: cut.map(({ shape, brush }) => ({ id: shape.id, name: shape.name, volume_cm3: Math.round(meshVolume(brush) / 10) / 100 })),
    weights_g,
  };
}
