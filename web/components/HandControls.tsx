"use client";

// Webcam preview + MediaPipe hand tracking. Never touches scene data:
// it only dispatches the browser events defined in CLAUDE.md
// (hand-rotate, hand-zoom, hand-state).

import { useCallback, useEffect, useRef, useState } from "react";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import {
  averagePoints,
  distance,
  HAND_LOST_FRAMES,
  matchHands,
  NEW_HAND_FRAMES,
  NO_PINCH,
  pinchPoint,
  grabRatio,
  pushWindow,
  rotateDelta,
  SMOOTH_FRAMES,
  updatePinch,
  zoomFactor,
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
type Status = "loading" | "error" | "off" | "no-hand" | "tracking" | "rotating" | "zooming";

const STATUS_LABEL: Record<Status, string> = {
  loading: "Starting camera…",
  error: "Camera error",
  "no-hand": "No hand",
  tracking: "Tracking",
  rotating: "Rotating",
  zooming: "Zooming",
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

export default function HandControls() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);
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
    let trail: Point[] = [];
    let lastSmoothed: Point | null = null;
    // Zoom
    let zoomIds: string | null = null;
    let zoomTrails = new Map<number, Point[]>();
    let lastGap: number | null = null;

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
      trail = [];
      lastSmoothed = null;
    };

    const resetZoom = () => {
      zoomIds = null;
      zoomTrails = new Map();
      lastGap = null;
    };

    function draw(hands: Hand[], pinchFlags: boolean[], ratios: number[]) {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const w = canvas.width;
      const h = canvas.height;

      hands.forEach((hand, i) => {
        const color = pinchFlags[i] ? "#22c55e" : "#ffffff";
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
        // Live pinch number next to the wrist, for tuning. The canvas is mirrored
        // with CSS, so flip the text back to make it readable.
        const wr = hand[0];
        ctx.save();
        ctx.scale(-1, 1);
        ctx.font = "bold 28px system-ui, sans-serif";
        ctx.lineWidth = 4;
        ctx.strokeStyle = "#000";
        const label = ratios[i].toFixed(2);
        ctx.strokeText(label, -wr.x * w - 30, wr.y * h + 40);
        ctx.fillText(label, -wr.x * w - 30, wr.y * h + 40);
        ctx.restore();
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
        // 2. Pinch ratio, with hysteresis + release delay (see updatePinch).
        const ratio = grabRatio(hand, aspect);
        ratios.push(ratio);
        t.age += 1;
        t.pinch = t.age >= NEW_HAND_FRAMES ? updatePinch(t.pinch, ratio) : NO_PINCH;
        t.wrist = wrists[i];
        t.missing = 0;
        t.point = pinchPoint(hand);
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

      if (pinching.length === 1) {
        // ROTATE: exactly one hand pinching.
        resetZoom();
        const t = pinching[0];
        if (rotateId !== t.id) resetRotate(); // new pinch or a different hand: no jump
        rotateId = t.id;
        if (t.point && rotateGap) {
          // Hand is back after a short loss: carry on from where it is now, no jump.
          trail = [];
          lastSmoothed = null;
          rotateGap = false;
        }
        if (!t.point) rotateGap = true;
        if (t.point) {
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
        // If the hand is briefly lost (t.point null) we just hold: no movement, no reset.
        gesture = "rotate";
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
        } else {
          // One hand briefly lost: hold still, and restart cleanly when it's back.
          zoomTrails = new Map();
          lastGap = null;
        }
        gesture = "zoom";
      } else {
        resetRotate();
        resetZoom();
      }

      const tracking = hands.length > 0 || pinching.length > 0;
      sendState(tracking, gesture);
      updateStatus(
        gesture === "rotate"
          ? "rotating"
          : gesture === "zoom"
            ? "zooming"
            : tracking
              ? "tracking"
              : "no-hand",
      );
    }

    async function start() {
      try {
        const vision = await import("@mediapipe/tasks-vision"); // browser-only, so load lazily
        connections = vision.HandLandmarker.HAND_CONNECTIONS;
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
        const lm = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
          runningMode: "VIDEO",
          numHands: 2,
        });
        if (cancelled) {
          lm.close();
          return;
        }
        landmarker = lm;

        const s = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: "user" },
          audio: false,
        });
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;

        const video = videoRef.current!;
        video.srcObject = s;
        await video.play();
        const canvas = canvasRef.current!;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        updateStatus("no-hand");
        frame();
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        updateStatus("error");
      }
    }

    start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      landmarker?.close();
      window.dispatchEvent(
        new CustomEvent("hand-state", { detail: { tracking: false, gesture: "none" } }),
      );
    };
  }, []);

  const mirrored: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    transform: "scaleX(-1)", // mirror for display only; maths uses raw coords
  };

  return (
    <div
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        width: PREVIEW_WIDTH,
        zIndex: 50,
        borderRadius: 8,
        overflow: "hidden",
        background: "#000",
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <div style={{ position: "relative", width: "100%", aspectRatio: "4 / 3" }}>
        <video ref={videoRef} muted playsInline style={{ ...mirrored, objectFit: "cover" }} />
        <canvas ref={canvasRef} style={mirrored} />
      </div>
      <div
        title={error ?? undefined}
        style={{
          padding: "4px 8px",
          fontSize: 12,
          color: "#fff",
          background:
            status === "rotating" || status === "zooming"
              ? "#16a34a"
              : status === "tracking"
                ? "#2563eb"
                : "#374151",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span>
          {STATUS_LABEL[status]}
          {error ? `: ${error}` : ""}
        </span>
        <button
          onClick={toggle}
          title="Turn hand tracking on/off (H)"
          style={{
            font: "inherit",
            fontSize: 11,
            padding: "2px 8px",
            borderRadius: 4,
            border: "1px solid rgba(255,255,255,0.5)",
            background: enabled ? "transparent" : "#dc2626",
            color: "#fff",
            cursor: "pointer",
          }}
        >
          {enabled ? "Hands: ON" : "Hands: OFF"}
        </button>
      </div>
    </div>
  );
}
