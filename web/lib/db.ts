import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServerSupabase } from "@/lib/supabase";

// Server-side storage for the `scene` table. With the Supabase keys set (Vercel), this is Supabase.
// Without them (a local test run), rows are kept in web/.forge-local/scene.json instead, so Forge
// runs on any laptop with no accounts. The viewer then updates by polling instead of realtime.
// Only the calls the app uses are supported: from("scene").select("data").eq("id", n).maybeSingle()
// and from("scene").upsert({ id, data }).

export const usingLocalDb = () => !process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY;

const DIR = join(process.cwd(), ".forge-local");
const FILE = join(DIR, "scene.json");

type Rows = Record<string, unknown>;

function readRows(): Rows {
  try {
    return JSON.parse(readFileSync(FILE, "utf8")) as Rows;
  } catch {
    return {};
  }
}

function writeRows(rows: Rows) {
  mkdirSync(DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows, null, 2));
  renameSync(tmp, FILE); // atomic: a reader never sees a half-written file
}

const localDb = {
  from: () => ({
    select: () => ({
      eq: (_column: string, id: number) => ({
        maybeSingle: async () => {
          const rows = readRows();
          return { data: String(id) in rows ? { data: rows[String(id)] } : null, error: null };
        },
      }),
    }),
    upsert: async (row: { id: number; data: unknown }) => {
      const rows = readRows();
      rows[String(row.id)] = row.data;
      writeRows(rows);
      return { error: null };
    },
  }),
};

let warned = false;

export function getServerDb(): SupabaseClient {
  if (!usingLocalDb()) return getServerSupabase();
  if (!warned) {
    warned = true;
    console.log(`[forge] No Supabase keys: saving the model to ${FILE} (local test mode).`);
  }
  return localDb as unknown as SupabaseClient;
}
