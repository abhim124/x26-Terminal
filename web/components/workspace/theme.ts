// Colour tokens for the workspace chrome (Fusion 360-inspired).
// The 3D viewport has its own matching palette in components/Viewer.tsx (LOOKS).

export type Theme = "light" | "dark";

export const THEMES = {
  light: {
    appBar: "#ffffff",
    ribbon: "#f4f5f7",
    panel: "#fbfbfc",
    border: "#d9dde3",
    text: "#1f2933",
    muted: "#6b7684",
    accent: "#0696d7",
    accentBg: "rgba(6,150,215,0.12)",
    flashBg: "rgba(6,150,215,0.28)",
    hole: "#e5484d",
    floating: "rgba(255,255,255,0.92)",
  },
  dark: {
    appBar: "#1e2126",
    ribbon: "#26292f",
    panel: "#23262b",
    border: "#3a3f47",
    text: "#e6e8eb",
    muted: "#9aa3ad",
    accent: "#2aa6e0",
    accentBg: "rgba(42,166,224,0.18)",
    flashBg: "rgba(42,166,224,0.36)",
    hole: "#f06a6e",
    floating: "rgba(35,38,43,0.92)",
  },
} as const;

export type Tokens = (typeof THEMES)[Theme];

export const FONT = "var(--font-geist-sans), system-ui, sans-serif";
