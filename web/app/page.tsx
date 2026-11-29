"use client";

// Forge workspace: layout + UI state. The pieces live in:
//   components/Viewer.tsx            3D viewport (shapes, ViewCube, hand-rotate/zoom → camera)
//   components/FeatureList.tsx       left panel: BROWSER tree + PROPERTIES
//   components/workspace/*           app bar, ribbon, nav bar, timeline, theme, icons, hooks
//   components/HandControls.tsx      Kizi: webcam + MediaPipe → hand events
//   lib/geometry.ts                  shape types + Three.js geometry builders
// Scene data comes from useSceneSync (API + Supabase realtime). Writes go through /api only.

import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { SHAPE_TYPE_LABEL, type ShapeType } from "@/lib/geometry";
import FeatureList from "@/components/FeatureList";
import HandControls from "@/components/HandControls";
import AppBar from "@/components/workspace/AppBar";
import NavBar from "@/components/workspace/NavBar";
import ActionCaption from "@/components/workspace/ActionCaption";
import Ribbon from "@/components/workspace/Ribbon";
import Timeline from "@/components/workspace/Timeline";
import { FONT, THEMES, type Theme } from "@/components/workspace/theme";
import { useHandState } from "@/components/workspace/useHandState";
import { ONSHAPE_SYNC_EVENT, useOnshapeSync } from "@/components/workspace/useOnshapeSync";
import { REFRESH_EVENT, useSceneSync } from "@/components/workspace/useSceneSync";

// WebGL must never be server-rendered.
const Viewer = dynamic(() => import("@/components/Viewer"), { ssr: false });

// Starting sizes for the ribbon's Create buttons (mm). Voice is the main way in; these are a manual fallback.
const CREATE_DEFAULTS: Record<ShapeType, { dims: object; position: [number, number, number] }> = {
  box: { dims: { x: 50, y: 50, z: 50 }, position: [0, 25, 0] },
  cylinder: { dims: { radius: 20, height: 60 }, position: [0, 30, 0] },
  sphere: { dims: { radius: 25 }, position: [0, 25, 0] },
  cone: { dims: { radius: 25, height: 60 }, position: [0, 30, 0] },
  pyramid: { dims: { x: 60, y: 50, z: 40 }, position: [0, 25, 0] },
};

export default function Home() {
  const { scene, status, flashId } = useSceneSync();
  const handState = useHandState();
  const [theme, setTheme] = useState<Theme>("light");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [handsOn, setHandsOn] = useState(true);
  const [toast, setToast] = useState<{ text: string; href?: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [mirrorChoice, setMirrorChoice] = useState<boolean | null>(null); // null = automatic
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const t = THEMES[theme];

  const shapes = scene.shapes;
  const newestId = shapes.length ? shapes[shapes.length - 1].id : null;

  // ---------- API actions ----------

  const showToast = (text: string, href?: string) => {
    setToast({ text, href });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), href ? 10000 : 3000);
  };

  // Onshape → Forge: edits made in the linked Onshape document come back into the scene.
  const { extraFeatures, mirrorStl } = useOnshapeSync((changes) => {
    const first = changes[0];
    showToast(
      changes.length === 1
        ? `From Onshape: ${first.name} ${first.what}`
        : `From Onshape: ${changes.length} parts updated (${changes.map((c) => c.name).join(", ")})`,
    );
  });
  // Onshape view: automatic when Onshape has geometry Forge can't represent, unless the user chose.
  const mirrorAvailable = !!mirrorStl && extraFeatures > 0;
  const mirrorOn = mirrorAvailable && (mirrorChoice ?? true);

  const request = async (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => {
    try {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error ?? `HTTP ${res.status}`);
      }
      window.dispatchEvent(new Event(REFRESH_EVENT)); // show the change without waiting for the next poll
      return true;
    } catch (e) {
      showToast(
        status === "demo"
          ? "API isn't running yet: showing the demo scene."
          : `Request failed: ${(e as Error).message}`,
      );
      return false;
    }
  };
  const post = (url: string, body?: unknown) => request("POST", url, body);

  const selected = shapes.find((s) => s.id === selectedId) ?? null;

  // Rename the part (app bar or browser). The name becomes the Onshape document and print file names.
  const renamePart = async (name: string) => {
    if (await request("PATCH", "/api/scene", { name })) showToast(name ? `Renamed to ${name}` : "Name cleared");
  };

  // Delete the selected part (ribbon button or Delete / Backspace key).
  const deleteSelected = async () => {
    if (!selected) return;
    const name = selected.name || selected.id;
    if (await request("DELETE", `/api/shapes/${encodeURIComponent(selected.id)}`)) {
      setSelectedId(null);
      showToast(`Deleted ${name}`);
    }
  };
  const deleteRef = useRef(deleteSelected);
  useEffect(() => {
    deleteRef.current = deleteSelected;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        void deleteRef.current();
      } else if (e.key === "Escape") {
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const createShape = (type: ShapeType) => {
    const count = shapes.filter((s) => s.type === type).length + 1;
    void post("/api/shapes", {
      name: `${SHAPE_TYPE_LABEL[type]} ${count}`,
      type,
      ...CREATE_DEFAULTS[type],
      rotation: [0, 0, 0],
      color: "#9ca3af",
      op: "add",
    });
  };

  // Export: rebuild the model as real solids in a new Onshape document and open it.
  // The tab is opened synchronously on click (popup blockers allow that), then pointed at Onshape.
  const exportToOnshape = async () => {
    if (exporting) return;
    const tab = window.open("", "_blank");
    try {
      tab?.document.write(
        `<title>Sending to Onshape…</title><body style="font:16px system-ui;padding:32px;color:#1f2933">Sending your model to Onshape…</body>`,
      );
    } catch {
      /* ignore */
    }
    setExporting(true);
    showToast("Sending your model to Onshape…");
    try {
      const res = await fetch("/api/export/onshape", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // In DEMO mode the server has no scene, so send what's on screen.
        body: JSON.stringify(status === "demo" ? { scene } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string; fallback?: boolean };
      if (!res.ok || !data.url) throw new Error(data.error ?? `HTTP ${res.status}`);
      window.dispatchEvent(new Event(ONSHAPE_SYNC_EVENT)); // start syncing Onshape edits straight away
      if (tab && !tab.closed) tab.location.href = data.url;
      else window.open(data.url, "_blank");
      showToast(
        data.fallback
          ? "Code is in Onshape: open the Forge feature to build it"
          : "Opened in Onshape",
        data.url,
      );
    } catch (e) {
      tab?.close();
      showToast(`Export failed: ${(e as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  // ---------- Layout ----------

  return (
    <div style={{ ...styles.root, background: t.panel, color: t.text }}>
      <AppBar
        t={t}
        theme={theme}
        onToggleTheme={() => setTheme((m) => (m === "light" ? "dark" : "light"))}
        status={status}
        handState={handState}
        handsOn={handsOn}
        onToggleHands={() => setHandsOn((v) => !v)}
        partName={scene.name}
        onRename={(name) => void renamePart(name)}
      />

      <Ribbon
        t={t}
        onCreate={createShape}
        onUndo={() => void post("/api/undo")}
        onDelete={() => void deleteSelected()}
        selectedName={selected ? selected.name || selected.id : null}
        onExportOnshape={() => void exportToOnshape()}
        exporting={exporting}
        partName={scene.name}
      />

      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <FeatureList
          t={t}
          shapes={shapes}
          selectedId={selectedId}
          flashId={flashId}
          onSelect={setSelectedId}
          partName={scene.name}
          onRename={(name) => void renamePart(name)}
        />

        <main style={{ flex: 1, position: "relative", minWidth: 0 }}>
          <Viewer
            shapes={shapes}
            selectedId={selectedId}
            newestId={newestId}
            onSelect={setSelectedId}
            theme={theme}
            mirrorStl={mirrorOn ? mirrorStl : null}
          />
          <NavBar
            t={t}
            mirrorAvailable={mirrorAvailable}
            mirrorOn={mirrorOn}
            onToggleMirror={() => setMirrorChoice(!mirrorOn)}
          />

          {/* HandControls positions itself with position: fixed (right/bottom 16). The transform on
              this box makes it the containing block, so the webcam sits inside the viewport instead
              of over the timeline. Unmounting it (HANDS OFF) stops the camera. */}
          {handsOn && (
            <div style={styles.handSlot}>
              <HandControls theme={theme} />
            </div>
          )}

          <ActionCaption shapes={shapes} t={t} />

          {toast && (
            <div style={{ ...styles.toast, background: t.floating, borderColor: t.border }}>
              {toast.text}
              {toast.href && (
                <a href={toast.href} target="_blank" rel="noreferrer" style={{ marginLeft: 10, color: t.accent, fontWeight: 600 }}>
                  Open ↗
                </a>
              )}
            </div>
          )}
        </main>
      </div>

      <Timeline t={t} shapes={shapes} selectedId={selectedId} flashId={flashId} onSelect={setSelectedId} />
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  root: {
    position: "fixed",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    fontFamily: FONT,
  },
  handSlot: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: 272, // 240 preview + 16 px margins
    height: 244, // 4:3 preview (180) + status bar (~24) + margins
    transform: "translateZ(0)", // containing block for HandControls' position: fixed
  },
  toast: {
    position: "absolute",
    top: 72, // below the action caption
    left: "50%",
    transform: "translateX(-50%)",
    padding: "8px 14px",
    borderRadius: 6,
    border: "1px solid",
    fontSize: 13,
    boxShadow: "0 2px 10px rgba(0,0,0,0.15)",
  },
};
