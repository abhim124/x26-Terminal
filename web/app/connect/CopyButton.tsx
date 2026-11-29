"use client";

import { useState, useSyncExternalStore } from "react";

const PROD = "https://web-roan-ten-19.vercel.app/api/mcp";
const noop = () => () => {};

// The MCP URL for THIS deployment (prod or preview), with a copy button.
export default function McpUrl() {
  // This deployment's own origin in the browser; the production URL while rendering on the server.
  const url = useSyncExternalStore(noop, () => `${window.location.origin}/api/mcp`, () => PROD);
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "8px 0 4px", flexWrap: "wrap" }}>
      <code style={{ background: "#f3f4f6", padding: "8px 10px", borderRadius: 8, fontSize: 14, wordBreak: "break-all" }}>{url}</code>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            /* clipboard blocked: the URL is selectable */
          }
        }}
        style={{ background: "#2563eb", color: "#fff", border: 0, borderRadius: 8, padding: "8px 12px", fontWeight: 600, cursor: "pointer" }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
