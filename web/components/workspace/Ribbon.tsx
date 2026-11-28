"use client";

// Fusion-style ribbon: SOLID tab with CREATE and MODIFY groups.
// Buttons call back into page.tsx, which talks to the API.

import type { CSSProperties, ReactNode } from "react";
import { SHAPE_TYPE_LABEL, type ShapeType } from "@/lib/geometry";
import { ExportIcon, ShapeIcon, TrashIcon, UndoIcon } from "./icons";
import type { Tokens } from "./theme";

const CREATE_TYPES: ShapeType[] = ["box", "cylinder", "sphere", "cone"];

function Group({ label, t, children }: { label: string; t: Tokens; children: ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "0 10px",
        borderRight: `1px solid ${t.border}`,
      }}
    >
      <div style={{ display: "flex", gap: 2 }}>{children}</div>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", color: t.muted, marginTop: 2 }}>
        {label}
      </div>
    </div>
  );
}

export default function Ribbon({
  t,
  onCreate,
  onUndo,
  onDelete,
  selectedName,
  onExportOnshape,
  exporting,
}: {
  t: Tokens;
  onCreate: (type: ShapeType) => void;
  onUndo: () => void;
  /** Deletes the selected part; disabled when nothing is selected. */
  onDelete: () => void;
  selectedName: string | null;
  onExportOnshape: () => void;
  exporting: boolean;
}) {
  const button: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 2,
    padding: "4px 8px",
    minWidth: 52,
    border: "1px solid transparent",
    borderRadius: 4,
    background: "transparent",
    color: t.text,
    fontSize: 11,
    cursor: "pointer",
  };

  return (
    <div style={{ background: t.ribbon, borderBottom: `1px solid ${t.border}`, flexShrink: 0 }}>
      <div style={{ display: "flex", gap: 18, padding: "0 14px", fontSize: 12, fontWeight: 700, letterSpacing: "0.06em" }}>
        <span style={{ padding: "6px 2px", color: t.accent, borderBottom: `2px solid ${t.accent}` }}>SOLID</span>
      </div>
      <div style={{ display: "flex", alignItems: "stretch", padding: "6px 4px" }}>
        <Group label="CREATE" t={t}>
          {CREATE_TYPES.map((type) => (
            <button
              key={type}
              style={button}
              onClick={() => onCreate(type)}
              title={`Create ${SHAPE_TYPE_LABEL[type]}`}
            >
              <span style={{ color: t.accent, display: "flex" }}>
                <ShapeIcon type={type} />
              </span>
              {SHAPE_TYPE_LABEL[type]}
            </button>
          ))}
        </Group>
        <Group label="MODIFY" t={t}>
          <button style={button} onClick={onUndo} title="Undo last feature">
            <UndoIcon />
            Undo
          </button>
          <button
            style={{
              ...button,
              color: selectedName ? t.hole : t.muted,
              opacity: selectedName ? 1 : 0.45,
              cursor: selectedName ? "pointer" : "not-allowed",
            }}
            onClick={onDelete}
            disabled={!selectedName}
            title={selectedName ? `Delete ${selectedName} (Delete key)` : "Select a part to delete it"}
          >
            <TrashIcon />
            Delete
          </button>
        </Group>
        <Group label="EXPORT" t={t}>
          <button
            style={{ ...button, opacity: exporting ? 0.6 : 1, cursor: exporting ? "progress" : "pointer" }}
            onClick={onExportOnshape}
            disabled={exporting}
            title="Rebuild this model as real solids in a new Onshape document"
          >
            <span style={{ color: t.accent, display: "flex" }}>
              <ExportIcon />
            </span>
            {exporting ? "Sending…" : "Onshape"}
          </button>
        </Group>
      </div>
    </div>
  );
}
