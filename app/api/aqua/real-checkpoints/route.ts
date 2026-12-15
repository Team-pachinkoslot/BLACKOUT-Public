import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const OBSERVATIONS = new Set(["S01:services", "S01:discovery", "S02:source", "S02:inspection", "S03:memo", "S04:connected", "S04:permissions", "S04:readme", "S05:log-read", "S05:log-filter"]);
const HEADERS = { "Cache-Control": "private, no-store" };

function clients() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anon || !secret) throw new Error("Supabaseのサーバー設定が不足しています");
  return {
    auth: createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } }),
    admin: createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } }),
  };
}
async function userAndAdmin(request: NextRequest) {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return null;
  const { auth, admin } = clients();
  const { data, error } = await auth.auth.getUser(token);
  if (error || !data.user) return null;
  return { userId: data.user.id, admin };
}
function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: HEADERS });
}
export async function GET(request: NextRequest) {
  try {
    const context = await userAndAdmin(request);
    if (!context) return error("ログインが必要です", 401);
    const { data, error: dbError } = await context.admin.from("aqua_real_checkpoints")
      .select("observation").eq("user_id", context.userId);
    if (dbError) { console.error("AQUA checkpoint DB error:", dbError.message); return error("進捗の取得に失敗しました", 500); }
    return NextResponse.json({ observations: (data ?? []).map(row => row.observation) }, { headers: HEADERS });
  } catch (err) {
    console.error("AQUA checkpoints GET:", err instanceof Error ? err.message : "unknown");
    return error("サーバー設定を確認してください", 500);
  }
}
export async function POST(request: NextRequest) {
  try {
    const origin = request.headers.get("origin");
    if (origin !== new URL(request.url).origin) return error("Originが正しくありません", 403);
    if (!request.headers.get("content-type")?.startsWith("application/json")) return error("JSONが必要です", 415);
    const context = await userAndAdmin(request);
    if (!context) return error("ログインが必要です", 401);
    const body = await request.text();
    if (body.length > 2048) return error("データが大きすぎます", 413);
    const proof = JSON.parse(body) as Record<string, unknown>;
    if (typeof proof.userId !== "string" || proof.userId !== context.userId ||
        !["S01", "S02", "S03", "S04", "S05"].includes(String(proof.stageId)) ||
        typeof proof.observation !== "string" ||
        !proof.observation.startsWith(`${proof.stageId}:`) ||
        !OBSERVATIONS.has(proof.observation) || typeof proof.time !== "number" ||
        !Number.isSafeInteger(proof.time) || Math.abs(Date.now() - proof.time) > 60_000 ||
        typeof proof.nonce !== "string" || !/^[a-f0-9]{32}$/.test(proof.nonce) ||
        typeof proof.signature !== "string" || !/^[a-f0-9]{64}$/.test(proof.signature)) {
      return error("検証データが正しくありません", 400);
    }
    const sharedSecret = process.env.AQUA_CHECKPOINT_HMAC_SECRET;
    if (!sharedSecret || sharedSecret.length < 32) return error("サーバー設定を確認してください", 500);
    const payload = `${proof.userId}\n${proof.stageId}\n${proof.observation}\n${proof.time}\n${proof.nonce}`;
    const expected = createHmac("sha256", sharedSecret).update(payload).digest();
    const supplied = Buffer.from(proof.signature, "hex");
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) return error("検証に失敗しました", 403);
    const { error: dbError } = await context.admin.from("aqua_real_checkpoints")
      .upsert({ user_id: context.userId, observation: proof.observation }, { onConflict: "user_id,observation", ignoreDuplicates: true });
    if (dbError) { console.error("AQUA checkpoint DB error:", dbError.message); return error("進捗の保存に失敗しました", 500); }
    return NextResponse.json({ ok: true, observation: proof.observation }, { headers: HEADERS });
  } catch (err) {
    console.error("AQUA checkpoints POST:", err instanceof Error ? err.message : "unknown");
    return error("検証データの処理に失敗しました", 400);
  }
}
