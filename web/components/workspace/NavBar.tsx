"use client";

// Floating navigation bar, bottom centre of the viewport: Fit, Zoom in, Zoom out.
// Zoom reuses the contract's `hand-zoom` event; Fit uses the viewer's own `viewer-command` event.

import type { CSSProperties } from "react";
import { FitIcon, ZoomInIcon, ZoomOutIcon } from "./icons";
import type { Tokens } from "./theme";

const fit = () => window.dispatchEvent(new CustomEvent("viewer-command", { detail: { action: "fit" } }));
const zoom = (factor: number) => window.dispatchEvent(new CustomEvent("hand-zoom", { detail: { factor } }));

export default function NavBar({
  t,
  mirrorAvailable = false,
  mirrorOn = false,
  onToggleMirror,
}: {
  t: Tokens;
  /** True when the linked Onshape model has geometry Forge can't represent. */
  mirrorAvailable?: boolean;
  mirrorOn?: boolean;
  onToggleMirror?: () => void;
}) {
  const button: CSSProperties = {
    display: "grid",
    placeItems: "center",
    width: 32,
    height: 32,
    borderRadius: 6,
    border: "none",
    background: "transparent",
    color: t.text,
    cursor: "pointer",
  };

  return (
    <div
      style={{
        position: "absolute",
        left: "50%",
        bottom: 16,
        transform: "translateX(-50%)",
        display: "flex",
        gap: 2,
        padding: 4,
        borderRadius: 8,
        border: `1px solid ${t.border}`,
        background: t.floating,
        boxShadow: "0 2px 10px rgba(0,0,0,0.12)",
      }}
    >
      <button style={button} onClick={fit} title="Fit to all">
        <FitIcon />
      </button>
      <button style={button} onClick={() => zoom(1.25)} title="Zoom in">
        <ZoomInIcon />
      </button>
      <button style={button} onClick={() => zoom(0.8)} title="Zoom out">
        <ZoomOutIcon />
      </button>
      {mirrorAvailable && (
        <button
          style={{
            ...button,
            width: "auto",
            padding: "0 10px",
            fontSize: 12,
            fontWeight: 600,
            color: mirrorOn ? t.accent : t.text,
            background: mirrorOn ? t.accentBg : "transparent",
          }}
          onClick={onToggleMirror}
          title={mirrorOn ? "Show Forge's editable shapes" : "Show the exact Onshape geometry (fillets etc.)"}
        >
          {mirrorOn ? "Onshape view" : "Forge view"}
        </button>
      )}
    </div>
  );
}
