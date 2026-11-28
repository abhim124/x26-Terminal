import { NotFoundError, ValidationError } from "@/lib/scene-store";

// Shared helpers for the API route handlers. `_lib` is a private folder, so it is not a route.

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { ...CORS_HEADERS, "Cache-Control": "no-store" },
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ValidationError("Body must be valid JSON");
  }
}

/** Runs a handler and turns thrown errors into `{ error }` responses (4xx for bad input, 500 otherwise). */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError) return json({ error: err.message }, 400);
    if (err instanceof NotFoundError) return json({ error: err.message }, 404);
    console.error("[api]", err);
    return json({ error: err instanceof Error ? err.message : "Internal error" }, 500);
  }
}
