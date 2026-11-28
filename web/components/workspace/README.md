# Viewer / workspace — file map (owner: Nithin)

Everything you see on the page except the webcam preview. Build against `CLAUDE.md`.

| File | What it does |
| --- | --- |
| `app/page.tsx` | Layout and UI state (theme, selection, hands on/off). Ribbon buttons call the API here. |
| `components/Viewer.tsx` | 3D viewport: shapes, grid, ViewCube, labels. Listens for `hand-rotate`, `hand-zoom`, `viewer-command`. |
| `components/FeatureList.tsx` | Left panel: BROWSER tree (Bodies / Holes) and PROPERTIES of the selected feature. |
| `lib/geometry.ts` | Shape types, `TEST_SCENE`, Three.js geometry builders, `formatDims`. Pure, no React. |
| `workspace/useSceneSync.ts` | Loads the scene: `GET /api/scene`, then Supabase realtime, with polling as fallback. |
| `workspace/useHandState.ts` | Listens for `hand-state` from HandControls. |
| `workspace/AppBar.tsx` | Top bar: status badge (LIVE / POLLING / DEMO), HANDS ON/OFF, theme toggle. |
| `workspace/Ribbon.tsx` | CREATE (Box, Cylinder, Sphere, Cone) and MODIFY (Undo). |
| `workspace/NavBar.tsx` | Fit, Zoom in, Zoom out (bottom centre of the viewport). |
| `workspace/Timeline.tsx` | Feature history along the bottom, oldest to newest. |
| `workspace/theme.ts` | Light / dark colour tokens. |
| `workspace/icons.tsx` | Inline SVG icons. |

## How data flows

```
voice / ribbon ──POST/PATCH/DELETE──▶ /api/*  ──▶ Supabase `scene` row
                                                     │ realtime (or 500 ms poll)
                                                     ▼
                                     useSceneSync ──▶ page.tsx ──▶ Viewer / FeatureList / Timeline
HandControls ──hand-rotate / hand-zoom / hand-state──▶ Viewer (camera) + AppBar (badge)
```

## Status badge

- **LIVE**: Supabase realtime connected. A 3 s safety poll is still running.
- **POLLING**: API reachable, realtime not connected. Polls every 500 ms.
- **DEMO**: API not reachable. Shows `TEST_SCENE` and switches over by itself once the API answers.

## Quick tests (browser console)

```js
window.dispatchEvent(new CustomEvent("hand-rotate", { detail: { dx: 0.3, dy: 0.1 } }))
window.dispatchEvent(new CustomEvent("hand-zoom",   { detail: { factor: 1.2 } }))
window.dispatchEvent(new CustomEvent("viewer-command", { detail: { action: "fit" } }))
```
