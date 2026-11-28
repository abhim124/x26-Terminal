# Forge VoiceOS integration

MCP server that VoiceOS runs with `bun server.ts`. It calls the Forge API at
`https://web-roan-ten-19.vercel.app` (override with `FORGE_API_URL`).

- `voiceos.integration.json` — manifest: tools, descriptions, confirmation cards, network permission.
- `server.src.ts` — the code. Edit this, then `bun run build` to regenerate `server.ts`.
- `server.ts` — generated single-file bundle (committed, so VoiceOS needs no `bun install`).
- `verify.ts` — `bun verify.ts` checks the manifest and talks to the server over stdio;
  `bun verify.ts --live` also adds/changes/deletes shapes on the live API and cleans up after itself.

## Install in VoiceOS

1. `bun install && bun run build && bun verify.ts`
2. If your VoiceOS has **Settings → Agent Mode → Integrations → Install from folder**, pick this `integration/` folder
   (full experience: confirmation cards, vocabulary, the Forge name and icon).
3. Otherwise (VoiceOS 0.1.43 has no such button): **Apps → Custom → Create**, paste
   `node /ABSOLUTE/PATH/TO/x26-Terminal/integration/server.node.mjs` and submit. VoiceOS adds it as a custom MCP
   server. All 7 tools and result cards work; the manifest's confirmation cards and vocabulary don't apply this way.
4. After any edit: `bun run build`, then reload/restart the integration in VoiceOS.

## Tools

| Tool | What it does |
| --- | --- |
| `add_shape` | Adds a box / cylinder / sphere / cone. Confirmation card lets you fix name, type and sizes first. Box “A by B by C” = width X, height Y, depth Z. |
| `modify_shape` | Resize, move (absolute `pos_*` or relative `move_*`), rotate, rename, recolour. Growing the height keeps the bottom in place. |
| `delete_shape` | Removes a shape. |
| `cut_hole` | Adds a red `op: subtract` cylinder; through the whole model by default, along Y unless `axis` is x or z. |
| `undo` | Removes the last shape. |
| `get_scene` | Lists shapes (read-only). |
| `reset_scene` | Clears everything, after a confirmation card. |

`shape` accepts an id (`s2`), a name (“the base plate”), a type (“the cylinder” — newest solid of that type),
“the hole” (newest subtract shape), or nothing / “it” (the most recent shape).
