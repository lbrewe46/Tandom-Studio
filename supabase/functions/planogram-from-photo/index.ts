// Create a planogram from photos or a PDF — Edge Function entry point. Logic lives in ../_shared/photo-planogram-handler.js.
// Needs ANTHROPIC_API_KEY (same secret as Ask Tandom). Optional: PHOTO_PLANOGRAM_MODEL.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handlePhotoPlanogram } from "../_shared/photo-planogram-handler.js";

const DEFAULT_MODEL = "claude-sonnet-5-5";

async function callModel({ system, messages }: { system: string; messages: unknown[] }) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json", "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!, "anthropic-version": "2023-06-01",
      // only needed when the API key is not scoped to a workspace
      ...(Deno.env.get("ANTHROPIC_WORKSPACE_ID") ? { "anthropic-workspace-id": Deno.env.get("ANTHROPIC_WORKSPACE_ID")! } : {}),
    },
    body: JSON.stringify({ model: Deno.env.get("PHOTO_PLANOGRAM_MODEL") || DEFAULT_MODEL, max_tokens: 16000, system, messages }),
  });
  if (!res.ok) throw new Error(`model API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return await res.json();
}

Deno.serve((req: Request) => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return handlePhotoPlanogram(req, db, { callModel, configured: !!Deno.env.get("ANTHROPIC_API_KEY"), modelName: Deno.env.get("PHOTO_PLANOGRAM_MODEL") || DEFAULT_MODEL });
});
