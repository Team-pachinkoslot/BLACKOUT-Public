import { createClient } from "@supabase/supabase-js";

/** Same bearer-token validation pattern as GRID LAB; no service-role key needed. */
export async function getAquaUser(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("Supabase authentication is not configured");
  const match = request.headers.get("authorization")?.match(/^Bearer (.+)$/i);
  if (!match) return null;
  const supabase = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.auth.getUser(match[1]);
  return error ? null : data.user;
}
