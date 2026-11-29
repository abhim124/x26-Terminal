"use client";

// Shows what the hosted voice tools ask this page to open ("Open in Onshape", "Open in Bambu Studio").
// Hosted Forge (/api/mcp) has no Mac to open apps on, and browsers block pop-ups that a page didn't
// get a click for, so the voice command leaves an action in /api/remote/action and this card offers
// the one click. Also a small "Connect VoiceOS" link for first-time visitors.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Action = { id: string; kind: "onshape" | "slicer"; label: string; url: string; file?: string; at: number };

const POLL_MS = 2000;
const FRESH_MS = 3 * 60 * 1000; // ignore actions older than this when the page opens

export default function RemoteActions() {
  const [action, setAction] = useState<Action | null>(null);
  const seen = useRef<string | null>(null);
  const openedAt = useRef<number>(0);

  useEffect(() => {
    openedAt.current = Date.now();
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch("/api/remote/action", { cache: "no-store" });
        const { action: a } = (await res.json()) as { action: Action | null };
        if (a && a.id !== seen.current && Date.now() - a.at < FRESH_MS && a.at > openedAt.current - FRESH_MS) {
          seen.current = a.id;
          setAction(a);
        }
      } catch {
        /* offline: try again next tick */
      }
      if (!stop) timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  const open = () => {
    if (!action) return;
    if (action.kind === "onshape") window.open(action.url, "_blank", "noopener");
    else window.location.href = action.url; // bambustudioopen:// / orcaslicer:// hands off to the app
    setAction(null);
  };

  return (
    <>
      {action && (
        <div role="status" style={card}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{action.kind === "onshape" ? "Your model is in Onshape" : "Ready to print"}</div>
          <div style={{ opacity: 0.75, marginBottom: 10 }}>
            {action.kind === "onshape" ? "Open the new Onshape document." : "Open it in your slicer, then press Slice and Print."}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" onClick={open} style={primary}>{action.label}</button>
            {action.file && (
              <a href={action.file} style={secondary} download>
                Download file
              </a>
            )}
            <button type="button" onClick={() => setAction(null)} style={secondary}>Dismiss</button>
          </div>
        </div>
      )}
      <Link href="/connect" style={connect} title="Use Forge by voice with VoiceOS">
        Connect VoiceOS
      </Link>
    </>
  );
}

const card: React.CSSProperties = {
  position: "fixed", left: 12, bottom: 48, zIndex: 1000, maxWidth: 340, padding: "14px 16px", // clear of the webcam preview (bottom right)
  background: "#111827", color: "#f9fafb", borderRadius: 12, boxShadow: "0 10px 30px rgba(0,0,0,.25)",
  font: "14px/1.4 var(--font-geist-sans), system-ui, sans-serif",
};
const primary: React.CSSProperties = {
  background: "#2563eb", color: "#fff", border: 0, borderRadius: 8, padding: "8px 12px", fontWeight: 600, cursor: "pointer",
};
const secondary: React.CSSProperties = {
  background: "transparent", color: "#d1d5db", border: "1px solid #374151", borderRadius: 8, padding: "8px 12px",
  cursor: "pointer", textDecoration: "none",
};
const connect: React.CSSProperties = {
  position: "fixed", left: 12, bottom: 12, zIndex: 999, padding: "6px 10px", borderRadius: 999, fontSize: 12,
  background: "rgba(17,24,39,.85)", color: "#f9fafb", textDecoration: "none", font: "12px var(--font-geist-sans), system-ui, sans-serif",
};
