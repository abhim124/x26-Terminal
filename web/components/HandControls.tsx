"use client";

// Webcam preview + MediaPipe hand tracking.
// Camera (CLAUDE.md contract): hand-rotate, hand-zoom, hand-state.
// Editing (Viewer.tsx listens):
//   hand-cursor  { visible, x, y, pinching, grabbing }  smoothed cursor, 0..1 of the viewport
//   hand-pick    { x, y, hit }   at the start of a pinch. The viewer writes hit back
//                                synchronously: "handle" | "body" (drag starts), "select"
//                                (shape selected, nothing moves) or null (empty space).
//   hand-drag    { x, y }        every frame while a grab is held
//   hand-release {}              when that pinch ends. The viewer saves the new size via the API.

import { useCallback, useEffect, useRef, useState } from "react";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import {
  aimPoint,
  averagePoints,
  cursorFromPoint,
  distance,
  grabRatio,
  HAND_EDIT,
  HAND_LOST_FRAMES,
  matchHands,
  NEW_HAND_FRAMES,
  NO_PINCH,
  oneEuro,
  panDelta,
  pinchPoint,
  pushWindow,
  ROTATE_START_DIST,
  rotateDelta,
  SMOOTH_FRAMES,
  updatePinch,
  zoomFactor,
  type EuroState,
  type Hand,
  type PinchState,
  type Point,
} from "@/lib/gestures";

// Must match the installed package version: run `npm ls @mediapipe/tasks-vision` in web/.
const TASKS_VISION_VERSION = "1.2.3";
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const PREVIEW_WIDTH = 240;

type Gesture = "none" | "rotate" | "zoom";
type Status =
  | "loading"
  | "error"
  | "off"
  | "no-hand"
  | "tracking"
  | "rotating"
  | "zooming"
  | "stretching"
  | "scaling"
  | "selected";

const STATUS_LABEL: Record<Status, string> = {
  loading: "Hands",
  error: "Camera unavailable",
  "no-hand": "No hand",
  tracking: "Tracking",
  rotating: "Rotating",
  zooming: "Zoom and pan",
  stretching: "Stretching",
  scaling: "Moving",
  selected: "Part selected",
  off: "Hands off",
};

// One followed hand. Kept for HAND_LOST_FRAMES after it disappears.
type Track = {
  id: number;
  wrist: Point; // last seen wrist, used to match it next frame
  pinch: PinchState;
  missing: number; // frames since last seen (0 = visible now)
  age: number; // frames seen in total
  point: Point | null; // pinch point this frame, null while missing
};

type PickHit = "handle" | "body" | "select" | null;

// One quiet hint line under the webcam: what you can do next, for the current state.
const HINT: Record<Status, string> = {
  loading: "Starting camera…",
  error: "Allow camera access to use hands",
  off: "Press H to turn hands back on",
  "no-hand": "Raise a hand to start",
  tracking: "Pinch to rotate · pinch a part to select",
  rotating: "Two hands to zoom and pan",
  zooming: "Move both hands together to pan",
  selected: "Pinch a dot to stretch · pinch the part to move",
  stretching: "Open your hand to apply",
  scaling: "Open your hand to drop it here",
};

// Workspace look (matches components/workspace/theme.ts).
const LOOK = {
  light: { card: "rgba(255,255,255,0.94)", border: "#d9dde3", text: "#1f2933", muted: "#6b7480", accent: "#0696d7" },
  dark: { card: "rgba(35,38,43,0.94)", border: "#3a3f47", text: "#e6e8eb", muted: "#9aa3ad", accent: "#2aa6e0" },
} as const;
const FONT = "var(--font-geist-sans), system-ui, sans-serif";

const CAMERA_SLOW_MS = 6000; // say what we're waiting for if the camera hasn't opened by then
const PARK_AFTER_MS = 15000; // release the camera after the tab has been hidden this long

/** A short, fixable explanation for a failed start. */
function cameraErrorMessage(e: unknown): string {
  const name = e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera blocked: allow it from the icon in the address bar (and Windows Settings > Privacy > Camera), then Retry";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError")
    return "Camera is in use by another app or tab: close it, then Retry";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "No camera found: plug one in, then Retry";
  if (name === "NotSupportedError") return "This browser won't share the camera here: open Forge in Chrome or Edge, then Retry";
  if (!(e instanceof Error)) return "Couldn't download the hand-tracking model: check your internet, then Retry";
  return `Couldn't start hand tracking (${e.message}). Check your internet, then Retry`;
}

export default function HandControls({ theme = "light" }: { theme?: "light" | "dark" }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);
  // What the start-up is waiting on, shown under "Hands" while loading (null = nothing special).
  const [waiting, setWaiting] = useState<string | null>(null);
  // Bumped by the Retry button to start the camera again.
  const [attempt, setAttempt] = useState(0);
  // True while the tab has been in the background a while: the camera is released so another tab
  // or app can use it (Windows lets only one app hold a webcam), and taken back on return.
  const [parked, setParked] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onVisibility = () => {
      if (timer) clearTimeout(timer);
      if (document.hidden) timer = setTimeout(() => setParked(true), PARK_AFTER_MS);
      else setParked(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  // On/off switch. The ref is what the frame loop reads (it runs outside React);
  // the state is only there so the button re-renders.
  const [enabled, setEnabled] = useState(true);
  const enabledRef = useRef(true);

  const toggle = useCallback(() => {
    enabledRef.current = !enabledRef.current;
    setEnabled(enabledRef.current);
  }, []);

  // Press H to toggle (for the stage). Ignored while typing in a text box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "h" || e.key === "H") toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  useEffect(() => {
    if (parked) return; // released while the tab is in the background
    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | null = null;
    let landmarker: HandLandmarker | null = null;
    let connections: { start: number; end: number }[] = [];

    // Memory carried between frames.
    let tracks: Track[] = [];
    let nextId = 1;
    // Rotate
    let rotateId: number | null = null;
    let rotateGap = false; // true after the rotating hand was briefly lost
    let rotateArmed = false; // pinch has moved far enough to count as a camera drag
    let pinchStart: Point | null = null; // aim point where the current pinch began
    let trail: Point[] = [];
    let lastSmoothed: Point | null = null;
    // Zoom
    let zoomIds: string | null = null;
    let zoomTrails = new Map<number, Point[]>();
    let lastGap: number | null = null;
    let lastMid: Point | null = null; // midpoint between the hands, for two-hand pan
    // Editing
    let grabId: number | null = null; // hand holding a grab (handle or shape)
    let grabKind: PickHit = null;
    let cursorId: number | null = null; // hand the cursor is following
    let euroX: EuroState = null;
    let euroY: EuroState = null;
    let cursor: Point | null = null; // smoothed cursor, 0..1 of the viewport
    let cursorVisible = false;

    let lastVideoTime = -1;
    let lastStatus: Status = "loading";
    let lastState = { tracking: false, gesture: "none" as Gesture };

    const updateStatus = (s: Status) => {
      if (s !== lastStatus) {
        lastStatus = s;
        setStatus(s); // only re-render React when the label actually changes
      }
    };

    const sendState = (tracking: boolean, gesture: Gesture) => {
      if (tracking === lastState.tracking && gesture === lastState.gesture) return;
      lastState = { tracking, gesture };
      window.dispatchEvent(new CustomEvent("hand-state", { detail: { tracking, gesture } }));
    };

    const resetRotate = () => {
      rotateId = null;
      rotateGap = false;
      rotateArmed = false;
      pinchStart = null;
      trail = [];
      lastSmoothed = null;
    };

    const resetZoom = () => {
      zoomIds = null;
      zoomTrails = new Map();
      lastGap = null;
      lastMid = null;
    };

    const release = () => {
      if (grabId === null) return;
      grabId = null;
      grabKind = null;
      window.dispatchEvent(new CustomEvent("hand-release", { detail: {} }));
    };

    // Smoothed cursor for the hand `t` (resets the filter when the cursor switches hands).
    const updateCursor = (t: Track | null, pinching: boolean) => {
      if (!HAND_EDIT) return;
      if (!t || !t.point) {
        cursor = null;
        cursorId = null;
        euroX = euroY = null;
        if (cursorVisible) {
          cursorVisible = false;
          window.dispatchEvent(new CustomEvent("hand-cursor", { detail: { visible: false } }));
        }
        return;
      }
      if (cursorId !== t.id) {
        cursorId = t.id;
        euroX = euroY = null;
      }
      const raw = cursorFromPoint(t.point);
      const now = performance.now() / 1000;
      const fx = oneEuro(euroX, raw.x, now);
      const fy = oneEuro(euroY, raw.y, now);
      euroX = fx.state;
      euroY = fy.state;
      cursor = { x: fx.value, y: fy.value };
      cursorVisible = true;
      window.dispatchEvent(
        new CustomEvent("hand-cursor", {
          detail: { visible: true, x: cursor.x, y: cursor.y, pinching, grabbing: grabId !== null },
        }),
      );
    };

    // Ask the viewer what's under the cursor. It answers synchronously in detail.hit.
    const pick = (c: Point): PickHit => {
      const detail: { x: number; y: number; hit: PickHit } = { x: c.x, y: c.y, hit: null };
      window.dispatchEvent(new CustomEvent("hand-pick", { detail }));
      return detail.hit;
    };

    function draw(hands: Hand[], pinchFlags: boolean[], ratios: number[]) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const w = canvas.width;
      const h = canvas.height;

      hands.forEach((hand, i) => {
        const color = pinchFlags[i] ? "#2aa6e0" : "rgba(255,255,255,0.85)";
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 2;
        for (const { start, end } of connections) {
          ctx.beginPath();
          ctx.moveTo(hand[start].x * w, hand[start].y * h);
          ctx.lineTo(hand[end].x * w, hand[end].y * h);
          ctx.stroke();
        }
        for (const p of hand) {
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        if (pinchFlags[i]) {
          const p = pinchPoint(hand);
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      });
    }

    function frame() {
      rafId = requestAnimationFrame(frame);
      const video = videoRef.current;
      if (!video || !landmarker || video.readyState < 2) return;

      if (!enabledRef.current) {
        // Switched off: forget every gesture, clear the drawing, tell the viewer.
        if (lastStatus !== "off") {
          resetRotate();
          resetZoom();
          release();
          updateCursor(null, false);
          tracks = [];
          const c = canvasRef.current;
          c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
          sendState(false, "none");
          updateStatus("off");
        }
        return;
      }

      // Only run the model when the camera has produced a new frame.
      if (video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;

      const result = landmarker.detectForVideo(video, performance.now());
      const hands = result.landmarks as Hand[];
      const aspect = video.videoWidth / video.videoHeight || 1;

      // 1. Match this frame's hands to the hands we were already following, by wrist position.
      const wrists = hands.map((h) => h[0]);
      const match = matchHands(
        tracks.map((t) => t.wrist),
        wrists,
      );
      // A hand that reappeared far from where it vanished: give it back its old
      // (still pinching) track instead of treating it as a second hand.
      const matched = new Set(match.filter((m) => m >= 0));
      match.forEach((m, i) => {
        if (m >= 0) return;
        let best = -1;
        let bestD = Infinity;
        tracks.forEach((t, k) => {
          if (matched.has(k) || t.missing === 0 || !t.pinch.pinching) return;
          const d = distance(t.wrist, wrists[i]);
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        });
        if (best >= 0) {
          match[i] = best;
          matched.add(best);
        }
      });

      const seen = new Set<Track>();
      const ratios: number[] = [];
      const pinchFlags = hands.map((hand, i) => {
        let t = match[i] >= 0 ? tracks[match[i]] : undefined;
        if (!t) {
          t = { id: nextId++, wrist: wrists[i], pinch: NO_PINCH, missing: 0, age: 0, point: null };
          tracks.push(t);
        }
        // 2. Grab reading (pinch or fist), with hysteresis + release delay (see updatePinch).
        const ratio = grabRatio(hand, aspect);
        ratios.push(ratio);
        t.age += 1;
        t.pinch = t.age >= NEW_HAND_FRAMES ? updatePinch(t.pinch, ratio) : NO_PINCH;
        t.wrist = wrists[i];
        t.missing = 0;
        t.point = aimPoint(hand); // knuckle: steady while the fingers close
        seen.add(t);
        return t.pinch.pinching;
      });
      // Hands not seen this frame: keep them (and their pinch) for a short grace period.
      for (const t of tracks) {
        if (!seen.has(t)) {
          t.missing += 1;
          t.point = null;
        }
      }
      tracks = tracks.filter((t) => t.missing <= HAND_LOST_FRAMES);

      draw(hands, pinchFlags, ratios);

      // 3. Decide the gesture from hands that are pinching (including ones briefly lost).
      const pinching = tracks.filter((t) => t.pinch.pinching);
      let gesture: Gesture = "none";
      let editStatus: Status | null = null;

      // Cursor follows the grabbing hand, else the pinching hand, else the first visible hand.
      const grabTrack = grabId !== null ? (tracks.find((t) => t.id === grabId) ?? null) : null;
      const lead =
        (grabTrack?.point ? grabTrack : null) ??
        pinching.find((t) => t.point) ??
        tracks.find((t) => t.point) ??
        null;
      updateCursor(lead, pinching.length > 0);

      if (grabId !== null) {
        // HOLDING A GRAB: the grabbing hand drags; nothing else moves the camera.
        if (!grabTrack || !grabTrack.pinch.pinching) {
          release(); // pinch opened (or the hand is gone for good): viewer saves the size
          resetRotate();
          resetZoom();
        } else {
          if (grabTrack.point && cursor) {
            window.dispatchEvent(new CustomEvent("hand-drag", { detail: { x: cursor.x, y: cursor.y } }));
          }
          editStatus =
            grabKind === "handle" ? "stretching" : grabKind === "body" ? "scaling" : "selected";
        }
      } else if (pinching.length === 1) {
        const t = pinching[0];
        if (rotateId !== t.id) {
          resetRotate(); // new pinch or a different hand: no jump
          rotateId = t.id;
          pinchStart = t.point;
          // Pinch started: on a handle or shape -> grab it; on empty space -> rotate the camera.
          if (HAND_EDIT && cursor && cursorId === t.id) {
            const hit = pick(cursor);
            if (hit) {
              grabId = t.id;
              grabKind = hit;
              editStatus = hit === "handle" ? "stretching" : hit === "body" ? "scaling" : "selected";
            }
          }
        }
        if (grabId === null) {
          // ROTATE
          if (t.point && rotateGap) {
            // Hand is back after a short loss: carry on from where it is now, no jump.
            trail = [];
            lastSmoothed = null;
            rotateGap = false;
          }
          if (!t.point) rotateGap = true;
          // Don't rotate until the pinch actually moves (no wobble while pinching in place).
          if (t.point && !rotateArmed) {
            if (!pinchStart) pinchStart = t.point;
            if (distance(t.point, pinchStart) > ROTATE_START_DIST) {
              rotateArmed = true;
              trail = [];
              lastSmoothed = null;
            }
          }
          if (t.point && rotateArmed) {
            trail = pushWindow(trail, t.point, SMOOTH_FRAMES);
            const smoothed = averagePoints(trail);
            if (lastSmoothed) {
              const { dx, dy } = rotateDelta(lastSmoothed, smoothed);
              if (dx !== 0 || dy !== 0) {
                window.dispatchEvent(new CustomEvent("hand-rotate", { detail: { dx, dy } }));
              }
            }
            lastSmoothed = smoothed;
          }
          gesture = "rotate";
        }
      } else if (pinching.length === 2) {
        // ZOOM: both hands pinching. Smooth each pinch point separately,
        // then compare the gap between them to last frame's gap.
        resetRotate();
        const ids = pinching
          .map((t) => t.id)
          .sort((a, b) => a - b)
          .join(",");
        if (zoomIds !== ids) resetZoom();
        zoomIds = ids;
        if (pinching[0].point && pinching[1].point) {
          const smoothed = pinching.map((t) => {
            const tr = pushWindow(zoomTrails.get(t.id) ?? [], t.point!, SMOOTH_FRAMES);
            zoomTrails.set(t.id, tr);
            return averagePoints(tr);
          });
          const gap = distance(smoothed[0], smoothed[1], aspect);
          if (lastGap !== null) {
            const factor = zoomFactor(lastGap, gap);
            if (factor !== 1) {
              window.dispatchEvent(new CustomEvent("hand-zoom", { detail: { factor } }));
            }
          }
          lastGap = gap;
          // PAN: both hands moving together slides the view.
          const mid = { x: (smoothed[0].x + smoothed[1].x) / 2, y: (smoothed[0].y + smoothed[1].y) / 2 };
          if (lastMid) {
            const { dx, dy } = panDelta(lastMid, mid);
            if (dx !== 0 || dy !== 0) {
              window.dispatchEvent(new CustomEvent("hand-pan", { detail: { dx, dy } }));
            }
          }
          lastMid = mid;
        } else {
          // One hand briefly lost: hold still, and restart cleanly when it's back.
          zoomTrails = new Map();
          lastGap = null;
          lastMid = null;
        }
        gesture = "zoom";
      } else {
        resetRotate();
        resetZoom();
      }

      const tracking = hands.length > 0 || pinching.length > 0;
      sendState(tracking, gesture);
      updateStatus(
        editStatus ??
          (gesture === "rotate"
            ? "rotating"
            : gesture === "zoom"
              ? "zooming"
              : tracking
                ? "tracking"
                : "no-hand"),
      );
    }

    async function start() {
      setError(null);
      setWaiting(null);
      setStatus("loading"); // directly: this run's lastStatus already says "loading" after a Retry
      // Ask for the camera straight away (in parallel with the model download), so the browser's
      // permission prompt appears at once and a busy camera is reported instead of hanging.
      let cameraDone = false;
      const camera = navigator.mediaDevices
        .getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false })
        .catch((e: unknown) => {
          // A camera that can't do 640x480: take whatever it offers.
          if (e instanceof Error && e.name === "OverconstrainedError") return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          throw e;
        })
        .finally(() => {
          cameraDone = true;
        });
      let cameraError: unknown = null;
      camera.catch((e: unknown) => {
        cameraError = e; // reported below; also avoids an unhandled-rejection warning while the model loads
      });
      const slow = setTimeout(() => {
        if (!cameraDone && !cancelled) setWaiting("Waiting for the camera: allow it, or close other apps/tabs using it");
      }, CAMERA_SLOW_MS);
      try {
        const vision = await import("@mediapipe/tasks-vision"); // browser-only, so load lazily
        connections = vision.HandLandmarker.HAND_CONNECTIONS;
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
        const options = (delegate: "GPU" | "CPU") => ({
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: "VIDEO" as const,
          numHands: 2,
        });
        // Some laptops can't run the GPU path: fall back to the CPU one.
        const lm = await vision.HandLandmarker.createFromOptions(fileset, options("GPU")).catch(() =>
          vision.HandLandmarker.createFromOptions(fileset, options("CPU")),
        );
        if (cancelled) {
          lm.close();
          camera.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
          return;
        }
        landmarker = lm;

        const s = await camera;
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        clearTimeout(slow);
        setWaiting(null);

        const video = videoRef.current!;
        video.srcObject = s;
        await video.play();
        const canvas = canvasRef.current!;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        updateStatus("no-hand");
        frame();
      } catch (e) {
        clearTimeout(slow);
        camera.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => {});
        if (cancelled) return;
        // If the camera failed too, that's the one to fix first: give it a moment to report.
        if (!cameraDone) await Promise.race([camera.catch(() => {}), new Promise((ok) => setTimeout(ok, 1500))]);
        if (cancelled) return;
        setWaiting(null);
        setError(cameraErrorMessage(cameraError ?? e));
        updateStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close();
      release();
      window.dispatchEvent(new CustomEvent("hand-cursor", { detail: { visible: false } }));
      window.dispatchEvent(
        new CustomEvent("hand-state", { detail: { tracking: false, gesture: "none" } }),
      );
    };
  }, [attempt, parked]);

  const mirrored: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    transform: "scaleX(-1)", // mirror for display only; maths uses raw coords
  };

  const look = LOOK[theme];
  const editing = status === "stretching" || status === "scaling" || status === "selected";
  const moving = status === "rotating" || status === "zooming";
  const dot =
    status === "error"
      ? "#e5484d"
      : editing || moving
        ? look.accent
        : status === "tracking"
          ? "#16a34a"
          : look.muted;

  return (
    <div
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        width: PREVIEW_WIDTH,
        zIndex: 50,
        borderRadius: 6,
        overflow: "hidden",
        background: look.card,
        border: `1px solid ${look.border}`,
        boxShadow: "0 2px 10px rgba(0,0,0,0.12)",
        fontFamily: FONT,
        color: look.text,
      }}
    >
      <div style={{ position: "relative", width: "100%", aspectRatio: "4 / 3", background: "#111" }}>
        <video ref={videoRef} muted playsInline style={{ ...mirrored, objectFit: "cover", opacity: enabled ? 1 : 0.35 }} />
        <canvas ref={canvasRef} style={mirrored} />
      </div>
      <div style={{ padding: "7px 10px 8px", display: "grid", gap: 3 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: dot,
              flex: "none",
              transition: "background 150ms",
            }}
          />
          <span title={error ?? undefined} style={{ fontSize: 12, fontWeight: 600, flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {STATUS_LABEL[status]}
          </span>
          <button
            onClick={toggle}
            title="Turn hand tracking on/off (H)"
            style={{
              font: "inherit",
              fontSize: 11,
              fontWeight: 600,
              padding: 0,
              border: "none",
              background: "none",
              color: enabled ? look.muted : look.accent,
              cursor: "pointer",
            }}
          >
            {enabled ? "Turn off" : "Turn on"}
          </button>
        </div>
        <div
          style={{
            fontSize: 11,
            color: status === "error" ? "#e5484d" : look.muted,
            paddingLeft: 14,
            ...(error || waiting ? { lineHeight: 1.35 } : { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }),
          }}
        >
          {status === "error" && error ? error : status === "loading" && waiting ? waiting : parked ? "Camera paused while this tab is in the background" : HINT[status]}
        </div>
        {status === "error" && (
          <button
            onClick={() => setAttempt((n) => n + 1)}
            style={{
              justifySelf: "start",
              marginLeft: 14,
              marginTop: 2,
              font: "inherit",
              fontSize: 11,
              fontWeight: 600,
              padding: "2px 8px",
              borderRadius: 4,
              border: `1px solid ${look.accent}`,
              background: "none",
              color: look.accent,
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        )}
      </div>
    </div>
  );
}
