"use client";

// Listens for the `hand-state` event that HandControls dispatches (see CLAUDE.md).

import { useEffect, useState } from "react";

export type Gesture = "none" | "rotate" | "zoom";
export type HandState = { tracking: boolean; gesture: Gesture };

export function useHandState(): HandState {
  const [handState, setHandState] = useState<HandState>({ tracking: false, gesture: "none" });

  useEffect(() => {
    const onHandState = (e: Event) => {
      const d = (e as CustomEvent<Partial<HandState>>).detail;
      const gesture: Gesture = d?.gesture === "rotate" || d?.gesture === "zoom" ? d.gesture : "none";
      setHandState({ tracking: Boolean(d?.tracking), gesture });
    };
    window.addEventListener("hand-state", onHandState);
    return () => window.removeEventListener("hand-state", onHandState);
  }, []);

  return handState;
}
