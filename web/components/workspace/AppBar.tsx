"use client";

// Top bar: logo, part name (click to rename), hand-tracking toggle, sync status, theme toggle.

import type { CSSProperties } from "react";
import EditableName from "./EditableName";
import { MoonIcon, SunIcon } from "./icons";
import type { Theme, Tokens } from "./theme";
import type { HandState } from "./useHandState";
import type { SyncStatus } from "./useSceneSync";

const STATUS_COLOR: Record<SyncStatus, string> = { live: "#16a34a", polling: "#d97706", demo: "#64748b" };

export const badge: CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.06em",
  padding: "3px 9px",
  borderRadius: 999,
  border: "1px solid",
};

export default function AppBar({
  t,
  theme,
  onToggleTheme,
  status,
  handState,
  handsOn,
  onToggleHands,
  partName,
  onRename,
}: {
  t: Tokens;
  theme: Theme;
  onToggleTheme: () => void;
  status: SyncStatus;
  handState: HandState;
  handsOn: boolean;
  onToggleHands: () => void;
  /** The part name (undefined = "Untitled part"). It names the Onshape document and print files. */
  partName: string | undefined;
  onRename: (name: string) => void;
}) {
  return (
    <header
      style={{
        height: 44,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 14px",
        background: t.appBar,
        borderBottom: `1px solid ${t.border}`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div
          style={{
            width: 22,
            height: 22,
            borderRadius: 5,
            background: t.accent,
            display: "grid",
            placeItems: "center",
            color: "#fff",
            fontWeight: 800,
            fontSize: 13,
          }}
        >
          F
        </div>
        <span style={{ fontWeight: 700, letterSpacing: "0.04em" }}>FORGE</span>
      </div>

      <div style={{ fontSize: 13, color: t.muted }}>
        <EditableName t={t} name={partName} onRename={onRename} style={{ color: partName ? t.text : t.muted }} />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {handsOn && handState.tracking && (
          <span style={{ ...badge, color: t.accent, borderColor: t.accent }}>
            ✋ {handState.gesture === "none" ? "TRACKING" : handState.gesture.toUpperCase()}
          </span>
        )}
        <button
          onClick={onToggleHands}
          title={handsOn ? "Turn hand tracking off (stops the camera)" : "Turn hand tracking on"}
          style={{
            ...badge,
            cursor: "pointer",
            background: handsOn ? t.accentBg : "transparent",
            color: handsOn ? t.accent : t.muted,
            borderColor: handsOn ? t.accent : t.border,
          }}
        >
          ✋ HANDS {handsOn ? "ON" : "OFF"}
        </button>
        <span style={{ ...badge, color: STATUS_COLOR[status], borderColor: STATUS_COLOR[status] }}>
          ● {status.toUpperCase()}
        </span>
        <button
          onClick={onToggleTheme}
          title={theme === "light" ? "Dark theme" : "Light theme"}
          style={{
            display: "grid",
            placeItems: "center",
            width: 32,
            height: 32,
            borderRadius: 6,
            border: `1px solid ${t.border}`,
            background: "transparent",
            color: t.text,
            cursor: "pointer",
          }}
        >
          {theme === "light" ? <MoonIcon /> : <SunIcon />}
        </button>
      </div>
    </header>
  );
}
