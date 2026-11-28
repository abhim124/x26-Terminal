"use client";

import { useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Edges,
  Environment,
  GizmoHelper,
  GizmoViewcube,
  Grid,
  Lightformer,
  OrbitControls,
} from "@react-three/drei";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { REFRESH_EVENT } from "@/components/workspace/useSceneSync";
import { scaledPosition } from "@/lib/gestures";
import {
  boundingRadius,
  createShapeGeometry,
  degToRadEuler,
  formatDims,
  toVec3,
  type Shape,
  type Vec3,
} from "@/lib/geometry";

type ControlsImpl = ComponentRef<typeof OrbitControls>;
export type ViewerTheme = "light" | "dark";

export type ViewerProps = {
  shapes: Shape[];
  selectedId?: string | null;
  newestId?: string | null;
  onSelect?: (id: string | null) => void;
  theme?: ViewerTheme;
  /** Onshape view: the linked Part Studio as binary STL (mm, Z-up), drawn instead of Forge's shapes. */
  mirrorStl?: ArrayBuffer | null;
};

// Internal UI → viewer channel (page.tsx nav bar). Not part of the team contract.
//   window.dispatchEvent(new CustomEvent("viewer-command", { detail: { action: "fit" } }))
const VIEWER_COMMAND = "viewer-command";

const MIN_RADIUS = 40;
const MAX_RADIUS = 3000;
const PHI_MIN = 0.1;
const PHI_MAX = Math.PI - 0.1;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Fusion-360-ish looks. Light = default modelling theme, dark = projector-friendly.
const LOOKS = {
  light: {
    background: "linear-gradient(180deg, #fbfcfd 0%, #e3e8ee 55%, #c5ced8 100%)",
    cell: "#d4dae1",
    section: "#a2acb8",
    part: "#b9c0c9",
    edge: "#2a2f36",
    hole: "#e5484d",
    accent: "#0696d7",
    accentSoft: "#6cc3ec",
    labelBg: "rgba(255,255,255,0.94)",
    labelText: "#1f2933",
    cube: { color: "#cfd7e0", text: "#1f2933", stroke: "#5b6673", hover: "#9fd8f3" },
  },
  dark: {
    background: "linear-gradient(180deg, #4b515a 0%, #2d3138 55%, #1b1e23 100%)",
    cell: "#4b525c",
    section: "#727c89",
    part: "#aab2bc",
    edge: "#0b0d10",
    hole: "#f06a6e",
    accent: "#2aa6e0",
    accentSoft: "#7cc9ee",
    labelBg: "rgba(30,33,38,0.94)",
    labelText: "#e6e8eb",
    cube: { color: "#3a3f47", text: "#e6e8eb", stroke: "#727c89", hover: "#2aa6e0" },
  },
} as const;

type Look = (typeof LOOKS)[ViewerTheme];

// ---------- Shapes ----------

function ShapeMesh({
  shape,
  look,
  selected,
  onSelect,
  handHover = false,
}: {
  shape: Shape;
  look: Look;
  selected: boolean;
  onSelect?: (id: string | null) => void;
  handHover?: boolean; // the hand cursor is over this shape (same look as mouse hover)
}) {
  // Parent keys this on id + type + dims, so a resize remounts it with fresh geometry + edges.
  const [geometry] = useState(() => createShapeGeometry(shape));
  useEffect(() => () => geometry.dispose(), [geometry]);

  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hovered]);

  const isSubtract = shape.op === "subtract";
  const hot = hovered || handHover;
  const edgeColor = selected
    ? look.accent
    : hot
      ? look.accentSoft
      : isSubtract
        ? look.hole
        : look.edge;
  const glow = selected ? 0.14 : hot ? 0.07 : 0;

  return (
    <group position={toVec3(shape.position)} name={`forge-shape-${shape.id}`}>
      <mesh
        name={`forge-mesh-${shape.id}`}
        geometry={geometry}
        rotation={degToRadEuler(shape.rotation)}
        renderOrder={isSubtract ? 1 : 0}
        userData={{ forgeShape: true, shapeId: shape.id }}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
        }}
        onPointerOut={() => setHovered(false)}
        onClick={(e) => {
          if (e.delta > 4) return; // that was an orbit drag, not a click
          e.stopPropagation();
          onSelect?.(shape.id);
        }}
      >
        {isSubtract ? (
          <meshStandardMaterial
            color={look.hole}
            transparent
            opacity={0.35}
            depthWrite={false}
            emissive={look.accent}
            emissiveIntensity={glow}
          />
        ) : (
          <meshStandardMaterial
            color={shape.color || look.part}
            roughness={0.38}
            metalness={0.35}
            emissive={look.accent}
            emissiveIntensity={glow}
          />
        )}
        <Edges threshold={15} color={edgeColor} />
      </mesh>

    </group>
  );
}

// ---------- Onshape view (geometry mirror) ----------

function MirrorMesh({ stl, look }: { stl: ArrayBuffer; look: Look }) {
  const geometry = useMemo(() => {
    const g = new STLLoader().parse(stl);
    g.rotateX(-Math.PI / 2); // Onshape Z-up → Forge Y-up: (x, y, z) → (x, z, -y)
    g.computeVertexNormals();
    return g;
  }, [stl]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} userData={{ forgeShape: true }}>
      <meshStandardMaterial color={look.part} roughness={0.38} metalness={0.35} side={THREE.DoubleSide} />
      <Edges threshold={20} color={look.edge} />
    </mesh>
  );
}

// ---------- Dimension labels ----------
// Plain DOM overlay positioned every frame (drei <Html> crashed React 19 production builds on add).

type LabelSpec = { id: string; anchor: Vec3; text: string; border: string };

function LabelTracker({
  labels,
  elsRef,
}: {
  labels: LabelSpec[];
  elsRef: RefObject<Map<string, HTMLDivElement>>;
}) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const l of labels) {
      const el = elsRef.current.get(l.id);
      if (!el) continue;
      v.set(l.anchor[0], l.anchor[1], l.anchor[2]).project(camera);
      if (v.z < -1 || v.z > 1) {
        el.style.visibility = "hidden";
        continue;
      }
      const x = (v.x * 0.5 + 0.5) * size.width;
      const y = (-v.y * 0.5 + 0.5) * size.height;
      el.style.visibility = "visible";
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  });
  return null;
}

function shapeKey(shape: Shape): string {
  return `${shape.id}-${shape.type}-${JSON.stringify(shape.dims)}`;
}

// ---------- Camera: hand events + UI commands ----------

// How far a two-hand pan moves the view: 1 = moving your hands across the whole camera
// frame slides the view by one screen width.
const PAN_GAIN = 2.2;
const FOCUS_MS = 350; // glide time when the orbit pivot moves to a newly selected shape

function CameraRig({
  controlsRef,
  focusId = null,
  shapes = [],
}: {
  controlsRef: RefObject<ControlsImpl | null>;
  focusId?: string | null;
  shapes?: Shape[];
}) {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);

  const shapesRef = useRef(shapes);
  useEffect(() => {
    shapesRef.current = shapes;
  }, [shapes]);

  // Orbit around the selected shape: glide the pivot (and camera with it) to its centre,
  // so rotating spins around that shape instead of the world origin.
  useEffect(() => {
    if (!focusId) return;
    const controls = controlsRef.current;
    const shape = shapesRef.current.find((s) => s.id === focusId);
    if (!controls || !shape) return;
    const from = controls.target.clone();
    const to = new THREE.Vector3(...toVec3(shape.position));
    if (from.distanceTo(to) < 0.5) return;
    const start = performance.now();
    let raf = 0;
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / FOCUS_MS);
      const k = 1 - Math.pow(1 - t, 3); // ease out
      const next = from.clone().lerp(to, k);
      camera.position.add(next.clone().sub(controls.target));
      controls.target.copy(next);
      controls.update();
      invalidate();
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [focusId, camera, controlsRef, invalidate]);

  useEffect(() => {
    const offset = new THREE.Vector3();
    const spherical = new THREE.Spherical();

    const applySpherical = (mutate: (s: THREE.Spherical) => void) => {
      const controls = controlsRef.current;
      if (!controls) return;
      const target = controls.target;
      offset.copy(camera.position).sub(target);
      spherical.setFromVector3(offset);
      mutate(spherical);
      offset.setFromSpherical(spherical);
      camera.position.copy(target).add(offset);
      camera.lookAt(target);
      controls.update();
      invalidate(); // frameloop="demand": ask for a redraw
    };

    const onRotate = (e: Event) => {
      const detail = (e as CustomEvent<{ dx?: unknown; dy?: unknown }>).detail;
      const dx = Number(detail?.dx ?? 0);
      const dy = Number(detail?.dy ?? 0);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      applySpherical((s) => {
        s.theta -= dx;
        s.phi = clamp(s.phi + dy, PHI_MIN, PHI_MAX);
      });
    };

    const onZoom = (e: Event) => {
      const detail = (e as CustomEvent<{ factor?: unknown }>).detail;
      const factor = Number(detail?.factor);
      if (!Number.isFinite(factor) || factor <= 0) return;
      applySpherical((s) => {
        s.radius = clamp(s.radius / factor, MIN_RADIUS, MAX_RADIUS);
      });
    };

    // "Fit": frame every shape from a standard isometric angle (Fusion's Home view).
    const fit = () => {
      const controls = controlsRef.current;
      if (!controls) return;
      const box = new THREE.Box3();
      let any = false;
      scene.traverse((o) => {
        if (o.userData?.forgeShape) {
          box.expandByObject(o);
          any = true;
        }
      });
      const center = new THREE.Vector3();
      let radius = 120;
      if (any && !box.isEmpty()) {
        box.getCenter(center);
        radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 20);
      }
      const fov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov ?? 45);
      const dist = clamp((radius / Math.sin(fov / 2)) * 1.6, MIN_RADIUS, MAX_RADIUS);
      const dir = new THREE.Vector3(1, 0.8, 1).normalize();
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(dir, dist);
      camera.lookAt(center);
      controls.update();
      invalidate(); // frameloop="demand": ask for a redraw
    };

    const onCommand = (e: Event) => {
      const action = (e as CustomEvent<{ action?: string }>).detail?.action;
      if (action === "fit") fit();
    };

    // Two-hand pan: slide camera + pivot along the screen's right/up directions.
    // dx > 0 = hands moved right, dy > 0 = hands moved down (fractions of the camera frame).
    const onPan = (e: Event) => {
      const detail = (e as CustomEvent<{ dx?: unknown; dy?: unknown }>).detail;
      const dx = Number(detail?.dx ?? 0);
      const dy = Number(detail?.dy ?? 0);
      const controls = controlsRef.current;
      if (!controls || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
      const persp = camera as THREE.PerspectiveCamera;
      const dist = camera.position.distanceTo(controls.target);
      const viewH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(persp.fov ?? 45) / 2);
      const viewW = viewH * (persp.aspect ?? 1);
      camera.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      // Grab-the-world feel: hands right -> scene slides right (camera moves left).
      const move = right
        .multiplyScalar(-dx * viewW * PAN_GAIN)
        .add(up.multiplyScalar(dy * viewH * PAN_GAIN));
      camera.position.add(move);
      controls.target.add(move);
      controls.update();
      invalidate();
    };

    window.addEventListener("hand-rotate", onRotate);
    window.addEventListener("hand-zoom", onZoom);
    window.addEventListener("hand-pan", onPan);
    window.addEventListener(VIEWER_COMMAND, onCommand);
    return () => {
      window.removeEventListener("hand-rotate", onRotate);
      window.removeEventListener("hand-zoom", onZoom);
      window.removeEventListener("hand-pan", onPan);
      window.removeEventListener(VIEWER_COMMAND, onCommand);
    };
  }, [camera, scene, controlsRef, invalidate]);

  return null;
}

// ---------- Resize handles (hands + mouse) ----------
// The selected shape shows handles. Grab one (pinch with a hand, or drag with the mouse)
// to stretch that side; the opposite side stays put. Pinch the body of a shape and move
// up/down to resize the whole thing. Release saves via PATCH /api/shapes/:id.
// Hand events come from HandControls.tsx: hand-cursor, hand-pick, hand-drag, hand-release.

type HandleKey = "x+" | "x-" | "z+" | "z-" | "top" | "radius";
type HandleSpec = { key: HandleKey; local: THREE.Vector3; axis: THREE.Vector3 };

const HANDLE_PICK_RADIUS = 0.04; // fraction of viewport width: how close the hand must be
const BODY_SCALE_PX = 110; // (unused while body-pinch = move) px for e (~2.7x) scale
const MOVE_SNAP = 5; // moved parts snap to a 5 mm grid so they line up cleanly

const moveText = (p: Vec3) => `X ${Math.round(p[0])} · Z ${Math.round(p[2])} mm`;

function dimsOf(shape: Shape): Record<string, number> {
  return { ...(shape.dims as Record<string, number>) };
}

function handlesFor(shape: Shape): HandleSpec[] {
  const d = dimsOf(shape);
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  switch (shape.type) {
    case "box":
      return [
        { key: "x+", local: v(d.x / 2, 0, 0), axis: v(1, 0, 0) },
        { key: "x-", local: v(-d.x / 2, 0, 0), axis: v(-1, 0, 0) },
        { key: "z+", local: v(0, 0, d.z / 2), axis: v(0, 0, 1) },
        { key: "z-", local: v(0, 0, -d.z / 2), axis: v(0, 0, -1) },
        { key: "top", local: v(0, d.y / 2, 0), axis: v(0, 1, 0) },
      ];
    case "cylinder":
    case "cone":
      return [
        { key: "radius", local: v(d.radius, -d.height / 2 + Math.min(d.height * 0.15, 10), 0), axis: v(1, 0, 0) },
        { key: "top", local: v(0, d.height / 2, 0), axis: v(0, 1, 0) },
      ];
    case "sphere":
    default:
      return [{ key: "radius", local: v(0, d.radius ?? 10, 0), axis: v(0, 1, 0) }];
  }
}

/** Apply a stretch of `delta` mm on one handle. Returns new dims + centre. */
function stretch(shape: Shape, h: HandleSpec, delta: number, rot: THREE.Euler) {
  const d = dimsOf(shape);
  const centre = new THREE.Vector3(...toVec3(shape.position));
  const axisW = h.axis.clone().applyEuler(rot);
  const grow = (k: string, min: number) => {
    const before = d[k];
    d[k] = Math.max(min, before + delta);
    return d[k] - before; // actual change after the minimum
  };
  if (shape.type === "box") {
    const k = h.key === "top" ? "y" : h.key[0];
    centre.addScaledVector(axisW, grow(k, 2) / 2); // opposite face stays put
  } else if (shape.type === "sphere") {
    const g = grow("radius", 1);
    centre.y += g; // bottom stays on the floor
  } else if (h.key === "radius") {
    grow("radius", 1); // centre stays
  } else {
    centre.addScaledVector(axisW, grow("height", 2) / 2); // bottom stays
  }
  return { dims: d, position: [centre.x, centre.y, centre.z] as Vec3 };
}

/** Whole-shape resize by factor s, bottom stays where it was. */
function scaleWhole(shape: Shape, s: number) {
  const d = dimsOf(shape);
  for (const k of Object.keys(d)) d[k] = Math.max(1, d[k] * s);
  return { dims: d, position: scaledPosition(shape, s) };
}

function dimsText(shape: Shape, d: Record<string, number>): string {
  const r = (n: number) => Math.round(n);
  if (shape.type === "box") return `${r(d.x)} × ${r(d.y)} × ${r(d.z)} mm`;
  if (shape.type === "sphere") return `Ø${r(d.radius * 2)} mm`;
  return `Ø${r(d.radius * 2)} × ${r(d.height)} mm`;
}

type Drag = {
  shape: Shape; // as it was when grabbed
  handle: HandleSpec | null; // null = move the whole shape along the floor
  floorHit: THREE.Vector3 | null; // where the cursor ray hit the shape's floor plane at grab time
  rot: THREE.Euler;
  start: { x: number; y: number }; // cursor, px in the canvas
  dirPx: THREE.Vector2; // screen px per mm along the handle axis
  live: { dims: Record<string, number>; position: Vec3 };
};

function HandleEditor({
  shapes,
  selectedId,
  onSelect,
  controlsRef,
  look,
  readoutRef,
  onHandHover,
}: {
  shapes: Shape[];
  selectedId: string | null;
  onSelect?: (id: string | null) => void;
  controlsRef: RefObject<ControlsImpl | null>;
  look: Look;
  readoutRef: RefObject<HTMLDivElement | null>;
  onHandHover?: (id: string | null) => void;
}) {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);

  const selected = shapes.find((sh) => sh.id === selectedId) ?? null;
  const [hoverKey, setHoverKey] = useState<HandleKey | null>(null);
  const [activeKey, setActiveKey] = useState<HandleKey | null>(null); // handle being dragged
  const [live, setLive] = useState<{ id: string; shape: Shape } | null>(null);
  const drag = useRef<Drag | null>(null);

  // Shape the handles are drawn for: the live preview while dragging, else the saved one.
  const shown = live && selected && live.id === selected.id ? live.shape : selected;
  const rot = useMemo(
    () => new THREE.Euler(...(shown ? degToRadEuler(shown.rotation) : [0, 0, 0])),
    [shown],
  );
  const handles = shown ? handlesFor(shown) : [];
  // Small at rest; they grow when the cursor is near and while you drag one.
  const handleSize = shown ? clamp(boundingRadius(shown) * 0.045, 1.8, 5) : 2.5;

  // Latest values for the event handlers (they're registered once).
  const latest = useRef({ shapes, selected, handles, rot, size, onSelect, onHandHover });
  useEffect(() => {
    latest.current = { shapes, selected, handles, rot, size, onSelect, onHandHover };
  });

  useEffect(() => {
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const tmp = new THREE.Vector3();

    const toPx = (p: THREE.Vector3) => {
      tmp.copy(p).project(camera);
      const { size } = latest.current;
      return new THREE.Vector2((tmp.x * 0.5 + 0.5) * size.width, (-tmp.y * 0.5 + 0.5) * size.height);
    };
    // Where the cursor's ray meets the horizontal plane at height y (for moving parts).
    const floorAt = (px: THREE.Vector2, y: number) => {
      const { size } = latest.current;
      ndc.set((px.x / size.width) * 2 - 1, -((px.y / size.height) * 2 - 1));
      camera.updateMatrixWorld();
      ray.setFromCamera(ndc, camera);
      const out = new THREE.Vector3();
      return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), out) ? out : null;
    };

    const worldOf = (shape: Shape, h: HandleSpec, r: THREE.Euler) =>
      h.local.clone().applyEuler(r).add(new THREE.Vector3(...toVec3(shape.position)));

    const nearestHandle = (px: THREE.Vector2) => {
      const { selected, handles, rot, size } = latest.current;
      if (!selected) return null;
      let best: HandleSpec | null = null;
      let bestD = HANDLE_PICK_RADIUS * size.width;
      for (const h of handles) {
        const d = toPx(worldOf(selected, h, rot)).distanceTo(px);
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
      return best;
    };

    const preview = (dr: Drag) => {
      const { shape, live } = dr;
      const before = dimsOf(shape);
      const mesh = scene.getObjectByName(`forge-mesh-${shape.id}`);
      const group = scene.getObjectByName(`forge-shape-${shape.id}`);
      if (mesh) {
        if (shape.type === "box") mesh.scale.set(live.dims.x / before.x, live.dims.y / before.y, live.dims.z / before.z);
        else if (shape.type === "sphere") mesh.scale.setScalar(live.dims.radius / before.radius);
        else {
          const r = live.dims.radius / before.radius;
          mesh.scale.set(r, live.dims.height / before.height, r);
        }
      }
      group?.position.set(...live.position);
      if (readoutRef.current)
        readoutRef.current.textContent = dr.handle ? dimsText(shape, live.dims) : moveText(live.position);
      setLive({ id: shape.id, shape: { ...shape, dims: live.dims as Shape["dims"], position: live.position } });
      invalidate();
    };

    const resetPreview = (shape: Shape) => {
      scene.getObjectByName(`forge-mesh-${shape.id}`)?.scale.set(1, 1, 1);
      scene.getObjectByName(`forge-shape-${shape.id}`)?.position.set(...toVec3(shape.position));
      invalidate();
    };

    const begin = (px: THREE.Vector2, shape: Shape, handle: HandleSpec | null) => {
      const r = new THREE.Euler(...degToRadEuler(shape.rotation));
      let dirPx = new THREE.Vector2(0, -1);
      if (handle) {
        const p0 = worldOf(shape, handle, r);
        const p1 = p0.clone().addScaledVector(handle.axis.clone().applyEuler(r), 10);
        dirPx = toPx(p1).sub(toPx(p0)).divideScalar(10);
        // Axis pointing straight at the camera: fall back to vertical movement.
        if (dirPx.length() < 0.3) dirPx.set(0, -0.5);
      }
      drag.current = {
        shape,
        handle,
        rot: r,
        start: { x: px.x, y: px.y },
        dirPx,
        floorHit: handle ? null : floorAt(px, toVec3(shape.position)[1]),
        live: { dims: dimsOf(shape), position: toVec3(shape.position) },
      };
      setActiveKey(handle?.key ?? null);
      setHoverKey(null);
      if (readoutRef.current) {
        readoutRef.current.textContent = handle ? dimsText(shape, dimsOf(shape)) : moveText(toVec3(shape.position));
        readoutRef.current.style.display = "block";
      }
    };

    const move = (px: THREE.Vector2) => {
      const dr = drag.current;
      if (!dr) return;
      const dx = px.x - dr.start.x;
      const dy = px.y - dr.start.y;
      if (dr.handle) {
        const mm = (dx * dr.dirPx.x + dy * dr.dirPx.y) / dr.dirPx.lengthSq();
        dr.live = stretch(dr.shape, dr.handle, mm, dr.rot);
      } else {
        // MOVE: follow the cursor across the floor plane, keep height, snap to the grid.
        const [x0, y0, z0] = toVec3(dr.shape.position);
        const hit = dr.floorHit ? floorAt(px, y0) : null;
        if (!hit || !dr.floorHit) return; // looking edge-on at the floor: ignore this frame
        const snap = (v: number) => Math.round(v / MOVE_SNAP) * MOVE_SNAP;
        dr.live = {
          dims: dimsOf(dr.shape),
          position: [snap(x0 + hit.x - dr.floorHit.x), y0, snap(z0 + hit.z - dr.floorHit.z)],
        };
      }
      preview(dr);
    };

    const end = async () => {
      const dr = drag.current;
      drag.current = null;
      setActiveKey(null);
      if (readoutRef.current) readoutRef.current.style.display = "none";
      if (!dr) return;
      const before = dimsOf(dr.shape);
      const dims: Record<string, number> = {};
      let changed = false;
      for (const k of Object.keys(dr.live.dims)) {
        dims[k] = Math.max(1, Math.round(dr.live.dims[k]));
        if (dims[k] !== Math.round(before[k])) changed = true;
      }
      const p0 = toVec3(dr.shape.position);
      if (dr.live.position.some((v, i) => Math.abs(v - p0[i]) >= 0.5)) changed = true; // moved
      if (!changed) {
        resetPreview(dr.shape);
        setLive(null);
        return;
      }
      const position = dr.live.position.map((n) => Math.round(n * 10) / 10) as Vec3;
      try {
        const res = await fetch(`/api/shapes/${encodeURIComponent(dr.shape.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dims, position }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        window.dispatchEvent(new Event(REFRESH_EVENT)); // new dims remount the mesh at scale 1
      } catch {
        resetPreview(dr.shape); // save failed (or demo mode): back to the real size
      }
      setLive(null);
    };

    // ----- Hands -----
    const fracToPx = (x: number, y: number) =>
      new THREE.Vector2(x * latest.current.size.width, y * latest.current.size.height);

    let hoverShape: string | null = null;
    const setHoverShape = (id: string | null) => {
      if (id === hoverShape) return; // only re-render when it changes
      hoverShape = id;
      latest.current.onHandHover?.(id);
    };

    const onCursor = (e: Event) => {
      const d = (e as CustomEvent<{ visible: boolean; x?: number; y?: number }>).detail;
      if (drag.current || !d?.visible) {
        if (!d?.visible) setHoverKey(null);
        setHoverShape(null);
        return;
      }
      const h = nearestHandle(fracToPx(d.x ?? 0, d.y ?? 0));
      setHoverKey(h?.key ?? null);
      // Shape under the hand cursor glows like mouse hover (not while on a handle).
      if (h) {
        setHoverShape(null);
        return;
      }
      ndc.set((d.x ?? 0) * 2 - 1, -((d.y ?? 0) * 2 - 1));
      camera.updateMatrixWorld();
      ray.setFromCamera(ndc, camera);
      const meshes: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (o.userData?.forgeShape) meshes.push(o);
      });
      const hit = ray.intersectObjects(meshes, false)[0];
      setHoverShape((hit?.object.userData.shapeId as string | undefined) ?? null);
    };

    const onPick = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number; hit: "handle" | "body" | "select" | null }>).detail;
      if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return;
      const px = fracToPx(d.x, d.y);
      const { selected, onSelect } = latest.current;
      // 1. A handle of the selected shape (forgiving radius).
      const h = nearestHandle(px);
      if (selected && h) {
        begin(px, selected, h);
        d.hit = "handle";
        return;
      }
      // 2. A shape under the cursor. Not selected yet -> just select it (nothing moves).
      //    Already selected -> pinching its body resizes the whole shape.
      ndc.set(d.x * 2 - 1, -(d.y * 2 - 1));
      camera.updateMatrixWorld();
      ray.setFromCamera(ndc, camera);
      const meshes: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (o.userData?.forgeShape) meshes.push(o);
      });
      const hit = ray.intersectObjects(meshes, false)[0];
      const id = (hit?.object.userData.shapeId as string | undefined) ?? null;
      const shape = id ? latest.current.shapes.find((sh) => sh.id === id) : undefined;
      if (shape && selected && shape.id === selected.id) {
        begin(px, shape, null);
        d.hit = "body";
      } else if (shape) {
        onSelect?.(shape.id);
        d.hit = "select";
      }
    };

    const onDrag = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number }>).detail;
      if (d) move(fracToPx(d.x, d.y));
    };
    const onRelease = () => void end();

    // ----- Mouse on handles -----
    const rectPx = (ev: PointerEvent) => {
      const r = gl.domElement.getBoundingClientRect();
      return new THREE.Vector2(ev.clientX - r.left, ev.clientY - r.top);
    };
    const onPointerDown = (ev: PointerEvent) => {
      const { selected } = latest.current;
      const h = selected ? nearestHandle(rectPx(ev)) : null;
      if (!selected || !h) return;
      ev.stopPropagation();
      if (controlsRef.current) controlsRef.current.enabled = false;
      begin(rectPx(ev), selected, h);
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (drag.current) move(rectPx(ev));
    };
    const onPointerUp = () => {
      if (!drag.current) return;
      if (controlsRef.current) controlsRef.current.enabled = true;
      void end();
    };

    const el = gl.domElement;
    el.addEventListener("pointerdown", onPointerDown, { capture: true });
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("hand-cursor", onCursor);
    window.addEventListener("hand-pick", onPick);
    window.addEventListener("hand-drag", onDrag);
    window.addEventListener("hand-release", onRelease);
    return () => {
      el.removeEventListener("pointerdown", onPointerDown, { capture: true });
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("hand-cursor", onCursor);
      window.removeEventListener("hand-pick", onPick);
      window.removeEventListener("hand-drag", onDrag);
      window.removeEventListener("hand-release", onRelease);
    };
  }, [camera, scene, gl, invalidate, controlsRef, readoutRef]);

  if (!shown) return null;
  return (
    <group>
      {handles.map((h) => {
        const p = h.local.clone().applyEuler(rot).add(new THREE.Vector3(...toVec3(shown.position)));
        const hot = hoverKey === h.key;
        const active = activeKey === h.key;
        const dimmed = activeKey !== null && !active; // other handles step back while dragging
        return (
          <mesh key={h.key} position={p} renderOrder={10} scale={active ? 2.6 : hot ? 2 : 1}>
            <sphereGeometry args={[handleSize, 20, 14]} />
            <meshBasicMaterial
              color={hot || active ? "#ffffff" : look.accent}
              depthTest={false}
              transparent
              opacity={dimmed ? 0.3 : 0.95}
            />
            {(hot || active) && (
              <mesh scale={1.5} renderOrder={9}>
                <sphereGeometry args={[handleSize, 20, 14]} />
                <meshBasicMaterial color={look.accent} depthTest={false} transparent opacity={active ? 0.55 : 0.4} />
              </mesh>
            )}
          </mesh>
        );
      })}
    </group>
  );
}

// On-screen hand cursor + live size readout (DOM overlay).
function HandCursor({ look, readoutRef }: { look: Look; readoutRef: RefObject<HTMLDivElement | null> }) {
  const el = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onCursor = (e: Event) => {
      const d = (e as CustomEvent<{ visible: boolean; x?: number; y?: number; pinching?: boolean; grabbing?: boolean }>).detail;
      const node = el.current;
      const r = ring.current;
      if (!node || !r || !d) return;
      if (!d.visible) {
        node.style.display = "none";
        return;
      }
      node.style.display = "block";
      node.style.transform = `translate(${(d.x ?? 0) * 100}cqw, ${(d.y ?? 0) * 100}cqh)`;
      const active = d.pinching || d.grabbing;
      r.style.width = r.style.height = active ? "16px" : "30px";
      r.style.background = d.grabbing ? look.accent : active ? "rgba(6,150,215,0.5)" : "rgba(255,255,255,0.25)";
    };
    window.addEventListener("hand-cursor", onCursor);
    return () => window.removeEventListener("hand-cursor", onCursor);
  }, [look]);
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 5, containerType: "size" }}>
      <div ref={el} style={{ position: "absolute", left: 0, top: 0, display: "none" }}>
        <div
          ref={ring}
          style={{
            position: "absolute",
            width: 30,
            height: 30,
            borderRadius: "50%",
            border: `3px solid ${look.accent}`,
            transform: "translate(-50%, -50%)",
            transition: "width 90ms, height 90ms, background 90ms",
            boxShadow: "0 0 0 2px rgba(255,255,255,0.85), 0 2px 8px rgba(0,0,0,0.25)",
          }}
        />
        <div
          ref={readoutRef}
          style={{
            position: "absolute",
            left: 22,
            top: 14,
            display: "none",
            whiteSpace: "nowrap",
            fontSize: 13,
            fontWeight: 700,
            padding: "3px 8px",
            borderRadius: 4,
            background: look.accent,
            color: "#fff",
            boxShadow: "0 1px 4px rgba(0,0,0,0.25)",
            fontFamily: "var(--font-geist-sans), system-ui, sans-serif",
          }}
        />
      </div>
    </div>
  );
}

// ---------- Viewer ----------

export default function Viewer({
  shapes,
  selectedId = null,
  newestId = null,
  onSelect,
  theme = "light",
  mirrorStl = null,
}: ViewerProps) {
  const controlsRef = useRef<ControlsImpl>(null);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const look = LOOKS[theme];
  const labelEls = useRef<Map<string, HTMLDivElement>>(new Map());
  const readoutRef = useRef<HTMLDivElement>(null);
  const [handHoverId, setHandHoverId] = useState<string | null>(null);

  const labels: LabelSpec[] = [];
  for (const id of mirrorStl ? [] : new Set([newestId, selectedId])) {
    const shape = id ? shapes.find((s) => s.id === id) : undefined;
    if (!shape) continue;
    const [x, y, z] = toVec3(shape.position);
    labels.push({
      id: shape.id,
      anchor: [x, y + boundingRadius(shape) + 6, z],
      text: `${shape.name ? `${shape.name} · ` : ""}${formatDims(shape)} mm`,
      border: shape.id === selectedId ? look.accent : shape.op === "subtract" ? look.hole : look.section,
    });
  }

  return (
    <div
      style={{ position: "absolute", inset: 0, background: look.background }}
      onPointerDown={(e) => {
        downAt.current = { x: e.clientX, y: e.clientY };
      }}
    >
      <Canvas
        // Render only when something changes (camera move, scene update, hover). Saves GPU/CPU
        // for MediaPipe hand tracking, which runs on the same main thread.
        frameloop="demand"
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
        shadows={false}
        camera={{ position: [250, 200, 250], fov: 45, near: 1, far: 10000 }}
        style={{ position: "absolute", inset: 0 }}
        onPointerMissed={(e) => {
          // Click on empty space clears the selection (but not at the end of an orbit drag).
          const d = downAt.current;
          if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
          onSelect?.(null);
        }}
      >
        {/* Local reflections from virtual light panels: no HDRI download on venue Wi-Fi. */}
        <Environment resolution={256} frames={1}>
          <Lightformer form="rect" intensity={2} position={[0, 5, -9]} scale={[10, 5, 1]} />
          <Lightformer form="rect" intensity={1} position={[-6, 1, 0]} rotation-y={Math.PI / 2} scale={[10, 2, 1]} />
          <Lightformer form="rect" intensity={1} position={[6, 1, 0]} rotation-y={-Math.PI / 2} scale={[10, 2, 1]} />
          <Lightformer form="ring" intensity={1.5} position={[0, 10, 0]} rotation-x={Math.PI / 2} scale={4} />
        </Environment>

        <ambientLight intensity={0.25} />
        <hemisphereLight args={["#ffffff", "#5b6270", 0.45]} />
        <directionalLight position={[300, 400, 200]} intensity={1.1} />
        <directionalLight position={[-250, 200, -300]} intensity={0.35} />

        {/* X–Z grid at y = 0 (dropped 0.1 mm so it doesn't z-fight with faces on the floor).
            10 mm cells, 100 mm sections. */}
        <Grid
          position={[0, -0.1, 0]}
          cellSize={10}
          sectionSize={100}
          infiniteGrid
          fadeDistance={3000}
          fadeStrength={1}
          cellThickness={0.6}
          sectionThickness={1.2}
          cellColor={look.cell}
          sectionColor={look.section}
        />
        <axesHelper args={[100]} />

        {mirrorStl && <MirrorMesh stl={mirrorStl} look={look} />}
        {!mirrorStl && shapes.map((shape) => (
          <ShapeMesh
            key={shapeKey(shape)}
            shape={shape}
            look={look}
            selected={shape.id === selectedId}
            onSelect={onSelect}
            handHover={shape.id === handHoverId}
          />
        ))}

        <OrbitControls
          ref={controlsRef}
          makeDefault
          enableDamping={false}
          minDistance={MIN_RADIUS}
          maxDistance={MAX_RADIUS}
        />
        <CameraRig controlsRef={controlsRef} focusId={selectedId} shapes={shapes} />
        {/* No resize handles in Onshape view: it shows Onshape's mesh, not Forge's shapes. */}
        {!mirrorStl && <HandleEditor
          shapes={shapes}
          selectedId={selectedId}
          onSelect={onSelect}
          controlsRef={controlsRef}
          look={look}
          readoutRef={readoutRef}
          onHandHover={setHandHoverId}
        />}
        <LabelTracker labels={labels} elsRef={labelEls} />

        {/* ViewCube, top-right like Fusion 360. Click a face to snap to that view. */}
        <GizmoHelper alignment="top-right" margin={[76, 76]}>
          <GizmoViewcube
            color={look.cube.color}
            textColor={look.cube.text}
            strokeColor={look.cube.stroke}
            hoverColor={look.cube.hover}
            opacity={1}
            font="bold 20px Inter var, Arial, sans-serif"
          />
        </GizmoHelper>
      </Canvas>

      <HandCursor look={look} readoutRef={readoutRef} />

      {shapes.length === 0 && !mirrorStl && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "42%",
            transform: "translate(-50%, -50%)",
            textAlign: "center",
            pointerEvents: "none",
            color: look.labelText,
            opacity: 0.7,
            fontFamily: "var(--font-geist-sans), system-ui, sans-serif",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600 }}>Start by describing a part</div>
          <div style={{ fontSize: 13, marginTop: 4 }}>Try “add a box 100 by 60 by 20”</div>
        </div>
      )}

      {labels.map((l) => (
        <div
          key={l.id}
          ref={(el) => {
            if (el) labelEls.current.set(l.id, el);
            else labelEls.current.delete(l.id);
          }}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            visibility: "hidden",
            pointerEvents: "none",
            whiteSpace: "nowrap",
            fontSize: 12,
            fontWeight: 600,
            padding: "3px 8px",
            borderRadius: 4,
            border: `1px solid ${l.border}`,
            background: look.labelBg,
            color: look.labelText,
            boxShadow: "0 1px 4px rgba(0,0,0,0.18)",
            fontFamily: "var(--font-geist-sans), system-ui, sans-serif",
          }}
        >
          {l.text}
        </div>
      ))}
    </div>
  );
}
