import type { NextRequest } from "next/server";
import { authenticate } from "@/app/api/_lib/auth";
import { ScenarioRuntimeError, LabError } from "./errors.server";
import { getScenarioMode } from "./runtime.server";
import type { SessionAccess, ReportFields } from "./session-types";
import type { BlueActionCode } from "./aqua";
import { SimulatorScenarioRuntime } from "./simulator.server";

type Slot = "normal" | "practice";
type StoredRow = { snapshot: unknown; session_token: string; revision: number };
const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
function fail(code: string, message: string, status = 400): never { throw new LabError(code, message, status); }
function text(v: unknown): string { return typeof v === "string" ? v : ""; }
function evidenceFields(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === "string")) as Record<string, string>;
}
function checkRequest(request: Request, mutation: boolean) {
  if (getScenarioMode() !== "simulator") throw new ScenarioRuntimeError();
  const url = new URL(request.url);
  const local = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);
  const host = request.headers.get("host") ?? url.host;
  let origin: URL;
  try { origin = new URL(`${url.protocol}//${host}`); } catch { return fail("ORIGIN_REJECTED", "接続先を確認してください。", 403); }
  if (origin.host !== url.host || (origin.protocol !== "https:" && !local(origin.hostname))) fail("ORIGIN_REJECTED", "接続先を確認してください。", 403);
  if (request.headers.get("sec-fetch-site") === "cross-site") fail("ORIGIN_REJECTED", "同じサイトから操作してください。", 403);
  if (mutation && (request.headers.get("origin") !== origin.origin || !request.headers.get("content-type")?.startsWith("application/json"))) fail("ORIGIN_REJECTED", "同じサイトからJSONで送信してください。", 403);
}
async function body(request: Request): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get("content-length"));
  if (length > 512_000) fail("BODY_TOO_LARGE", "入力が長すぎます。", 413);
  const raw = await request.text();
  if (raw.length > 512_000) fail("BODY_TOO_LARGE", "入力が長すぎます。", 413);
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return fail("INVALID_BODY", "JSONを確認してください。"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) fail("INVALID_BODY", "入力を確認してください。");
  return data as Record<string, unknown>;
}
function response(data: Record<string, unknown>, status = 200) { return Response.json(data, { status, headers: noStore }); }

/** Server-side storage. Nothing in the browser may select or modify this table directly. */
export async function handleSessionRequest(request: Request, id?: string, operation?: string) {
  let runtime: SimulatorScenarioRuntime | undefined;
  try {
    checkRequest(request, request.method !== "GET");
    const auth = await authenticate(request as NextRequest);
    if (!auth) return response({ error: { code: "AUTHENTICATION_REQUIRED", message: "ICS Labにログインしてください。" } }, 401);
    const data = request.method === "POST" ? await body(request) : {};
    const slot: Slot = data.slot === "practice" ? "practice" : "normal";
    const selector = () => auth.admin.from("aqua_sessions").select("snapshot,session_token,revision").eq("user_id", auth.user.id).eq("slot", slot);
    const { data: existing, error: readError } = await selector().maybeSingle();
    if (readError) throw readError;
    const row = existing as StoredRow | null;
    if (request.method === "POST" && !id) {
      // A new session explicitly replaces the previous session for this user and slot.
      runtime = SimulatorScenarioRuntime.fromCloudSnapshot();
      const started = await runtime.start(text(data.labId), slot);
      const snapshot = JSON.parse(runtime.cloudSnapshot());
      const { error } = await auth.admin.from("aqua_sessions").upsert({
        user_id: auth.user.id, slot, snapshot, session_token: started.token,
        revision: (row?.revision ?? -1) + 1, updated_at: new Date().toISOString()
      }, { onConflict: "user_id,slot" });
      if (error) throw error;
      return response({ session: started.session }, 201);
    }
    if (!row) fail("SESSION_NOT_FOUND", "このアカウントにはまだ演習がありません。", 404);
    const snapshot = typeof row.snapshot === "string" ? row.snapshot : JSON.stringify(row.snapshot);
    runtime = SimulatorScenarioRuntime.fromCloudSnapshot(snapshot);
    const snapshotData = JSON.parse(snapshot) as { sessions?: { id: string }[] };
    const sessionId = snapshotData.sessions?.[0]?.id;
    if (!sessionId) fail("SESSION_NOT_FOUND", "演習データがありません。", 404);
    if (id && id !== "current" && id !== sessionId) fail("SESSION_NOT_FOUND", "セッションが見つかりません。", 404);
    const access: SessionAccess = { sessionId, token: row.session_token };
    const current = await runtime.getSession(access);
    if (current.exerciseMode !== slot) fail("INVALID_SESSION", "演習モードが一致しません。", 409);
    // Read-only operations don't rewrite the server's state.
    if ((!operation && request.method === "GET") || (operation === "restore" && request.method === "POST")) return response({ session: current });
    if (operation === "materials") fail("COMMAND_REQUIRED", "教材はターミナルのコマンドで調査してください。", 409);
    if (request.method !== "POST") fail("NOT_FOUND", "操作が見つかりません。", 404);
    let result: Record<string, unknown>;
    let nextToken = row.session_token;
    if (operation === "commands") result = await runtime.executeCommand(access, text(data.stageId), text(data.command));
    else if (operation === "reset") {
      const started = await runtime.reset(access);
      nextToken = started.token;
      result = { session: started.session };
    }
    else if (operation === "flags") {
      let realS01Verified = false;
      if (text(data.stageId) === "S01" && slot === "normal") {
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .in("observation", ["S01:services", "S01:discovery"]);
        if (checkpointError) throw checkpointError;
        const found = new Set((checkpoints ?? []).map(row => row.observation));
        realS01Verified = found.has("S01:services") && found.has("S01:discovery");
      }
      let realS02Verified = false;
      if (text(data.stageId) === "S02" && slot === "normal") {
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .in("observation", ["S02:source", "S02:inspection"]);
        if (checkpointError) throw checkpointError;
        const found = new Set((checkpoints ?? []).map(row => row.observation));
        realS02Verified = found.has("S02:source") && found.has("S02:inspection");
      }
      let realS03Verified = false;
      if (text(data.stageId) === "S03" && slot === "normal") {
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .eq("observation", "S03:memo");
        if (checkpointError) throw checkpointError;
        realS03Verified = (checkpoints ?? []).some(row => row.observation === "S03:memo");
      }
      let realS04Verified = false;
      if (text(data.stageId) === "S04" && slot === "normal") {
        const required = ["S04:connected", "S04:permissions", "S04:readme"];
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .in("observation", required);
        if (checkpointError) throw checkpointError;
        const found = new Set((checkpoints ?? []).map(row => row.observation));
        realS04Verified = required.every(value => found.has(value));
      }
      let realS05Verified = false;
      if (text(data.stageId) === "S05" && slot === "normal") {
        const required = ["S05:log-read", "S05:log-filter"];
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .in("observation", required);
        if (checkpointError) throw checkpointError;
        const found = new Set((checkpoints ?? []).map(row => row.observation));
        realS05Verified = required.every(value => found.has(value));
      }
      result = {
        session: await runtime.submitFlag(
          access,
          text(data.stageId),
          text(data.flag),
          evidenceFields(data.evidence),
          realS01Verified,
          realS02Verified,
          realS03Verified,
          realS04Verified,
          realS05Verified
        )
      };
    }
    else if (operation === "hints") {
      const hint = await runtime.getHint(access, text(data.stageId), typeof data.index === "number" ? data.index : -1);
      result = { ...hint, session: await runtime.getSession(access) };
    }
    else if (operation === "stage5-evidence") {
      let realS05Verified = false;
      if (slot === "normal") {
        const required = ["S05:log-read", "S05:log-filter"];
        const { data: checkpoints, error: checkpointError } = await auth.admin
          .from("aqua_real_checkpoints")
          .select("observation")
          .eq("user_id", auth.user.id)
          .in("observation", required);
        if (checkpointError) throw checkpointError;
        const found = new Set((checkpoints ?? []).map(row => row.observation));
        realS05Verified = required.every(value => found.has(value));
      }
      result = await runtime.stage5Evidence(
        access,
        { sourceIp: text(data.sourceIp), firstEventTimestampUtc: text(data.firstEventTimestampUtc) },
        realS05Verified
      );
    }
    else if (operation === "report") {
      const fields = evidenceFields(data.report);
      const report: ReportFields = { observations: text(fields.observations), evidence: text(fields.evidence), timeline: text(fields.timeline), improvements: text(fields.improvements), ...(text(data.track) === "blue" ? { impact: text(fields.impact) } : {}) };
      result = { session: await runtime.submitReport(access, text(data.track) as "red" | "blue", report) };
    }
    else if (operation === "blue-actions") result = { session: await runtime.performBlueAction(access, text(data.action) as BlueActionCode) };
    else if (operation === "blue-check") result = await runtime.checkBlueJudgment(access, text(data.judgmentId), data.answer);
    else if (operation === "blue-observe") result = { session: await runtime.observeRecovery(access) };
    else if (operation === "blue-hints") {
      const hint = await runtime.getBlueHint(access, text(data.judgmentId), typeof data.index === "number" ? data.index : -1);
      result = { ...hint, session: await runtime.getSession(access) };
    }
    else fail("NOT_FOUND", "操作が見つかりません。", 404);
    const nextSnapshot = JSON.parse(runtime.cloudSnapshot());
    // Compare-and-swap avoids silently overwriting progress from another tab.
    const { data: updated, error: writeError } = await auth.admin.from("aqua_sessions")
      .update({ snapshot: nextSnapshot, session_token: nextToken, revision: row.revision + 1, updated_at: new Date().toISOString() })
      .eq("user_id", auth.user.id).eq("slot", slot).eq("revision", row.revision)
      .select("revision").maybeSingle();
    if (writeError) throw writeError;
    if (!updated) fail("SESSION_CONFLICT", "別のタブで進捗が更新されました。再読み込みしてください。", 409);
    return response(result, operation === "reset" ? 201 : 200);
  } catch (e) {
    if (e instanceof LabError) return response({ error: { code: e.code, message: e.message } }, e.status);
    console.error("AQUA session API error", e);
    return response({ error: { code: "INTERNAL_ERROR", message: "演習を処理できませんでした。設定や接続を確認してください。" } }, 500);
  } finally { runtime?.dispose(); }
}
