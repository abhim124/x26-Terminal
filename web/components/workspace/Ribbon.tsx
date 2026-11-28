"use client";

// Fusion-style ribbon: SOLID tab with CREATE and MODIFY groups.
// Buttons call back into page.tsx, which talks to the API.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { SHAPE_TYPE_LABEL, type ShapeType } from "@/lib/geometry";
import { ExportIcon, PrintIcon, ShapeIcon, TrashIcon, UndoIcon } from "./icons";
import type { Tokens } from "./theme";

// "Print": open the model straight in a slicer, or download it. The slicer fetches the file from this
// site's public /api/print route, so this works on the deployed site (not on localhost).
// The file name follows the part name (the slicer names the downloaded file after the URL).
const printStem = (name?: string) =>
  (name ?? "").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "forge-model";
const slicerLink = (scheme: string, path: string) => {
  const file = encodeURIComponent(`${window.location.origin}${path}`);
  // Bambu Studio registers bambustudioopen:// on macOS and bambustudio://open?file= on Windows/Linux.
  if (scheme === "bambustudio" && /Mac/i.test(navigator.userAgent)) return `bambustudioopen://${file}`;
  return `${scheme}://open?file=${file}`;
};

function PrintMenu({ t, button, partName }: { t: Tokens; button: CSSProperties; partName?: string }) {
  const PRINT_FILE_3MF = `/api/print/${encodeURIComponent(printStem(partName))}.3mf`;
  const PRINT_FILE_STL = `/api/print/${encodeURIComponent(printStem(partName))}.stl`;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const go = (href: string) => {
    setOpen(false);
    window.location.href = href; // custom schemes hand off to the slicer; /api links download
  };
  const item: CSSProperties = {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "8px 12px",
    border: "none",
    background: "transparent",
    color: t.text,
    fontSize: 13,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button style={button} onClick={() => setOpen((v) => !v)} title="3D print: open in a slicer or download">
        <span style={{ color: t.accent, display: "flex" }}>
          <PrintIcon />
        </span>
        Print ▾
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            marginTop: 4,
            zIndex: 20,
            minWidth: 210,
            padding: 4,
            borderRadius: 8,
            border: `1px solid ${t.border}`,
            background: t.appBar,
            boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
          }}
        >
          <button role="menuitem" style={item} onClick={() => go(slicerLink("bambustudio", PRINT_FILE_3MF))}>
            Open in Bambu Studio
          </button>
          <button role="menuitem" style={item} onClick={() => go(slicerLink("orcaslicer", PRINT_FILE_3MF))}>
            Open in OrcaSlicer
          </button>
          <div style={{ height: 1, background: t.border, margin: "4px 0" }} />
          <button role="menuitem" style={item} onClick={() => go(PRINT_FILE_3MF)}>
            Download 3MF
          </button>
          <button role="menuitem" style={item} onClick={() => go(PRINT_FILE_STL)}>
            Download STL
          </button>
        </div>
      )}
    </div>
  );
}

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
  partName,
}: {
  t: Tokens;
  onCreate: (type: ShapeType) => void;
  onUndo: () => void;
  /** Deletes the selected part; disabled when nothing is selected. */
  onDelete: () => void;
  selectedName: string | null;
  onExportOnshape: () => void;
  exporting: boolean;
  /** Names the print files. */
  partName?: string;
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
          <PrintMenu t={t} button={button} partName={partName} />
        </Group>
      </div>
    </div>
  );
}
