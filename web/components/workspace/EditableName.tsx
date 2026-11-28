"use client";

// The part name, editable in place: click it (or double-click, see `trigger`), type, Enter to save,
// Esc to cancel. An empty name goes back to "Untitled part". Saving goes through PATCH /api/scene.

import { useState, type CSSProperties } from "react";
import type { Tokens } from "./theme";

export const UNTITLED = "Untitled part";
const MAX = 80;

export default function EditableName({
  t,
  name,
  onRename,
  style,
  trigger = "click",
}: {
  t: Tokens;
  name: string | undefined;
  onRename: (name: string) => void;
  style?: CSSProperties;
  trigger?: "click" | "doubleClick";
}) {
  const [draft, setDraft] = useState<string | null>(null); // null = not editing
  const shown = name?.trim() || UNTITLED;

  const start = () => setDraft(name ?? "");
  const finish = (save: boolean) => {
    if (save && draft !== null && draft.trim() !== (name ?? "")) onRename(draft.trim());
    setDraft(null);
  };

  if (draft !== null) {
    return (
      <input
        autoFocus
        value={draft}
        maxLength={MAX}
        placeholder={UNTITLED}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(true);
          else if (e.key === "Escape") finish(false);
          e.stopPropagation(); // keep Delete / Backspace from deleting the selected part
        }}
        style={{
          font: "inherit",
          color: t.text,
          background: t.panel,
          border: `1px solid ${t.accent}`,
          borderRadius: 4,
          padding: "1px 6px",
          outline: "none",
          minWidth: 160,
          ...style,
        }}
      />
    );
  }

  return (
    <span
      role="button"
      tabIndex={0}
      title={trigger === "click" ? "Click to rename the part" : "Double-click to rename the part"}
      onClick={trigger === "click" ? start : undefined}
      onDoubleClick={trigger === "doubleClick" ? start : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "F2") {
          e.preventDefault();
          start();
        }
      }}
      style={{
        cursor: trigger === "click" ? "text" : "default",
        borderRadius: 4,
        padding: "1px 6px",
        border: "1px solid transparent",
        fontStyle: name?.trim() ? "normal" : "italic",
        ...style,
      }}
      onMouseEnter={(e) => (e.currentTarget.style.borderColor = t.border)}
      onMouseLeave={(e) => (e.currentTarget.style.borderColor = "transparent")}
    >
      {shown}
    </span>
  );
}
