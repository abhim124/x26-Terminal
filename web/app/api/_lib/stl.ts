import * as THREE from "three";
import { Brush, Evaluator, SUBTRACTION } from "three-bvh-csg";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import { createShapeGeometry, degToRadEuler, type Shape as GeoShape } from "@/lib/geometry";
import type { Scene, Shape } from "@/lib/scene-store";

// Server-side: scene JSON → one solid → binary STL, for sending to Onshape.
// Same geometry as the viewer (createShapeGeometry), holes applied with three-bvh-csg:
// every `subtract` shape is cut from every `add` shape it overlaps (CLAUDE.md); solids stay separate closed meshes.
// Output is millimetres and Z-up (Onshape's convention); the scene is Y-up, so it's rotated +90° about X.

function brushFor(shape: Shape): Brush {
  const brush = new Brush(createShapeGeometry(shape as unknown as GeoShape));
  brush.position.set(...shape.position);
  brush.rotation.set(...degToRadEuler(shape.rotation), "XYZ");
  brush.updateMatrixWorld();
  return brush;
}

function overlaps(a: Brush, b: Brush): boolean {
  const boxA = new THREE.Box3().setFromObject(a);
  const boxB = new THREE.Box3().setFromObject(b);
  return boxA.intersectsBox(boxB);
}

export function sceneToStl(scene: Scene): Buffer {
  const solids = scene.shapes.filter((s) => s.op === "add").map(brushFor);
  const holes = scene.shapes.filter((s) => s.op === "subtract").map(brushFor);
  if (!solids.length) throw new Error("The model is empty: add a shape before exporting.");

  const evaluator = new Evaluator();
  evaluator.attributes = ["position", "normal"];

  const cut = solids.map((solid) => {
    let result: Brush = solid;
    for (const hole of holes) {
      if (!overlaps(result, hole)) continue;
      result = evaluator.evaluate(result, hole, SUBTRACTION);
      result.updateMatrixWorld();
    }
    return result;
  });

  // Keep each solid as its own closed mesh instead of CSG-unioning them: the union leaves hundreds of
  // open edges (T-junctions) that slicers like Bambu Studio flag, while overlapping closed meshes are
  // merged cleanly by the slicer itself. Y-up → Z-up.
  const root = new THREE.Group();
  root.rotation.x = Math.PI / 2;
  for (const solid of cut) root.add(solid);
  root.updateMatrixWorld(true);

  const out = new STLExporter().parse(root, { binary: true }) as DataView;
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}
