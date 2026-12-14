"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

type Props = { stageId: string; onCheckpoint?: (observation: string) => void };
type WSMessage = { type?: string; data?: string | CheckpointProof };
type CheckpointProof = { userId: string; stageId: string; observation: string; time: number; nonce: string; signature: string };
let authClient: SupabaseClient | undefined;
function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Supabaseの公開用設定がありません");
  return authClient ??= createClient(url, key);
}
function aquaEndpoint() {
  const source = process.env.NEXT_PUBLIC_TERMINAL_WS_URL;
  if (!source || !source.startsWith("wss://")) return null;
  try {
    const url = new URL(source);
    url.pathname = "/aqua/terminal";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}
async function apiCheckpoints(method: "GET" | "POST", proof?: CheckpointProof) {
  const { data, error } = await client().auth.getSession();
  if (error || !data.session?.access_token) throw new Error("Supabaseへの再ログインが必要です");
  const res = await fetch("/api/aqua/real-checkpoints", {
    method, cache: "no-store",
    headers: { Authorization: `Bearer ${data.session.access_token}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
    ...(proof ? { body: JSON.stringify(proof) } : {}),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `進捗API: ${res.status}`);
  return json;
}
export async function loadAquaRealCheckpoints(): Promise<string[]> {
  const result = await apiCheckpoints("GET");
  return Array.isArray(result.observations) ? result.observations.filter((s: unknown): s is string => typeof s === "string") : [];
}
export function AquaRealTerminal({ stageId, onCheckpoint }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const connected = useRef(false);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("OFFLINE");
  const endpoint = aquaEndpoint();

  useEffect(() => {
    let disposed = false;
    let term: Terminal | null = null;
    let fit: FitAddon | null = null;
    let observer: ResizeObserver | null = null;
    const initialize = async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !host.current) return;
      term = new Terminal({
        cursorBlink: true, convertEol: true, scrollback: 2000,
        fontSize: 14, fontFamily: "monospace",
        theme: { background: "#020b10", foreground: "#b5f5ca", cursor: "#51e2b6" },
      });
      fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host.current);
      fit.fit();
      terminal.current = term;
      term.writeln("PROJECT AQUA / Raspberry Pi Docker");
      term.writeln("接続ボタンから実Linuxへ接続してください。\r\n");
      term.onData(data => {
        const ws = socket.current;
        if (connected.current && ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "input", data }));
        }
      });
      observer = new ResizeObserver(() => {
        if (!term || !fit) return;
        try {
          fit.fit();
          const ws = socket.current;
          if (connected.current && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
          }
        } catch { /* detached */ }
      });
      observer.observe(host.current);
      setReady(true);
    };
    initialize().catch(() => { if (!disposed) setStatus("TERMINAL ERROR"); });
    return () => {
      disposed = true;
      connected.current = false;
      socket.current?.close();
      socket.current = null;
      observer?.disconnect();
      term?.dispose();
      terminal.current = null;
    };
  }, []);

  const disconnect = useCallback(() => {
    connected.current = false;
    const ws = socket.current;
    socket.current = null;
    ws?.close();
    setStatus("OFFLINE");
  }, []);

  const connect = useCallback(async () => {
    if (!endpoint || !ready) { setStatus("WSS URL未設定"); return; }
    disconnect();
    setStatus("AUTHENTICATING");
    try {
      const supabase = client();
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.access_token) { setStatus("再ログインが必要です"); return; }
      const token = data.session.access_token;
      const ws = new WebSocket(endpoint);
      socket.current = ws;
      terminal.current?.clear();
      terminal.current?.writeln(`PROJECT AQUA / ${stageId} / 実Linux接続中...\r\n`);
      setStatus("CONNECTING");
      ws.onmessage = event => {
        if (socket.current !== ws) return;
        let message: WSMessage;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.type === "status") {
          if (message.data === "auth_required") {
            ws.send(JSON.stringify({ type: "auth", access_token: token }));
            setStatus("AUTHENTICATING");
          } else if (message.data === "starting") {
            setStatus("DOCKER STARTING");
          } else if (message.data === "connected") {
            connected.current = true;
            setStatus("CONNECTED");
            if (terminal.current) {
              ws.send(JSON.stringify({ type: "resize", cols: terminal.current.cols, rows: terminal.current.rows }));
              terminal.current.focus();
            }
          }
        } else if (message.type === "aqua_checkpoint" && typeof message.data === "object" && message.data !== null) {
          const proof = message.data;
          void apiCheckpoints("POST", proof).then(result => {
            if (result.ok && typeof result.observation === "string") {
              onCheckpoint?.(result.observation);
              terminal.current?.writeln("\r\n[CHECKPOINT] Supabaseに達成状況を保存しました\r\n");
            }
          }).catch(err => terminal.current?.writeln(`\r\n[CHECKPOINT ERROR] ${err instanceof Error ? err.message : "保存失敗"}\r\n`));
        } else if (message.type === "output" && typeof message.data === "string") {
          terminal.current?.write(message.data);
        } else if (message.type === "error") {
          terminal.current?.writeln(`\r\n[ERROR] ${message.data ?? "不明なエラー"}`);
          setStatus("ERROR");
        }
      };
      ws.onerror = () => { if (socket.current === ws) setStatus("CONNECTION ERROR"); };
      ws.onclose = () => {
        if (socket.current !== ws) return;
        socket.current = null;
        connected.current = false;
        setStatus("DISCONNECTED");
        terminal.current?.writeln("\r\n[接続が終了しました]");
      };
    } catch (error) {
      terminal.current?.writeln(`\r\n[ERROR] ${error instanceof Error ? error.message : "認証エラー"}`);
      setStatus("CONNECTION ERROR");
    }
  }, [endpoint, ready, stageId, disconnect]);

  return (
    <section className="aqua-real-terminal" aria-label="AQUA実Linuxターミナル">
      <header className="terminal-titlebar">
        <span className="terminal-window-dots"><i/><i/><i/></span>
        <span>PROJECT AQUA / REAL LINUX</span>
        <strong>{status}</strong>
      </header>
      <div ref={host} style={{ minHeight: 340, height: 420, padding: 8, background: "#020b10", overflow: "hidden" }}/>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", padding: "10px 8px" }}>
        <button className="button primary" type="button" disabled={!ready} onClick={() => void connect()}>接続 / 再接続</button>
        <button className="button secondary" type="button" onClick={() => terminal.current?.clear()}>画面クリア</button>
        <button className="button secondary" type="button" onClick={() => { const ws = socket.current; if (connected.current && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "input", data: "\x03" })); }}>Ctrl+C</button>
        <button className="button secondary" type="button" onClick={disconnect}>切断</button>
      </div>
      <p style={{ fontSize: 12, padding: "0 10px 12px", opacity: .8 }}>
        Raspberry Pi上の隔離Docker環境です。ステージ1のチェックポイントは実Linuxの検証結果をSupabaseに保存します。FLAGと他ステージの判定は別工程です。
      </p>
    </section>
  );
}
