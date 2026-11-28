import { connection } from "next/server";
import { getScene, partFileStem } from "@/lib/scene-store";
import { sceneToStl } from "../../_lib/stl";
import { CORS_HEADERS, handle } from "../../_lib/http";

// GET /api/export/stl → the current model as a binary STL (mm, Z-up, holes applied). Downloads as forge-model.stl.

export async function GET() {
  await connection();
  return handle(async () => {
    const scene = await getScene();
    const stl = sceneToStl(scene);
    return new Response(new Uint8Array(stl), {
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "model/stl",
        "Content-Disposition": `attachment; filename="${partFileStem(scene)}.stl"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
