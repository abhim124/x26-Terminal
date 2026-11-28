"use client";

// Left panel: BROWSER tree (Bodies / Holes, in feature order) + PROPERTIES of the selected feature.
// Newest feature flashes for 2 s (flashId comes from useSceneSync).

import EditableName from "@/components/workspace/EditableName";
import { useState, type ReactNode } from "react";
import { SHAPE_TYPE_LABEL, formatDims, toVec3, type Shape } from "@/lib/geometry";
import { Chevron, ShapeIcon } from "./workspace/icons";
import type { Tokens } from "./workspace/theme";

const sectionHead = (t: Tokens) => ({
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.08em",
  padding: "10px 14px 8px",
  color: t.muted,
});

const vec = (v: unknown, unit: string) =>
  toVec3(v)
    .map((n) => Math.round(n * 10) / 10)
    .join(", ") + ` ${unit}`;

function Row({
  t,
  shape,
  selected,
  flashing,
  onSelect,
}: {
  t: Tokens;
  shape: Shape;
  selected: boolean;
  flashing: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      onClick={() => onSelect(shape.id)}
      title={`${SHAPE_TYPE_LABEL[shape.type] ?? shape.type} · ${formatDims(shape)} mm`}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        height: 28,
        padding: "0 10px 0 34px",
        cursor: "pointer",
        background: selected ? t.accentBg : flashing ? t.flashBg : "transparent",
        boxShadow: selected ? `inset 3px 0 0 ${t.accent}` : "none",
        transition: "background 0.6s",
      }}
    >
      <span style={{ color: shape.op === "subtract" ? t.hole : t.muted, display: "flex" }}>
        <ShapeIcon type={shape.type} size={16} />
      </span>
      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13 }}>
        {shape.name || SHAPE_TYPE_LABEL[shape.type] || shape.type}
      </span>
      <span style={{ fontSize: 11, color: t.muted, fontVariantNumeric: "tabular-nums" }}>{formatDims(shape)}</span>
    </div>
  );
}

function Group({
  t,
  label,
  open,
  onToggle,
  children,
  count,
}: {
  t: Tokens;
  label: string;
  open: boolean;
  onToggle: () => void;
  count: number;
  children: ReactNode;
}) {
  return (
    <div>
      <div
        onClick={onToggle}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          height: 28,
          padding: "0 10px 0 18px",
          cursor: "pointer",
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        <Chevron open={open} />
        {label}
        <span style={{ color: t.muted, fontWeight: 400 }}>({count})</span>
      </div>
      {open && children}
    </div>
  );
}

function Prop({ t, k, v }: { t: Tokens; k: string; v: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12, padding: "3px 0" }}>
      <span style={{ color: t.muted }}>{k}</span>
      <span style={{ fontVariantNumeric: "tabular-nums", textAlign: "right" }}>{v}</span>
    </div>
  );
}

export default function FeatureList({
  t,
  shapes,
  selectedId,
  flashId,
  onSelect,
  partName,
  onRename,
}: {
  t: Tokens;
  shapes: Shape[];
  selectedId: string | null;
  flashId: string | null;
  onSelect: (id: string) => void;
  partName: string | undefined;
  onRename: (name: string) => void;
}) {
  const [open, setOpen] = useState({ bodies: true, holes: true });
  const bodies = shapes.filter((s) => s.op !== "subtract");
  const holes = shapes.filter((s) => s.op === "subtract");
  const selected = shapes.find((s) => s.id === selectedId) ?? null;

  const row = (s: Shape) => (
    <Row key={s.id} t={t} shape={s} selected={s.id === selectedId} flashing={s.id === flashId} onSelect={onSelect} />
  );

  return (
    <aside
      style={{
        width: 280,
        flexShrink: 0,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        background: t.panel,
        borderRight: `1px solid ${t.border}`,
      }}
    >
      <div style={{ ...sectionHead(t), borderBottom: `1px solid ${t.border}` }}>BROWSER</div>
      <div style={{ flex: 1, overflowY: "auto", paddingTop: 4 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, height: 28, padding: "0 10px", fontSize: 13, fontWeight: 600 }}>
          <Chevron open /> <EditableName t={t} name={partName} onRename={onRename} trigger="doubleClick" style={{ marginLeft: -6 }} />
        </div>
        <Group t={t} label="Bodies" count={bodies.length} open={open.bodies} onToggle={() => setOpen((g) => ({ ...g, bodies: !g.bodies }))}>
          {bodies.map(row)}
        </Group>
        {holes.length > 0 && (
          <Group t={t} label="Holes" count={holes.length} open={open.holes} onToggle={() => setOpen((g) => ({ ...g, holes: !g.holes }))}>
            {holes.map(row)}
          </Group>
        )}
        {shapes.length === 0 && (
          <div style={{ padding: "12px 18px", fontSize: 12, color: t.muted }}>
            No features yet. Try saying “add a box 100 by 60 by 20”.
          </div>
        )}
      </div>

      <div style={{ borderTop: `1px solid ${t.border}` }}>
        <div style={sectionHead(t)}>PROPERTIES</div>
        <div style={{ padding: "0 14px 12px", minHeight: 60 }}>
          {selected ? (
            <>
              <Prop t={t} k="Name" v={selected.name || "—"} />
              <Prop t={t} k="Type" v={SHAPE_TYPE_LABEL[selected.type] ?? String(selected.type)} />
              <Prop t={t} k="Size" v={`${formatDims(selected)} mm`} />
              <Prop t={t} k="Position" v={vec(selected.position, "mm")} />
              <Prop t={t} k="Rotation" v={vec(selected.rotation, "°")} />
              <Prop t={t} k="Operation" v={selected.op === "subtract" ? "Cut (hole)" : "Join (solid)"} />
              <Prop t={t} k="ID" v={selected.id} />
            </>
          ) : (
            <div style={{ fontSize: 12, color: t.muted }}>Select a feature in the viewport or browser.</div>
          )}
        </div>
      </div>
    </aside>
  );
}
