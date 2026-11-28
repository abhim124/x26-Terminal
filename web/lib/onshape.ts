// Server-only Onshape REST client for "export to Onshape". Uses API keys (Basic auth).
// Env: ONSHAPE_ACCESS_KEY, ONSHAPE_SECRET_KEY (required), ONSHAPE_BASE_URL (default https://cad.onshape.com).
// Never expose these keys to the browser (no NEXT_PUBLIC_ prefix).

import { FALLBACK_HEADER, FEATURE_NAME, featureParameters, sceneToFeatureScript } from "@/lib/export";
import type { Scene } from "@/lib/geometry";

const TIMEOUT_MS = 20_000;

export class OnshapeConfigError extends Error {}
export class OnshapeError extends Error {
  constructor(
    message: string,
    public step: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type OnshapeExportResult = {
  url: string;
  documentId: string;
  workspaceId: string;
  partStudioId: string;
  featureStudioId: string;
  /** "OK" when the model built; otherwise the Feature Studio still holds the code and the URL opens it. */
  featureStatus: string;
  fallback: boolean;
  steps: string[];
};

/** Env values often get pasted with spaces, line breaks or quotes around them; strip those. */
function clean(v: string | undefined): string | undefined {
  const s = v?.trim().replace(/^["']+|["']+$/g, "").trim();
  return s ? s : undefined;
}

export function config(swap = false) {
  let access = clean(process.env.ONSHAPE_ACCESS_KEY);
  let secret = clean(process.env.ONSHAPE_SECRET_KEY);
  if (swap) [access, secret] = [secret, access];
  if (!access || !secret) {
    throw new OnshapeConfigError(
      "Onshape isn't set up: add ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY to the server environment (Vercel → Settings → Environment Variables), then redeploy.",
    );
  }
  const base = (clean(process.env.ONSHAPE_BASE_URL) ?? "https://cad.onshape.com").replace(/\/$/, "");
  return { base, auth: "Basic " + Buffer.from(`${access}:${secret}`).toString("base64") };
}

export async function call<T>(step: string, method: string, path: string, body?: unknown): Promise<T> {
  const { base, auth } = config();
  let res: Response;
  try {
    res = await fetch(`${base}/api/v10${path}`, {
      method,
      headers: {
        Authorization: auth,
        Accept: "application/json;charset=UTF-8; qs=0.09",
        ...(body === undefined ? {} : { "Content-Type": "application/json;charset=UTF-8; qs=0.09" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new OnshapeError(`Couldn't reach Onshape (${(err as Error).message}).`, step);
  }
  const text = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? " Check the API keys and that they have read + write permission."
        : "";
    throw new OnshapeError(`Onshape ${step} failed (${res.status}).${hint} ${text.slice(0, 300)}`.trim(), step);
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    return {} as T;
  }
}

type Doc = { id: string; defaultWorkspace?: { id: string } };
type Element = { id: string; elementType?: string; type?: string; name?: string };
type FsContents = { contents?: string; serializationVersion?: string; sourceMicroversion?: string };
type FeatureResponse = { featureState?: { featureStatus?: string; inactive?: boolean } };

/** Keep only the "FeatureScript NNNN;" line and the std import from a fresh Feature Studio. */
function headerFrom(contents: string | undefined): string {
  if (!contents) return FALLBACK_HEADER;
  const version = /FeatureScript\s+\d+\s*;/.exec(contents)?.[0];
  const imports = contents.match(/import\s*\(\s*path\s*:\s*"onshape\/std\/[^"]+"[^;]*;/g);
  if (!version || !imports?.length) return FALLBACK_HEADER;
  return `${version}\n${imports.join("\n")}\n`;
}

/**
 * Create a new Onshape document with the scene rebuilt as real solids:
 *  1. new document → 2. new Feature Studio with generated FeatureScript → 3. insert that feature into
 *  the document's Part Studio. If step 3 fails, the code is still in the Feature Studio (fallback).
 */
export async function exportSceneToOnshape(scene: Scene, title: string): Promise<OnshapeExportResult> {
  const { base } = config();
  const steps: string[] = [];

  // 1. Document
  const doc = await call<Doc>("create document", "POST", "/documents", { name: title });
  const did = doc.id;
  let wid = doc.defaultWorkspace?.id;
  if (!wid) wid = (await call<Doc>("read document", "GET", `/documents/${did}`)).defaultWorkspace?.id;
  if (!did || !wid) throw new OnshapeError("Onshape didn't return a document/workspace id.", "create document");
  steps.push("document");

  // Part Studio: new documents normally come with one; create it if not.
  const elements = await call<Element[]>("list tabs", "GET", `/documents/d/${did}/w/${wid}/elements`);
  let psid = elements.find((e) => (e.elementType ?? e.type ?? "").toUpperCase().includes("PARTSTUDIO"))?.id;
  if (!psid) {
    psid = (await call<Element>("create part studio", "POST", `/partstudios/d/${did}/w/${wid}`, { name: "Forge model" })).id;
  }
  steps.push("part studio");

  // 2. Feature Studio with our code (header copied from Onshape so the FeatureScript version matches)
  const fs = await call<Element>("create feature studio", "POST", `/featurestudios/d/${did}/w/${wid}`, {
    name: "Forge model (code)",
  });
  const fsid = fs.id;
  const fresh = await call<FsContents>("read feature studio", "GET", `/featurestudios/d/${did}/w/${wid}/e/${fsid}`);
  const code = sceneToFeatureScript(scene, headerFrom(fresh.contents));
  await call("write feature studio", "POST", `/featurestudios/d/${did}/w/${wid}/e/${fsid}`, {
    contents: code,
    serializationVersion: fresh.serializationVersion,
    sourceMicroversion: fresh.sourceMicroversion,
    rejectMicroversionSkew: false,
  });
  steps.push("feature studio");

  const fsUrl = `${base}/documents/${did}/w/${wid}/e/${fsid}`;
  const psUrl = `${base}/documents/${did}/w/${wid}/e/${psid}`;

  // 3. Insert the custom feature into the Part Studio. Namespace = this Feature Studio at its current microversion.
  let featureStatus = "NOT_ADDED";
  try {
    // The namespace needs the Feature Studio ELEMENT's microversion; sourceMicroversion from the
    // feature studio read is the document microversion, which Onshape rejects in element references.
    const tabs = await call<Array<Element & { microversionId?: string }>>(
      "read feature studio version",
      "GET",
      `/documents/d/${did}/w/${wid}/elements?elementId=${fsid}`,
    );
    const mv = tabs.find((e) => e.id === fsid)?.microversionId;
    if (!mv) throw new OnshapeError("No microversion for the Feature Studio.", "add feature");
    const added = await call<FeatureResponse>("add feature", "POST", `/partstudios/d/${did}/w/${wid}/e/${psid}/features`, {
      btType: "BTFeatureDefinitionCall-1406",
      feature: {
        btType: "BTMFeature-134",
        featureType: FEATURE_NAME,
        name: "Forge model",
        namespace: `e${fsid}::m${mv}`,
        parameters: featureParameters(scene),
        suppressed: false,
        returnAfterSubfeatures: false,
      },
    });
    featureStatus = added.featureState?.featureStatus ?? "UNKNOWN";
    steps.push(`feature (${featureStatus})`);
  } catch (err) {
    featureStatus = err instanceof Error ? `ERROR: ${err.message}` : "ERROR";
    steps.push("feature failed");
  }

  const ok = featureStatus === "OK";
  return {
    url: ok ? psUrl : fsUrl,
    documentId: did,
    workspaceId: wid,
    partStudioId: psid,
    featureStudioId: fsid,
    featureStatus,
    fallback: !ok,
    steps,
  };
}

/**
 * Safe diagnostics for GET /api/export/onshape: never returns key values, only their shape,
 * and whether Onshape accepts them as given or swapped.
 */
export async function diagnoseOnshape() {
  const rawA = process.env.ONSHAPE_ACCESS_KEY;
  const rawS = process.env.ONSHAPE_SECRET_KEY;
  const a = clean(rawA);
  const s = clean(rawS);
  const base = (clean(process.env.ONSHAPE_BASE_URL) ?? "https://cad.onshape.com").replace(/\/$/, "");
  const probe = async (swap: boolean) => {
    try {
      const { auth } = config(swap);
      const res = await fetch(`${base}/api/v10/documents?limit=1`, {
        headers: { Authorization: auth, Accept: "application/json;charset=UTF-8; qs=0.09" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
      return res.status;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };
  const asGiven = a && s ? await probe(false) : "missing";
  const swapped = a && s && asGiven !== 200 ? await probe(true) : null;
  const tips: string[] = [];
  if (!rawA || !rawS) tips.push("One or both keys are missing on the server. Add them in Vercel and redeploy.");
  if ((rawA && rawA !== a) || (rawS && rawS !== s)) tips.push("A key had spaces, line breaks or quotes around it (now stripped automatically).");
  if (a && s && a.length > s.length) tips.push("The access key is longer than the secret key; they may be swapped.");
  if (asGiven === 200) tips.push("Onshape accepts the keys. Export should work.");
  else if (swapped === 200) tips.push("The keys only work SWAPPED: exchange ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY in Vercel, then redeploy.");
  else if (asGiven === 401)
    tips.push(
      "Onshape rejects these keys. Re-copy both from the API keys page, check the key hasn't expired, and if your Onshape address is something.onshape.com (not cad.onshape.com), set ONSHAPE_BASE_URL to that address.",
    );
  else if (asGiven === 403) tips.push("Keys are valid but lack permission: tick read + write on the API key.");
  return {
    base,
    accessKey: { present: !!a, length: a?.length ?? 0 },
    secretKey: { present: !!s, length: s?.length ?? 0 },
    onshapeStatus: { asGiven, swapped },
    tips,
  };
}
