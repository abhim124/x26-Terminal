# Forge — project contract

Terminal X26 build. Voice (VoiceOS) + hands (MediaPipe) controlling a browser CAD modeller.
Every Claude Code session on this team reads this file. Build against these shapes exactly.
Do not change the contract without telling the whole team.

## Stack

- `web/` — Next.js (App Router, TypeScript), deployed on Vercel. Holds the viewer, hand tracking and API routes.
- `integration/` — VoiceOS integration (manifest + MCP server, run with bun on the demo Mac).
- Supabase — one table, `scene`, one row (`id = 1`), column `data` (jsonb).
- Three.js via `@react-three/fiber` + `@react-three/drei`. Hole cuts via `three-bvh-csg`.

## Units and axes

- All sizes and positions are millimetres.
- Y is up (Three.js default). The grid lies on the X–Z plane at y = 0.
- `position` is the centre of the shape.
- `rotation` is in degrees, applied X then Y then Z.

## Scene format

```json
{
  "name": "Headphone stand",
  "shapes": [
    {
      "id": "s1",
      "name": "Base plate",
      "type": "box",
      "dims": { "x": 100, "y": 20, "z": 60 },
      "position": [0, 10, 0],
      "rotation": [0, 0, 0],
      "color": "#9ca3af",
      "op": "add"
    }
  ]
}
```

| Field | Values |
| --- | --- |
| `type` | `box`, `cylinder`, `sphere`, `cone`, `pyramid` |
| `dims` | box: `{x, y, z}` · cylinder and cone: `{radius, height}` · sphere: `{radius}` · pyramid: `{x, y, z}` (rectangular base x by z, height y, apex up; `position` is the centre of its bounding box) |
| `op` | `add` (solid) or `subtract` (hole cut from every `add` shape it overlaps) |
| `name` | Short human label, shown in the feature list and used by voice ("the base plate") |
| top-level `name` | Optional part name (missing = "Untitled part"). Names the Onshape document and the print files. Reset clears it. |

Shape order = feature list order. Undo removes the last shape.

## API (Next.js route handlers in `web/app/api/`)

| Method | Route | Body | Returns |
| --- | --- | --- | --- |
| GET | `/api/scene` | — | the scene |
| PATCH | `/api/scene` | `{ name }` (`""` clears it) | the scene, with the part renamed |
| POST | `/api/shapes` | shape without `id` | the created shape (server assigns `id`) |
| PATCH | `/api/shapes/:id` | any of `name, dims, position, rotation, color, op` | the updated shape |
| DELETE | `/api/shapes/:id` | — | `{ ok: true }` |
| POST | `/api/undo` | — | the removed shape, or `{ ok: false }` if empty |
| POST | `/api/reset` | — | empty scene (demo reset) |

Errors return `{ error: "message" }` with a 4xx status. CORS is open (the VoiceOS integration calls from the Mac).

## Live updates

The viewer subscribes to Supabase realtime on `scene`. If realtime fails, it polls `GET /api/scene` every 500 ms. The viewer never writes to Supabase directly; all writes go through the API.

## Hands to viewer (browser events)

```ts
window.dispatchEvent(new CustomEvent("hand-rotate", { detail: { dx, dy } })); // radians
window.dispatchEvent(new CustomEvent("hand-zoom",   { detail: { factor } }));  // 1.0 = no change, >1 zooms in
window.dispatchEvent(new CustomEvent("hand-state",  { detail: { tracking: boolean, gesture: "none" | "rotate" | "zoom" } }));
```

Mouse orbit controls stay on at all times as the fallback.

## File ownership (stay in your files to avoid merge conflicts)

| Owner | Files |
| --- | --- |
| Comp sci lead | `integration/**`, `web/app/api/**`, `web/lib/scene-store.ts`, `web/lib/supabase.ts` |
| Kizi | `web/components/HandControls.tsx`, `web/lib/gestures.ts` |
| Nithin | `web/components/Viewer.tsx`, `web/components/FeatureList.tsx`, `web/lib/geometry.ts`, `web/lib/export.ts`, `web/app/page.tsx` layout |

## Rules

- Never commit secrets. Keys live in `.env.local` (git-ignored) and in Vercel env vars.
- Commit small and often. `git pull --rebase` before every push.
- Nothing built before 10:00 Nov 28 goes in this repo.
