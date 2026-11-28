// Inline SVG icons for the workspace. They draw with currentColor, so set `color` on a parent.

import type { ReactNode } from "react";
import type { ShapeType } from "@/lib/geometry";

export function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function ShapeIcon({ type, size }: { type: ShapeType; size?: number }) {
  switch (type) {
    case "cylinder":
      return (
        <Icon size={size}>
          <ellipse cx="10" cy="5" rx="6" ry="2.4" />
          <path d="M4 5v10a6 2.4 0 0 0 12 0V5" />
        </Icon>
      );
    case "sphere":
      return (
        <Icon size={size}>
          <circle cx="10" cy="10" r="7" />
          <ellipse cx="10" cy="10" rx="7" ry="2.5" strokeDasharray="2 2" />
        </Icon>
      );
    case "cone":
      return (
        <Icon size={size}>
          <path d="M10 2.5 4 15M10 2.5 16 15" />
          <ellipse cx="10" cy="15" rx="6" ry="2.4" />
        </Icon>
      );
    case "box":
    default:
      return (
        <Icon size={size}>
          <path d="M10 2.5 17 6.5v7.5L10 18l-7-4V6.5Z" />
          <path d="M3 6.5 10 10.5l7-4M10 10.5V18" />
        </Icon>
      );
  }
}

export const UndoIcon = () => (
  <Icon>
    <path d="M7 4 3 8l4 4" />
    <path d="M3 8h9a4.5 4.5 0 0 1 0 9H8" />
  </Icon>
);

export const ExportIcon = () => (
  <Icon>
    <path d="M10 13V3M6 7l4-4 4 4" />
    <path d="M4 11v5h12v-5" />
  </Icon>
);

export const TrashIcon = () => (
  <Icon>
    <path d="M3.5 5.5h13M8 5.5V3.5h4v2" />
    <path d="M5 5.5 6 17h8l1-11.5M8.5 8.5v6M11.5 8.5v6" />
  </Icon>
);

export const PrintIcon = () => (
  <Icon>
    <path d="M3 4h14v4H3zM5 8v8h10V8" />
    <path d="M8 12h4M10 8v4" />
  </Icon>
);

export const FitIcon = () => (
  <Icon>
    <path d="M3 9.5 10 3l7 6.5" />
    <path d="M5 8v9h10V8" />
  </Icon>
);

export const ZoomInIcon = () => (
  <Icon>
    <circle cx="8.5" cy="8.5" r="5.5" />
    <path d="m13 13 4.5 4.5M6 8.5h5M8.5 6v5" />
  </Icon>
);

export const ZoomOutIcon = () => (
  <Icon>
    <circle cx="8.5" cy="8.5" r="5.5" />
    <path d="m13 13 4.5 4.5M6 8.5h5" />
  </Icon>
);

export const SunIcon = () => (
  <Icon size={18}>
    <circle cx="10" cy="10" r="3.5" />
    <path d="M10 1.5v2M10 16.5v2M1.5 10h2M16.5 10h2M4 4l1.4 1.4M14.6 14.6 16 16M4 16l1.4-1.4M14.6 5.4 16 4" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon size={18}>
    <path d="M16 12.5A7 7 0 0 1 7.5 4a7 7 0 1 0 8.5 8.5Z" />
  </Icon>
);

export const Chevron = ({ open }: { open: boolean }) => (
  <span
    style={{
      display: "inline-block",
      width: 12,
      transform: open ? "rotate(90deg)" : "none",
      transition: "transform 0.15s",
    }}
  >
    ▸
  </span>
);
