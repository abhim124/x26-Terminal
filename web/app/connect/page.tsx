import type { Metadata } from "next";
import Link from "next/link";
import McpUrl from "./CopyButton";

export const metadata: Metadata = { title: "Connect VoiceOS · Forge", description: "Use Forge by voice: add it to VoiceOS in one paste." };

// Everything a first-time visitor needs: VoiceOS installed, then one URL pasted into it.
export default function ConnectPage() {
  return (
    <div style={shell}>
    <main style={page}>
      <Link href="/" style={{ color: "#6b7280", textDecoration: "none", fontSize: 14 }}>← Back to Forge</Link>
      <h1 style={{ fontSize: 32, margin: "16px 0 8px" }}>Use Forge by voice</h1>
      <p style={{ color: "#4b5563", marginTop: 0 }}>All you need is VoiceOS. Forge runs on this site; nothing else to install.</p>

      <ol style={{ paddingLeft: 20, lineHeight: 1.7 }}>
        <li>
          Install <strong>VoiceOS</strong> (voiceos.com) and sign in.
        </li>
        <li>
          In VoiceOS open <strong>Apps → Custom → Create</strong>, paste this URL and press <strong>Generate</strong>:
          <McpUrl />
        </li>
        <li>
          Make sure the new app is switched on, keep this page open, and hold your Agent shortcut to talk.
        </li>
      </ol>

      <Link href="/" style={openForge}>Open Forge →</Link>

      <h2 style={{ fontSize: 20, marginTop: 32 }}>Try saying</h2>
      <ul style={{ lineHeight: 1.8, paddingLeft: 20 }}>
        <li>“Design a headphone stand” … “Yes”</li>
        <li>“How much would it weigh in aluminum and steel?”</li>
        <li>“Make the base half the surface area but keep the same weight”</li>
        <li>“Export to Onshape” · “Print a test fit in Bambu Studio”</li>
        <li>“Undo” · “What’s in the model” · “Start over”</li>
      </ul>
      <p style={{ color: "#6b7280", fontSize: 14 }}>
        Forge reads back every add, build or clear before doing it; answer “Yes” to go ahead. When you export or print,
        an “Open in Onshape” or “Open in Bambu Studio” button appears on the Forge page. Everyone using this site shares
        one model.
      </p>
    </main>
    </div>
  );
}

// Its own light surface: the site body can be dark (theme), and this page uses dark text.
const shell: React.CSSProperties = { minHeight: "100vh", background: "#ffffff", colorScheme: "light" };
const openForge: React.CSSProperties = { display: "inline-block", marginTop: 8, background: "#111827", color: "#fff", borderRadius: 10, padding: "12px 18px", fontWeight: 600, textDecoration: "none" };
const page: React.CSSProperties = { maxWidth: 680, margin: "0 auto", padding: "48px 16px", font: "16px/1.5 var(--font-geist-sans), system-ui, sans-serif", color: "#111827" };
