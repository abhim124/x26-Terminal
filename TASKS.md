# Forge — who does what, start to finish

Build clock: 10:00 to 4:00. Keyboards down at 4:00. Feature freeze at 2:30.
Read `CLAUDE.md` first: it holds the scene format, the API and the hand events everyone builds against.

**The one checkpoint that matters: by 11:30, saying "add a box 100 by 60 by 20" makes a box appear in the viewer.** If it isn't working by 12:00, everyone stops and helps fix it.

---

## Comp sci lead — VoiceOS integration and backend

You own everything that turns a spoken command into a change in the scene.

### 10:00–10:20 · Repo and deploy (everyone is waiting on this)
1. In this repo: `npx create-next-app@latest web --ts --app --eslint --no-tailwind --src-dir=false --import-alias "@/*"`.
2. `cd web && npm i @supabase/supabase-js three @react-three/fiber @react-three/drei three-bvh-csg @mediapipe/tasks-vision`.
3. Push to `main`. Import the repo in Vercel with root directory `web`. Confirm the live URL loads.
4. Create the Supabase project. Create table `scene` (`id int primary key`, `data jsonb not null default '{"shapes":[]}'`), insert row `id = 1`. Turn on realtime for `scene`.
5. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` to `web/.env.local` and to Vercel.
6. Post the live URL and repo link in the group chat.

### 10:20–11:00 · API
7. `web/lib/supabase.ts`: server client (service role) and browser client (anon key).
8. `web/lib/scene-store.ts`: `getScene()`, `saveScene()`, plus helpers to add, update, delete and pop shapes. Server assigns ids (`s1`, `s2`, …).
9. Route handlers for every row of the API table in `CLAUDE.md`, with open CORS.
10. Test each route with curl against the live URL.

### 10:30–11:30 · VoiceOS integration (in parallel once routes exist)
11. In `integration/`: `bunx @voiceos/integration-sdk init "Forge"`.
12. Manifest: name, summary, `runtime: local-mcp`, and `permissions: [{ "kind": "network", "domains": ["<your-app>.vercel.app"] }]`.
13. Tools, each calling the live API with `AbortSignal.timeout(8000)`:

| Tool | Type | Description starts with |
| --- | --- | --- |
| `add_shape` | Acting, confirmation card | "Add a 3D shape to the model. Use when the user says add, create, make or put a box, cylinder, sphere or cone…" |
| `modify_shape` | Acting | "Change a shape's size, position, rotation or colour. Use when the user says make it taller, move, rotate, resize…" |
| `delete_shape` | Acting | "Remove a shape. Use when the user says delete, remove or get rid of…" |
| `cut_hole` | Acting | "Cut a hole through the model. Use when the user says cut, drill or make a hole…" (adds a shape with `op: subtract`) |
| `undo` | Acting | "Undo the last change. Use when the user says undo or go back." |
| `get_scene` | Read-only | "List every shape with its id, name, size and position. Call this before modifying or deleting so you can find 'the cylinder'." |
| `reset_scene` | Acting, confirmation card | "Clear the whole model. Use only when the user says start over or clear everything." |

14. `add_shape` confirmation card: fields bound to `{{name}}`, `{{type}}` (select), and the dimension arguments, so dimensions can be fixed before building. Flatten dims into separate arguments (`width`, `height`, `depth`, `radius`) and rebuild `dims` in the handler.
15. Every tool returns JSON with the full result (so VoiceOS can narrate it) plus a result card: `header` + `keyValue` (shape name, size in mm, total shapes).
16. `bun verify.ts`, then install in VoiceOS: **Settings → Agent Mode → Integrations → Install from folder**. Reload after every edit.

**Done at 11:30:** say "add a box 100 by 60 by 20" → confirmation card → approve → shape is in Supabase → Nithin's viewer shows it.

### 11:30–2:30 · Make voice reliable
17. Speak every command on Nithin's demo script 5 times. Fix any tool VoiceOS doesn't pick by sharpening its description.
18. Add fast intents for the 3–4 most common phrases.
19. Make sure "the cylinder" or "the base plate" resolves correctly through `get_scene`.
20. Stretch, only after everything above works: `export_model` tool that tells the viewer to download an STL (write a flag to the scene, Nithin's viewer reacts).

### 2:30–4:00
21. Feature freeze. Run the full demo twice on the demo Mac. Keep a second laptop with the site open as backup.

---

## Kizi — hand tracking

You own moving the model in the air. Your code never touches the scene data; it only sends rotate and zoom events (see `CLAUDE.md`).

### 10:00–10:30 · Webcam and landmarks (no repo needed yet)
1. Scratch page: webcam on screen, mirrored, with MediaPipe HandLandmarker (`@mediapipe/tasks-vision`, up to 2 hands) drawing the 21 points per hand.
2. Test under the venue lighting, at the distance you'll stand on stage.

### 10:30–11:30 · Move into the repo
3. `web/components/HandControls.tsx`: a small webcam preview in a corner of the page (about 240 px wide), with landmarks drawn on it, and a status label (Tracking / No hand).
4. `web/lib/gestures.ts`: pure functions, so they're easy to test:
   - `isPinching(hand)`: thumb tip (4) to index tip (8) distance, normalised by hand size (wrist 0 to middle knuckle 9). Use a higher threshold to release than to start, so it doesn't flicker.
   - Smoothing: average the last 4–5 positions.

### 11:30–1:00 · Rotate
5. One hand pinching and moving: send `hand-rotate` with `dx, dy` from the change in pinch position each frame, scaled so a full hand sweep is about half a turn.
6. Dead zone: ignore tiny movements so the model doesn't drift.
7. Send `hand-state` so the UI can show what's happening.

**Done at 1:00:** pinch and move your hand; the model rotates smoothly on the projector.

### 1:00–2:30 · Zoom and polish
8. Both hands pinching: send `hand-zoom` with `factor = current distance between pinches / previous distance`.
9. Tune thresholds standing where you'll demo. Toggle button to turn hand tracking off if it misbehaves on stage.

### 2:30–4:00
10. Feature freeze. Rehearse the hand moves with Nithin until they're boringly reliable.

---

## Nithin — the 3D modeller (the product itself)

You own what people see: the CAD viewer, how shapes are built, the feature list and the export. You also decide what we model in the demo, because you know what real CAD work looks like.

### 10:00–10:30 · Viewer with a hard-coded scene (no repo needed yet)
1. Scratch React Three Fiber scene: grid on the X–Z plane labelled in mm, studio lighting, orbit controls.
2. Render a hard-coded scene from the format in `CLAUDE.md`: one box, one cylinder, one sphere, one cone.
3. **Pick the demo part.** A real part an engineer would make in 3–6 shapes, for example a motor mount bracket: a base plate, an upright, two mounting holes. Write the exact sentences that build it, in order.

### 10:30–11:30 · Into the repo, connected to live data
4. `web/lib/geometry.ts`: shape JSON → Three.js mesh. mm units, centre position, degree rotations.
5. `web/components/Viewer.tsx`: canvas, grid, lighting, orbit controls. Load `GET /api/scene`, subscribe to Supabase realtime (fall back to polling every 500 ms).
6. Listen for `hand-rotate` and `hand-zoom` events and apply them to the camera.
7. `web/app/page.tsx`: full-screen viewer, feature list on the left, Kizi's webcam preview in a corner.

**Done at 11:30:** a shape added through the API appears in the viewer within a second.

### 11:30–1:00 · Make it read as CAD
8. `web/components/FeatureList.tsx`: each shape as a row ("Box · Base plate · 100×20×60"), newest at the bottom, highlight the newest for 2 seconds.
9. Dimension label on the newest shape (its size in mm).
10. Clean engineering look: neutral grey parts, subtle edges (`<Edges />` from drei), good contrast on a projector.

### 1:00–2:30 · The CAD features
11. Hole cuts: with `three-bvh-csg`, subtract every `op: subtract` shape from the `add` shapes it overlaps. If it isn't working by 2:00, show subtract shapes as transparent red instead and move on.
12. `web/lib/export.ts`: STL export of the final model with Three.js `STLExporter`, plus an Export button.
13. Run your demo part's sentences start to finish with the comp sci lead speaking them. Fix anything that looks wrong.

### 2:30–4:00
14. Feature freeze. You drive the demo on stage: speak the commands and move the model with your hands. Rehearse twice; record a backup video of the full run.

---

## Cut list (drop from the top if behind)

1. `export_model` voice command
2. Zoom gesture
3. Hole cuts (fall back to transparent red)
4. Fast intents
5. Cone and sphere

Never cut: voice adds and modifies shapes, the viewer updates live, pinch-to-rotate.
