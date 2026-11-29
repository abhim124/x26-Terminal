# Forge

**CAD you control with your voice and your hands.**

2nd place out of 75 teams ($3,000) at **Terminal X26**, Toronto's YC-backed hackathon (Nov 28, 2026).
Built in a day for the prompt *"build a VoiceOS integration."*

**Live:** https://web-roan-ten-19.vercel.app · **Set up voice control:** https://web-roan-ten-19.vercel.app/connect

---

## What it does

Say *"design a headphone stand"* and Forge plans the parts, reads the plan back, and builds it in 3D when you say *"yes."* From there:

| Say or do | What happens |
| --- | --- |
| "Design a headphone stand" → "Yes" | Breaks the object into parts (base, post, hook) and builds them, stacked and named |
| Pinch and sweep, two-hand spread | Rotate and zoom the model with your hands (webcam, no mouse) |
| "How much would it weigh in aluminum and steel?" | Real volume from the geometry (holes cut, overlaps counted once) × material density |
| "Make the base half the surface area but keep the same weight" | Scales the footprint and solves the new thickness so the volume stays the same |
| "Cut a 22 mm hole front to back through the upright" | Boolean hole through one part, on the right axis |
| "Drill two 6 mm holes 35 either side of centre" | A mirrored pair in one command |
| "Export to Onshape" | A new Onshape document with every part rebuilt as real, editable solids (FeatureScript) |
| "Print a test fit in Bambu Studio" | A print-ready 3MF/STL opened in Bambu Studio (or OrcaSlicer) |
| "Undo" · "Delete that" · "What's in the model" · "Start over" | Recovery; adds, builds and clears always ask for a "yes" first |

Shapes: box, cylinder, sphere, cone, pyramid. All sizes in millimetres, Y up.

## Try it

All you need is [VoiceOS](https://voiceos.com).

1. Open https://web-roan-ten-19.vercel.app/connect and copy the MCP URL (`https://web-roan-ten-19.vercel.app/api/mcp`).
2. In VoiceOS: **Apps → Custom → Create**, paste the URL, press **Generate**, and switch the new app on.
3. Keep the Forge page open and hold your Agent shortcut to talk.

Everyone using the live site shares one model.

## How it works

```mermaid
flowchart LR
  V[VoiceOS Agent] -- MCP tool calls --> M[/api/mcp<br/>Forge voice tools/]
  M -- REST --> A[Next.js API<br/>/api/shapes, /api/scene, ...]
  A <--> S[(Supabase<br/>scene row)]
  S -- realtime / polling --> W[Viewer<br/>Three.js + MediaPipe hands]
  A --> O[Onshape<br/>FeatureScript export]
  A --> P[3MF / STL<br/>Bambu Studio, OrcaSlicer]
```

- **Voice:** VoiceOS's Agent turns speech into calls to Forge's tools (`integration/`). The same tools run hosted at `/api/mcp` (stateless MCP over HTTP) or locally over stdio.
- **Model:** one JSON scene (shapes with `type`, `dims`, `position`, `rotation`, `op: add | subtract`) in a Supabase row. All writes go through the API; the viewer subscribes to realtime and falls back to polling. Contract: [`CLAUDE.md`](CLAUDE.md).
- **Viewer:** React Three Fiber, holes cut with `three-bvh-csg`, hand tracking with Google MediaPipe (pinch to rotate, spread to zoom, grab handles to resize).
- **Exports:** Onshape documents are generated as FeatureScript so parts arrive as parametric solids; print files are built server-side (holes cut, placed on the bed).

## Repository

```
web/            Next.js app (deployed on Vercel, root directory = web)
  app/api/      REST API, /api/mcp (hosted voice tools), exports, print files, weight
  components/   Viewer, feature list, hand controls, "Open in…" card
  lib/          scene store, geometry, gestures, Onshape client, print files
integration/    VoiceOS integration: manifest + MCP server (source of the voice tools)
supabase/       setup.sql for the scene table
CLAUDE.md       team contract: scene format, API, events
TASKS.md        the day's build plan
```

### Voice tools

`add_shape`, `build_part`, `confirm_action`, `modify_shape`, `delete_shape`, `cut_hole`, `undo`, `name_part`, `get_scene`, `weigh_model`, `reset_scene`, `export_model`, `send_to_printer`. Definitions and descriptions live in [`integration/voiceos.integration.json`](integration/voiceos.integration.json).

### API

| Method | Route | |
| --- | --- | --- |
| GET | `/api/scene` | The scene |
| POST | `/api/shapes` | Add a shape (server assigns `id`) |
| PATCH / DELETE | `/api/shapes/:id` | Update / remove a shape |
| POST | `/api/undo`, `/api/reset` | Remove the last shape / clear everything |
| GET | `/api/model/mass` | Volume and weight per material |
| POST | `/api/export/onshape` | New Onshape document with the model |
| GET | `/api/print/forge-model.3mf` · `.stl` | Print-ready files |
| POST | `/api/mcp` | Hosted MCP server for VoiceOS |

## Run it locally

```bash
cd web
npm install
npm run dev
```

Open http://localhost:3000. Without Supabase keys, Forge stores the model in `web/.forge-local/` so it runs with no accounts (on Windows, `local-test.cmd` does all of this). With keys, create `web/.env.local`:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Publishable key (viewer reads + realtime) |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret key (server writes) |
| `ONSHAPE_ACCESS_KEY`, `ONSHAPE_SECRET_KEY` | Onshape API keys (Read + Write), for Export to Onshape |

Create the table with [`supabase/setup.sql`](supabase/setup.sql). Never commit `.env.local`.

**Voice tools:** `cd integration && bun install && bun run build && bun verify.ts` rebuilds the tools (including the hosted bundle in `web/lib/forge-core.generated.mjs`) and checks them. To use a local build in VoiceOS, add a custom app with `node /absolute/path/to/integration/server.node.mjs`.

## Team

- **Abhim Dubey**: VoiceOS integration, backend API, voice tools
- **Nitin Arockia**: 3D viewer, Onshape export, print pipeline
- **Kayseve Jeyatheeswaran**: hand tracking

## Thanks

To [Units](https://www.linkedin.com/school/units-school/), [VoiceOS (YC P25)](https://www.linkedin.com/company/voice-os/), [Plyxl (YC W27)](https://www.linkedin.com/company/plyxl/), [PostHog](https://www.linkedin.com/company/posthog/), [Front Row Ventures](https://www.linkedin.com/company/front-row-ventures/), [Advance Labs](https://www.linkedin.com/company/advance-labs/) and [CANtutor AI](https://www.linkedin.com/company/cantutor/) for backing Terminal X26, and to Aaron Hui and John Lam for organizing it.
