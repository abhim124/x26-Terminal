import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Two clients, created lazily so importing this file never throws on a missing key.
// - Server client: secret (service role) key. Only use in route handlers / server code.
// - Browser client: publishable (anon) key. Read-only on `scene`, plus realtime.

let serverClient: SupabaseClient | null = null;
let browserClient: SupabaseClient | null = null;

function requireEnv(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function getServerSupabase(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error("getServerSupabase() must only be called on the server");
  }
  serverClient ??= createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL),
    requireEnv("SUPABASE_SERVICE_ROLE_KEY", process.env.SUPABASE_SERVICE_ROLE_KEY),
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  return serverClient;
}

export function getBrowserSupabase(): SupabaseClient {
  browserClient ??= createClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL),
    requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    { auth: { persistSession: false } },
  );
  return browserClient;
}
