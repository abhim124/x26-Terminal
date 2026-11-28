"use client";

// Bottom timeline: one chip per feature, oldest → newest (shape order = feature order, see CLAUDE.md).

import { SHAPE_TYPE_LABEL, formatDims, type Shape } from "@/lib/geometry";
import { ShapeIcon } from "./icons";
import type { Tokens } from "./theme";

export default function Timeline({
  t,
  shapes,
  selectedId,
  flashId,
  onSelect,
}: {
  t: Tokens;
  shapes: Shape[];
  selectedId: string | null;
  flashId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <footer
      style={{
        height: 46,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        padding: "0 14px",
        gap: 8,
        background: t.ribbon,
        borderTop: `1px solid ${t.border}`,
      }}
    >
      <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", color: t.muted, marginRight: 8 }}>
        TIMELINE
      </span>
      <div style={{ display: "flex", gap: 4, overflowX: "auto", flex: 1, alignItems: "center" }}>
        {shapes.map((s) => {
          const isSel = s.id === selectedId;
          const isFlash = s.id === flashId;
          return (
            <button
              key={s.id}
              onClick={() => onSelect(s.id)}
              title={`${s.name || SHAPE_TYPE_LABEL[s.type]} · ${formatDims(s)} mm`}
              style={{
                display: "grid",
                placeItems: "center",
                width: 32,
                height: 30,
                borderRadius: 4,
                border: `1px solid ${isSel ? t.accent : t.border}`,
                cursor: "pointer",
                flexShrink: 0,
                color: s.op === "subtract" ? t.hole : t.text,
                background: isSel ? t.accentBg : isFlash ? t.flashBg : t.panel,
                transition: "background 0.6s",
              }}
            >
              <ShapeIcon type={s.type} size={18} />
            </button>
          );
        })}
        {shapes.length > 0 && (
          <span style={{ width: 2, height: 24, background: t.accent, borderRadius: 1, marginLeft: 2 }} />
        )}
      </div>
      <span style={{ fontSize: 12, color: t.muted }}>
        {shapes.length} {shapes.length === 1 ? "feature" : "features"}
      </span>
    </footer>
  );
}
