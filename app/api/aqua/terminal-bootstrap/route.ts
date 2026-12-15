import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { authenticate } from "@/app/api/_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

function failure(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}

function matchesSecret(provided: string, expected: string) {
  if (
    !/^[a-f0-9]{64}$/i.test(provided) ||
    !/^[a-f0-9]{64}$/i.test(expected)
  ) {
    return false;
  }

  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();

  return timingSafeEqual(a, b);
}

export async function POST(request: NextRequest) {
  try {
    // Raspberry Pi専用の秘密キーを確認
    const expected = process.env.AQUA_FLAG_BRIDGE_SECRET;
    const supplied =
      request.headers.get("x-aqua-bridge-secret") ?? "";

    if (!expected || !matchesSecret(supplied, expected)) {
      return failure("Forbidden", 403);
    }

    // Supabaseのアクセストークンを検証
    const auth = await authenticate(request);

    if (!auth) {
      return failure("Unauthorized", 401);
    }

    // ログイン中のユーザーの演習セッションを取得
    const { data, error } = await auth.admin
      .from("aqua_sessions")
      .select("snapshot")
      .eq("user_id", auth.user.id)
      .eq("slot", "normal")
      .maybeSingle();

    if (error) {
      console.error("AQUA bootstrap DB error:", error.message);
      return failure("Database error", 500);
    }

    if (!data) {
      return failure("AQUA session not found", 404);
    }

    // 保存されているスナップショットを復元
    const snapshot =
      typeof data.snapshot === "string"
        ? JSON.parse(data.snapshot)
        : data.snapshot;

    if (
      !Array.isArray(snapshot?.sessions) ||
      snapshot.sessions.length !== 1 ||
      typeof snapshot.sessions[0]?.data !== "string"
    ) {
      return failure("Invalid session data", 409);
    }

    const session = JSON.parse(snapshot.sessions[0].data);

    // セッションID・有効期限・FLAG形式を確認
    if (
      typeof session.id !== "string" ||
      typeof session.expiresAt !== "string" ||
      !Number.isFinite(Date.parse(session.expiresAt)) ||
      Date.parse(session.expiresAt) <= Date.now() ||
      typeof session.flags?.S01 !== "string" ||
      !/^(?:FLAG\{S01_[a-f0-9]{12}\}|AQUA\{S01_[a-f0-9]{48}\})$/.test(session.flags.S01)
    ) {
      return failure("Invalid or expired AQUA session", 409);
    }

    // Raspberry Piだけにセッション固有のFLAGを返す
    return Response.json(
      {
        stageId: "S01",
        sessionId: session.id,
        flag: session.flags.S01,
        unlockedStages: Array.isArray(session.completedStages) &&
          session.completedStages.includes("S04") ? ["S05"] : [],
        flags: {
          ...(Array.isArray(session.completedStages) &&
          session.completedStages.includes("S01") &&
          typeof session.flags?.S02 === "string" &&
          /^(?:FLAG\{S02_[a-f0-9]{12}\}|AQUA\{S02_[a-f0-9]{48}\})$/.test(session.flags.S02)
            ? { S02: session.flags.S02 }
            : {}),
          ...(Array.isArray(session.completedStages) &&
          session.completedStages.includes("S02") &&
          typeof session.flags?.S03 === "string" &&
          /^(?:FLAG\{S03_[a-f0-9]{12}\}|AQUA\{S03_[a-f0-9]{48}\})$/.test(session.flags.S03)
            ? { S03: session.flags.S03 }
            : {}),
          ...(Array.isArray(session.completedStages) &&
          session.completedStages.includes("S03") &&
          typeof session.flags?.S04 === "string" &&
          /^(?:FLAG\{S04_[a-f0-9]{12}\}|AQUA\{S04_[a-f0-9]{48}\})$/.test(session.flags.S04)
            ? { S04: session.flags.S04 }
            : {}),
        },
      },
      { headers }
    );
  } catch (err) {
    console.error(
      "AQUA terminal bootstrap:",
      err instanceof Error ? err.message : "unknown"
    );

    return failure("Bootstrap failed", 500);
  }
}
