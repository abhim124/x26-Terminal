"use client";

// Keeps the viewer's copy of the scene in sync with the backend.
//   1. GET /api/scene once on load (falls back to TEST_SCENE if the API is down → "demo").
//   2. Supabase realtime on table `scene` (row id 1) → "live".
//   3. Polling GET /api/scene: every 500 ms when not live, every 3 s as a safety net when live.
// The viewer never writes to Supabase. All writes go through the API (see CLAUDE.md).

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { TEST_SCENE, type Scene } from "@/lib/geometry";

export type SyncStatus = "live" | "polling" | "demo";

/** Dispatch this on window after a write to re-fetch the scene immediately. */
export const REFRESH_EVENT = "forge-refresh";

const POLL_FAST_MS = 500; // not live: catch the backend the moment it comes up
const POLL_LIVE_MS = 3000; // live: safety net for missed / silently dropped realtime events
const FETCH_TIMEOUT_MS = 4000;
const FLASH_MS = 2000; // how long a newly added feature stays highlighted

function parseScene(value: unknown): Scene | null {
  if (value && typeof value === "object" && Array.isArray((value as { shapes?: unknown }).shapes)) {
    return value as Scene;
  }
  return null;
}

// Dynamic import on purpose: a static import of lib/supabase at the top of a file could
// crash the whole page before any try/catch runs if env vars are missing.
async function loadBrowserClient(): Promise<SupabaseClient | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return null;
  const { getBrowserSupabase } = await import("@/lib/supabase");
  return getBrowserSupabase();
}

export function useSceneSync(): { scene: Scene; status: SyncStatus; flashId: string | null } {
  const [scene, setScene] = useState<Scene>({ shapes: [] });
  const [status, setStatus] = useState<SyncStatus>("demo");
  const [flashId, setFlashId] = useState<string | null>(null);

  const statusRef = useRef<SyncStatus>("demo");
  const lastJsonRef = useRef<string>(JSON.stringify({ shapes: [] }));
  const prevIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let flashTimer: ReturnType<typeof setTimeout> | null = null;
    let inflight: AbortController | null = null;
    let busy = false;
    let client: SupabaseClient | null = null;
    let channel: RealtimeChannel | null = null;

    const updateStatus = (s: SyncStatus) => {
      statusRef.current = s;
      setStatus(s);
    };

    const applyScene = (next: Scene) => {
      const json = JSON.stringify(next);
      if (json === lastJsonRef.current) return; // only re-render on real changes
      lastJsonRef.current = json;

      // Highlight the newest added feature for 2 s (not on first load).
      const prevIds = prevIdsRef.current;
      if (prevIds) {
        const added = next.shapes.filter((s) => !prevIds.has(s.id));
        if (added.length) {
          setFlashId(added[added.length - 1].id);
          if (flashTimer) clearTimeout(flashTimer);
          flashTimer = setTimeout(() => setFlashId(null), FLASH_MS);
        }
      }
      prevIdsRef.current = new Set(next.shapes.map((s) => s.id));
      setScene(next);
    };

    const fetchScene = async (): Promise<Scene | null> => {
      const ctrl = new AbortController();
      inflight = ctrl;
      const timeout = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch("/api/scene", { cache: "no-store", signal: ctrl.signal });
        if (!res.ok) return null;
        return parseScene(await res.json());
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        if (inflight === ctrl) inflight = null;
      }
    };

    const pollLoop = async () => {
      if (cancelled) return;
      busy = true;
      const next = await fetchScene();
      busy = false;
      if (cancelled) return;
      if (next) {
        applyScene(next);
        if (statusRef.current === "demo") updateStatus("polling");
      }
      timer = setTimeout(pollLoop, statusRef.current === "live" ? POLL_LIVE_MS : POLL_FAST_MS);
    };

    // Poll right now (unless a poll is already running).
    const kickPoll = () => {
      if (cancelled || busy) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(pollLoop, 0);
    };
    window.addEventListener(REFRESH_EVENT, kickPoll);

    const dropToPolling = () => {
      if (cancelled) return;
      if (client && channel) {
        const c = channel;
        channel = null; // clear first: removeChannel fires CLOSED, which calls us again
        void client.removeChannel(c);
      }
      if (statusRef.current === "live") updateStatus("polling");
      kickPoll();
    };

    (async () => {
      // 1. Initial fetch.
      const initial = await fetchScene();
      if (cancelled) return;
      if (initial) {
        applyScene(initial); // a valid empty scene stays empty
        updateStatus("polling");
      } else {
        applyScene(TEST_SCENE);
        updateStatus("demo");
      }

      // 3. Polling runs in every mode (500 ms, or 3 s while live).
      timer = setTimeout(pollLoop, POLL_FAST_MS);

      // 2. Realtime, only when configured.
      try {
        const c = await loadBrowserClient();
        if (cancelled || !c) return;
        client = c;
        channel = c
          .channel("forge-scene")
          .on(
            "postgres_changes",
            { event: "UPDATE", schema: "public", table: "scene", filter: `id=eq.${Number(process.env.NEXT_PUBLIC_FORGE_SCENE_ROW) || 1}` },
            (payload) => {
              if (cancelled) return;
              const next = parseScene((payload.new as { data?: unknown } | null)?.data);
              if (next) applyScene(next);
            },
          )
          .subscribe((state) => {
            if (cancelled) return;
            if (state === "SUBSCRIBED") {
              updateStatus("live");
              kickPoll(); // catch anything that landed before the subscription started
            } else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") {
              dropToPolling();
            }
          });
      } catch {
        dropToPolling();
      }
    })();

    // 4. Cleanup.
    return () => {
      cancelled = true;
      window.removeEventListener(REFRESH_EVENT, kickPoll);
      if (timer) clearTimeout(timer);
      if (flashTimer) clearTimeout(flashTimer);
      inflight?.abort();
      if (client && channel) void client.removeChannel(channel);
      channel = null;
    };
  }, []);

  return { scene, status, flashId };
}
