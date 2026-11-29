// Checks the integration before installing it in VoiceOS.
//   bun verify.ts          manifest checks + start server.ts over stdio + list tools + read-only get_scene
//   bun verify.ts --live   also adds, modifies, cuts, deletes and undoes shapes on the live API,
//                          then removes everything it added (other shapes are left alone)

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import manifest from "./voiceos.integration.json" with { type: "json" };

let failures = 0;
const ok = (msg: string) => console.log(`  ✓ ${msg}`);
const fail = (msg: string) => { failures++; console.log(`  ✗ ${msg}`); };
const check = (cond: unknown, msg: string) => (cond ? ok(msg) : fail(msg));

// ---------- manifest ----------
console.log("Manifest");
for (const key of ["schemaVersion", "id", "version", "name", "summary", "description", "icon", "runtime", "permissions", "tools"]) {
  check(key in manifest, `has ${key}`);
}
check(manifest.runtime.kind === "local-mcp" && manifest.runtime.command === "bun", "runtime is local-mcp via bun");
check(await Bun.file(new URL(manifest.icon, import.meta.url)).exists(), `icon file ${manifest.icon} exists`);
const entry = manifest.runtime.args[0] ?? "server.ts";
check(await Bun.file(new URL(entry, import.meta.url)).exists(), `${entry} is built (bun run build)`);

const apiUrl = process.env.FORGE_API_URL ?? "https://web-roan-ten-19.vercel.app";
const host = new URL(apiUrl).hostname;
const domains = manifest.permissions.flatMap((p: { kind: string; domains?: string[] }) => (p.kind === "network" ? p.domains ?? [] : []));
check(domains.includes(host), `network permission covers ${host}`);

const expected = ["add_shape", "build_part", "confirm_action", "modify_shape", "delete_shape", "cut_hole", "undo", "get_scene", "reset_scene", "export_model", "send_to_printer", "name_part", "weigh_model"];
const names = manifest.tools.map((t) => t.name);
check(expected.every((n) => names.includes(n)) && names.length === expected.length, `tools are exactly ${expected.join(", ")}`);

for (const tool of manifest.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> }; confirmation?: unknown }>) {
  if (!tool.confirmation) continue;
  const binds = [...JSON.stringify(tool.confirmation).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!);
  const unknown = binds.filter((b) => !(b in tool.inputSchema.properties));
  check(!unknown.length, `${tool.name} confirmation binds only real arguments${unknown.length ? ` (bad: ${unknown})` : ""}`);
}
// Fast intents (docs.voiceos.com/integrations/intents): name format, real tool, every required tool input
// covered by a fixedArg or required slot, every {placeholder} declared as a slot, 1-20 utterances per language.
type Intent = {
  name: string; tool: string; description: string;
  utterances: Record<string, string[]>; response: Record<string, string>;
  slots?: Record<string, { type: string; required?: boolean }>; fixedArgs?: Record<string, unknown>;
};
const intents = (manifest.intents ?? []) as Intent[];
check(intents.length <= 30, `${intents.length} fast intents (max 30)`);
check(new Set(intents.map((i) => i.name)).size === intents.length, "intent names are unique");
for (const intent of intents) {
  const problems: string[] = [];
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(intent.name)) problems.push("bad name");
  const tool = manifest.tools.find((t) => t.name === intent.tool) as { inputSchema: { required?: string[] } } | undefined;
  if (!tool) problems.push(`unknown tool ${intent.tool}`);
  if (!intent.description || intent.description.length > 1000) problems.push("description must be 1-1000 chars");
  const slots = intent.slots ?? {};
  for (const req of tool?.inputSchema.required ?? []) {
    if (!(intent.fixedArgs && req in intent.fixedArgs) && !slots[req]?.required) problems.push(`required input ${req} not covered`);
  }
  for (const [lang, list] of Object.entries(intent.utterances)) {
    if (list.length < 1 || list.length > 20) problems.push(`${lang}: needs 1-20 utterances`);
    if (!intent.response?.[lang]) problems.push(`${lang}: missing response`);
    for (const u of list) {
      for (const [, slot] of u.matchAll(/\{(\w+)\}/g)) if (!slots[slot!]) problems.push(`"${u}" uses undeclared {${slot}}`);
    }
  }
  check(!problems.length, `intent ${intent.name} → ${intent.tool}${problems.length ? ` (${problems.join("; ")})` : ""}`);
}

check(!!manifest.tools.find((t) => t.name === "add_shape")?.confirmation, "add_shape has a confirmation card");
check(!!manifest.tools.find((t) => t.name === "reset_scene")?.confirmation, "reset_scene has a confirmation card");

// ---------- server over stdio, exactly as VoiceOS runs it ----------
console.log("\nServer (bun server.ts over stdio)");
const transport = new StdioClientTransport({
  command: "bun",
  args: ["server.ts"],
  cwd: new URL(".", import.meta.url).pathname,
  env: { ...process.env, FORGE_API_URL: apiUrl } as Record<string, string>,
});
const client = new Client({ name: "forge-verify", version: "0.0.0" });
await client.connect(transport);
const listed = (await client.listTools()).tools.map((t) => t.name);
check(expected.every((n) => listed.includes(n)), `server lists all ${expected.length} tools`);

type Out = { isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ text?: string }> };
type Glance = { blocks: Array<{ type: string; pairs?: unknown[] }> };
async function call(name: string, args: Record<string, unknown> = {}): Promise<Out> {
  const out = (await client.callTool({ name, arguments: args })) as Out;
  // Results are JSON text (VoiceOS convention); expose the parsed payload as structuredContent for checks.
  try { out.structuredContent = JSON.parse(out.content[0]?.text ?? "{}"); } catch { /* not JSON */ }
  if (!out.isError) {
    const g = out.structuredContent?._voiceos_glance as Glance | undefined;
    const good = !!g && g.blocks.length >= 1 && g.blocks.length <= 3 && g.blocks[0]?.type === "header"
      && g.blocks.some((b) => b.type === "keyValue" && Array.isArray(b.pairs) && b.pairs.length >= 1 && b.pairs.length <= 5);
    if (!good) fail(`${name} result card should be a header + keyValue (1-3 blocks)`);
  }
  return out;
}
const msg = (r: Out) => (r.structuredContent?.message as string) ?? r.content[0]?.text;

const scene = await call("get_scene");
check(!scene.isError, `get_scene → ${msg(scene)}`);

if (process.argv.includes("--live")) {
  console.log("\nLive run (adds and then removes its own shapes)");
  const before = (scene.structuredContent?.total_shapes as number) ?? 0;

  const nothing = await call("confirm_action");
  check(nothing.isError, `confirm_action with nothing pending is refused → ${nothing.content[0]?.text}`);

  const preview = await call("add_shape", { type: "box", name: "Verify plate", width: "100", height: "20", depth: "60" });
  const stillSame = ((await call("get_scene")).structuredContent?.total_shapes as number) === before;
  check(!preview.isError && preview.structuredContent?.needs_confirmation === true && stillSame,
    `add_shape only previews until confirmed → ${msg(preview)}`);
  const added = await call("confirm_action");
  check(!added.isError && !!added.structuredContent?.shape, `confirm_action builds it → ${msg(added)}`);

  await call("add_shape", { type: "cylinder", radius: 10, height: 40, pos_x: 30, pos_y: 40 });
  const cyl = await call("confirm_action");
  check(!cyl.isError, `add_shape cylinder with position, confirmed → ${msg(cyl)}`);

  const resetPreview = await call("reset_scene");
  const notCleared = ((await call("get_scene")).structuredContent?.total_shapes as number) === before + 2;
  check(!resetPreview.isError && resetPreview.structuredContent?.needs_confirmation === true && notCleared,
    `reset_scene only previews until confirmed → ${msg(resetPreview)}`);
  // Replace the pending reset with a harmless add preview so cleanup never clears other people's shapes.
  await call("add_shape", { type: "sphere", radius: 1 });

  const mod = await call("modify_shape", { shape: "the verify plate", height: 30, move_x: -10 });
  const modShape = mod.structuredContent?.shape as { dims: { y: number }; position_mm: number[] } | undefined;
  check(!mod.isError && modShape?.dims.y === 30 && modShape?.position_mm[1] === 15, `modify_shape by name, bottom stays on the grid → ${msg(mod)}`);

  const byType = await call("modify_shape", { shape: "the cylinder", color: "#3b82f6" });
  check(!byType.isError, `modify_shape "the cylinder" → ${msg(byType)}`);

  const hole = await call("cut_hole", { radius: 5, pos_x: 20 });
  check(!hole.isError, `cut_hole → ${msg(hole)}`);

  const delHole = await call("delete_shape", { shape: "the hole" });
  check(!delHole.isError, `delete_shape "the hole" → ${msg(delHole)}`);

  const missing = await call("delete_shape", { shape: "the flux capacitor" });
  check(missing.isError, `unknown shape is a clear error → ${missing.content[0]?.text}`);

  const badType = await call("add_shape", { type: "pyramid", radius: 5 });
  check(badType.isError, `bad type is a clear error → ${badType.content[0]?.text}`);

  const noDims = await call("add_shape", { type: "box", width: 10 });
  check(noDims.isError, `missing dims is a clear error → ${noDims.content[0]?.text}`);

  // Clean up: undo until we're back to where we started.
  let now = ((await call("get_scene")).structuredContent?.total_shapes as number) ?? 0;
  while (now > before) {
    const u = await call("undo");
    if (u.isError) { fail(`undo during cleanup → ${u.content[0]?.text}`); break; }
    now = u.structuredContent?.total_shapes as number;
  }
  check(now === before, `undo cleaned up; back to ${before} shape(s)`);
}

await client.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
