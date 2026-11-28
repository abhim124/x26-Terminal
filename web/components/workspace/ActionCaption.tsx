"use client";

// Live caption of what just changed in the model, so the audience can follow voice
// (and hand) edits: "✓ Added Base plate · 120 × 20 × 80 mm".
// It diffs the scene between updates, so it works for every source of change:
// voice (VoiceOS → API), hands, the ribbon buttons and Onshape sync.

import { useEffect, useRef, useState } from "react";
import { formatDims, SHAPE_TYPE_LABEL, type Shape } from "@/lib/geometry";
import type { Tokens } from "@/components/workspace/theme";

const SHOW_MS = 3500;

type Caption = { key: number; verb: string; detail: string; tone: "add" | "edit" | "remove" };

function describe(prev: Shape[], next: Shape[]): Omit<Caption, "key"> | null {
  const before = new Map(prev.map((s) => [s.id, s]));
  const after = new Map(next.map((s) => [s.id, s]));
  const added = next.filter((s) => !before.has(s.id));
  const removed = prev.filter((s) => !after.has(s.id));
  const label = (s: Shape) => s.name || SHAPE_TYPE_LABEL[s.type] || "Part";
  const size = (s: Shape) => `${formatDims(s)} mm`;

  if (next.length === 0 && prev.length > 0) return { verb: "Cleared", detail: "the model", tone: "remove" };
  if (added.length === 1) {
    const s = added[0];
    return {
      verb: s.op === "subtract" ? "Cut" : "Added",
      detail: `${label(s)} · ${size(s)}`,
      tone: "add",
    };
  }
  if (added.length > 1) return { verb: "Built", detail: `${added.length} parts`, tone: "add" };
  if (removed.length === 1) return { verb: "Removed", detail: label(removed[0]), tone: "remove" };
  if (removed.length > 1) return { verb: "Removed", detail: `${removed.length} parts`, tone: "remove" };

  // Same parts: find what changed on one of them.
  const changed: { s: Shape; old: Shape }[] = [];
  for (const s of next) {
    const old = before.get(s.id);
    if (old && JSON.stringify(old) !== JSON.stringify(s)) changed.push({ s, old });
  }
  if (changed.length === 0) return null;
  if (changed.length > 1) return { verb: "Updated", detail: `${changed.length} parts`, tone: "edit" };
  const { s, old } = changed[0];
  if (JSON.stringify(old.dims) !== JSON.stringify(s.dims)) return { verb: "Resized", detail: `${label(s)} · ${size(s)}`, tone: "edit" };
  if (JSON.stringify(old.position) !== JSON.stringify(s.position)) return { verb: "Moved", detail: label(s), tone: "edit" };
  if (JSON.stringify(old.rotation) !== JSON.stringify(s.rotation)) return { verb: "Rotated", detail: label(s), tone: "edit" };
  if (old.color !== s.color) return { verb: "Recoloured", detail: label(s), tone: "edit" };
  if (old.name !== s.name) return { verb: "Renamed", detail: `${old.name} → ${s.name}`, tone: "edit" };
  if (old.op !== s.op) return { verb: s.op === "subtract" ? "Made a hole" : "Made solid", detail: label(s), tone: "edit" };
  return { verb: "Updated", detail: label(s), tone: "edit" };
}

export default function ActionCaption({ shapes, t }: { shapes: Shape[]; t: Tokens }) {
  const prev = useRef<Shape[] | null>(null);
  const [caption, setCaption] = useState<Caption | null>(null);

  useEffect(() => {
    const last = prev.current;
    prev.current = shapes;
    if (last === null) return; // first load: nothing "happened"
    const c = describe(last, shapes);
    if (!c) return;
    setCaption({ ...c, key: Date.now() });
    const timer = setTimeout(() => setCaption(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [shapes]);

  if (!caption) return null;
  const color = caption.tone === "remove" ? "#e5484d" : caption.tone === "add" ? "#16a34a" : t.accent;
  return (
    <div
      key={caption.key}
      style={{
        position: "absolute",
        top: 16,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 20,
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "10px 18px",
        borderRadius: 999,
        background: t.floating,
        border: `1px solid ${t.border}`,
        borderLeft: `5px solid ${color}`,
        boxShadow: "0 6px 24px rgba(0,0,0,0.18)",
        fontSize: 16,
        color: t.text,
        whiteSpace: "nowrap",
        pointerEvents: "none",
        animation: "forge-caption-in 220ms ease-out",
      }}
    >
      <style>{`@keyframes forge-caption-in { from { opacity: 0; transform: translate(-50%, -8px); } to { opacity: 1; transform: translate(-50%, 0); } }`}</style>
      <span style={{ color, fontWeight: 800 }}>✓ {caption.verb}</span>
      <span style={{ fontWeight: 600 }}>{caption.detail}</span>
    </div>
  );
}
