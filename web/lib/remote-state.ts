import { getServerSupabase } from "@/lib/supabase";

// Shared server-side state for the HOSTED Forge voice tools (/api/mcp), kept in the `scene` table's row 2
// (row 1 stays the scene, as in CLAUDE.md). Serverless requests can land on different instances, so
// nothing can live in memory between "add a box…" and "yes".
//   pending: the add / build / clear waiting for the user's "yes"
//   action:  something the open Forge page should offer to open (an Onshape doc, a slicer link)

const STATE_ROW_ID = 2;

export type PendingAction = { tool: string; args: Record<string, unknown>; expires: number };
export type RemoteAction = { id: string; kind: "onshape" | "slicer"; label: string; url: string; file?: string; at: number };
type RemoteState = { pending?: PendingAction | null; action?: RemoteAction | null };

async function readState(): Promise<RemoteState> {
  const { data, error } = await getServerSupabase().from("scene").select("data").eq("id", STATE_ROW_ID).maybeSingle();
  if (error) throw new Error(`Failed to load state: ${error.message}`);
  return (data?.data as RemoteState | undefined) ?? {};
}

async function writeState(patch: Partial<RemoteState>): Promise<void> {
  const next = { ...(await readState()), ...patch };
  const { error } = await getServerSupabase().from("scene").upsert({ id: STATE_ROW_ID, data: next });
  if (error) throw new Error(`Failed to save state: ${error.message}`);
}

export async function getPending(): Promise<PendingAction | null> {
  const p = (await readState()).pending ?? null;
  return p && p.expires > Date.now() ? p : null;
}

export async function setPending(p: PendingAction | null): Promise<void> {
  await writeState({ pending: p });
}

export async function getAction(): Promise<RemoteAction | null> {
  return (await readState()).action ?? null;
}

export async function setAction(a: Omit<RemoteAction, "id" | "at">): Promise<RemoteAction> {
  const action: RemoteAction = { ...a, id: Math.random().toString(36).slice(2, 10), at: Date.now() };
  await writeState({ action });
  return action;
}
