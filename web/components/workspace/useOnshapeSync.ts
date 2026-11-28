"use client";

// Onshape → Forge sync, viewer side.
// Polls GET /api/onshape/sync (every 3 s while a document is linked, every 10 s otherwise so a voice
// export gets noticed). The webhook usually gets there first; this is the safety net.
// When Onshape has features Forge can't represent (fillets…), it also loads the Part Studio as STL
// for the "Onshape view" mirror.

import { useEffect, useRef, useState } from "react";
import { REFRESH_EVENT } from "./useSceneSync";

/** Dispatch on window to sync right now (e.g. straight after an export). */
export const ONSHAPE_SYNC_EVENT = "forge-onshape-sync";

const LINKED_MS = 3000;
const UNLINKED_MS = 10000;

export type OnshapeChange = { id: string; name: string; what: string };

type SyncResponse = {
  linked?: boolean;
  changed?: boolean;
  url?: string;
  changes?: OnshapeChange[];
  extraFeatures?: number;
  mv?: string;
};

export function useOnshapeSync(onChanges: (changes: OnshapeChange[]) => void) {
  const [url, setUrl] = useState<string | null>(null);
  const [extraFeatures, setExtraFeatures] = useState(0);
  const [mirrorStl, setMirrorStl] = useState<ArrayBuffer | null>(null);
  const onChangesRef = useRef(onChanges);
  useEffect(() => {
    onChangesRef.current = onChanges;
  });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let busy = false;
    let linked = false;
    let lastMeshMv: string | undefined;

    const loadMesh = async (mv: string | undefined) => {
      if (mv && mv === lastMeshMv) return;
      try {
        const res = await fetch("/api/onshape/mesh", { cache: "no-store" });
        if (!res.ok) return;
        const buf = await res.arrayBuffer();
        if (!cancelled) {
          lastMeshMv = mv;
          setMirrorStl(buf);
        }
      } catch {
        /* keep the previous mirror */
      }
    };

    const tick = async (force = false) => {
      if (cancelled || busy) return;
      if (!force && document.visibilityState !== "visible") return schedule();
      busy = true;
      try {
        const res = await fetch(`/api/onshape/sync${force ? "?force=1" : ""}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as SyncResponse;
        if (cancelled) return;
        linked = !!data.linked;
        setUrl(data.linked && data.url ? data.url : null);
        if (data.changed && data.changes?.length) {
          window.dispatchEvent(new Event(REFRESH_EVENT));
          onChangesRef.current(data.changes);
        }
        if (typeof data.extraFeatures === "number") {
          setExtraFeatures(data.extraFeatures);
          if (data.extraFeatures > 0) void loadMesh(data.mv);
          else setMirrorStl(null);
        }
        if (!data.linked) setMirrorStl(null);
      } catch {
        /* offline: try again next tick */
      } finally {
        busy = false;
        schedule();
      }
    };

    const schedule = () => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), linked ? LINKED_MS : UNLINKED_MS);
    };

    const now = () => {
      if (timer) clearTimeout(timer);
      void tick(true);
    };
    window.addEventListener(ONSHAPE_SYNC_EVENT, now);
    timer = setTimeout(() => void tick(true), 500);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(ONSHAPE_SYNC_EVENT, now);
    };
  }, []);

  return { onshapeUrl: url, extraFeatures, mirrorStl };
}
