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
}: {
  shape: Shape;
  look: Look;
  selected: boolean;
  onSelect?: (id: string | null) => void;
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
  const edgeColor = selected
    ? look.accent
    : hovered
      ? look.accentSoft
      : isSubtract
        ? look.hole
        : look.edge;
  const glow = selected ? 0.14 : hovered ? 0.07 : 0;

  return (
    <group position={toVec3(shape.position)}>
      <mesh
        geometry={geometry}
        rotation={degToRadEuler(shape.rotation)}
        renderOrder={isSubtract ? 1 : 0}
        userData={{ forgeShape: true }}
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

function CameraRig({ controlsRef }: { controlsRef: RefObject<ControlsImpl | null> }) {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);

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

    window.addEventListener("hand-rotate", onRotate);
    window.addEventListener("hand-zoom", onZoom);
    window.addEventListener(VIEWER_COMMAND, onCommand);
    return () => {
      window.removeEventListener("hand-rotate", onRotate);
      window.removeEventListener("hand-zoom", onZoom);
      window.removeEventListener(VIEWER_COMMAND, onCommand);
    };
  }, [camera, scene, controlsRef, invalidate]);

  return null;
}

// ---------- Viewer ----------

export default function Viewer({
  shapes,
  selectedId = null,
  newestId = null,
  onSelect,
  theme = "light",
}: ViewerProps) {
  const controlsRef = useRef<ControlsImpl>(null);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const look = LOOKS[theme];
  const labelEls = useRef<Map<string, HTMLDivElement>>(new Map());

  const labels: LabelSpec[] = [];
  for (const id of new Set([newestId, selectedId])) {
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

        {shapes.map((shape) => (
          <ShapeMesh
            key={shapeKey(shape)}
            shape={shape}
            look={look}
            selected={shape.id === selectedId}
            onSelect={onSelect}
          />
        ))}

        <OrbitControls
          ref={controlsRef}
          makeDefault
          enableDamping={false}
          minDistance={MIN_RADIUS}
          maxDistance={MAX_RADIUS}
        />
        <CameraRig controlsRef={controlsRef} />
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
