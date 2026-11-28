import { deleteShape, updateShape } from "@/lib/scene-store";
import { handle, json, preflight, readJson } from "../../_lib/http";

// PATCH /api/shapes/:id  body: any of name, dims, position, rotation, color, op → the updated shape
export async function PATCH(request: Request, ctx: RouteContext<"/api/shapes/[id]">) {
  return handle(async () => {
    const { id } = await ctx.params;
    return json(await updateShape(id, await readJson(request)));
  });
}

// DELETE /api/shapes/:id → { ok: true }
export async function DELETE(_request: Request, ctx: RouteContext<"/api/shapes/[id]">) {
  return handle(async () => {
    const { id } = await ctx.params;
    await deleteShape(id);
    return json({ ok: true });
  });
}

export const OPTIONS = preflight;
