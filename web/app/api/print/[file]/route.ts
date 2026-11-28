import { connection } from "next/server";
import { getScene, partFileStem } from "@/lib/scene-store";
import { placeOnBed, readBinaryStl, write3mf, writeBinaryStl } from "@/lib/print3d";
import { sceneToStl } from "../../_lib/stl";
import { CORS_HEADERS, handle, json } from "../../_lib/http";

// GET /api/print/forge-model.3mf | /api/print/forge-model.stl → the current model, ready to slice:
// holes cut, millimetres, Z-up, sitting on the bed. The file name in the URL matters: slicers opened
// with bambustudio://open?file=… or orcaslicer://open?file=… pick the format from the extension.

export async function GET(_request: Request, ctx: RouteContext<"/api/print/[file]">) {
  await connection();
  return handle(async () => {
    const { file } = await ctx.params;
    const ext = /\.(3mf|stl)$/i.exec(file)?.[1]?.toLowerCase();
    if (!ext) return json({ error: "Ask for a .3mf or .stl file, e.g. /api/print/forge-model.3mf" }, 404);

    const scene = await getScene();
    if (!scene.shapes.some((s) => s.op !== "subtract")) {
      return json({ error: "Nothing to print yet: add a shape first." }, 400);
    }
    const name = scene.name || scene.shapes.find((s) => s.op !== "subtract")?.name || "Forge model";
    const tris = readBinaryStl(sceneToStl(scene)); // throws a clear error when the model is empty

    const body = ext === "3mf" ? write3mf(tris, name) : writeBinaryStl(placeOnBed(tris));
    return new Response(new Uint8Array(body), {
      headers: {
        ...CORS_HEADERS,
        "Content-Type": ext === "3mf" ? "model/3mf" : "model/stl",
        // Named after the part when it has a name (the slicer shows this file name).
        "Content-Disposition": `attachment; filename="${scene.name ? `${partFileStem(scene)}.${ext}` : file.replace(/[^\w.-]/g, "_")}"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
