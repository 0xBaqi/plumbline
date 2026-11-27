// Vercel function: POST /api/check-evidence  { "job": "<job address>", "index": 0, "force": false }
import { CheckError, runCheck } from "../server/evidenceCheck.js";
import { realDeps } from "../server/providers.js";

export const config = { maxDuration: 60 };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function GET(): Response {
  return json(405, { error: "Use POST with {\"job\": \"<address>\", \"index\": 0}" });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await runCheck(body, realDeps());
    return json(200, result);
  } catch (e) {
    if (e instanceof CheckError) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: "Evidence check failed" });
  }
}
