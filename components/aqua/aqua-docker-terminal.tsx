"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

function aquaWsEndpoint(): string | null {
  const direct = process.env.NEXT_PUBLIC_AQUA_TERMINAL_WS_URL;
  const grid = process.env.NEXT_PUBLIC_TERMINAL_WS_URL;
  const url = direct || (grid?.endsWith("/terminal") ? grid.slice(0, -"/terminal".length) + "/aqua/terminal" : null);
  if (!url || !url.startsWith("wss://")) return null;
  try { const parsed = new URL(url); return parsed.pathname === "/aqua/terminal" ? url : null; }
  catch { return null; }
}

export function AquaDockerTerminal() {
  const element = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const ready = useRef(false);
  const mounted = useRef(true);
  const [status, setStatus] = useState("OFFLINE");
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let activeTerm: Terminal | null = null;
    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"), import("@xterm/addon-fit")
      ]);
      if (disposed || !element.current) return;
      activeTerm = new Terminal({ cursorBlink: true, convertEol: true, fontSize: 14, scrollback: 2000, theme: {background: "#020b10", foreground: "#b5f5ca", cursor: "#51e2b6"} });
      const addon = new FitAddon();
      activeTerm.loadAddon(addon);
      activeTerm.open(element.current);
      addon.fit();
      term.current = activeTerm;
      fit.current = addon;
      activeTerm.writeln("PROJECT AQUA / Raspberry Pi Docker");
      activeTerm.writeln("接続ボタンで隔離されたLinux演習環境を起動します。\r\n");
      activeTerm.onData(data => {
        const ws = socket.current;
        if (ready.current && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:"input",data}));
      });
      observer = new ResizeObserver(() => {
        try {
          addon.fit();
          const ws = socket.current;
          if (ready.current && ws?.readyState === WebSocket.OPEN && term.current) ws.send(JSON.stringify({type:"resize",cols:term.current.cols,rows:term.current.rows}));
        } catch { /* terminal unmounted */ }
      });
      observer.observe(element.current);
      setInitialized(true);
    })().catch(() => {if (!disposed) setStatus("TERMINAL ERROR");});
    return () => {
      disposed = true; mounted.current = false; ready.current = false;
      socket.current?.close(); socket.current = null;
      observer?.disconnect(); activeTerm?.dispose();
      term.current = null; fit.current = null;
    };
  }, []);

  async function connect() {
    const endpoint = aquaWsEndpoint();
    if (!endpoint) {setStatus("WSS URL未設定");return;}
    if (!initialized) return;
    socket.current?.close(); socket.current = null; ready.current = false;
    setStatus("AUTH CHECK");
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) { setStatus("SUPABASE未設定"); return; }
    try {
      const auth = createClient(url,key);
      const {data,error} = await auth.auth.getSession();
      if (error || !data.session) {setStatus("ログインしてください");return;}
      if (!mounted.current) return;
      const accessToken = data.session.access_token;
      const ws = new WebSocket(endpoint);
      socket.current = ws;
      setStatus("CONNECTING");
      ws.onmessage = event => {
        if (socket.current !== ws) return;
        let msg: {type?:string;data?:string};
        try {msg=JSON.parse(event.data);} catch {return;}
        if (msg.type === "status") {
          if (msg.data === "auth_required") {
            ws.send(JSON.stringify({type:"auth",access_token:accessToken}));
            setStatus("AUTHENTICATING");
          } else if (msg.data === "starting") setStatus("DOCKER STARTING");
          else if (msg.data === "connected") {
            ready.current = true; setStatus("CONNECTED");
            if (term.current) {
              ws.send(JSON.stringify({type:"resize",cols:term.current.cols,rows:term.current.rows}));
              term.current.focus();
            }
          }
        } else if (msg.type === "output" && typeof msg.data === "string") term.current?.write(msg.data);
        else if (msg.type === "error") {term.current?.writeln("\r\n[ERROR] " + (msg.data || "不明なエラー"));setStatus("ERROR");}
      };
      ws.onerror = () => {if (socket.current===ws) setStatus("CONNECTION ERROR");};
      ws.onclose = () => {
        if(socket.current!==ws)return;
        socket.current=null;ready.current=false;setStatus("DISCONNECTED");
        term.current?.writeln("\r\n[切断しました]");
      };
    } catch {setStatus("CONNECTION ERROR");}
  }
  function disconnect() {ready.current=false;socket.current?.close();socket.current=null;setStatus("OFFLINE");}
  return (
    <section className="panel aqua-docker-terminal" style={{marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap"}}>
        <h3>Raspberry Pi / 実Linuxターミナル（接続テスト）</h3><strong>{status}</strong>
      </div>
      <p style={{fontSize:13}}>Dockerで隔離された架空の浄水場環境です。現段階では下の模擬ターミナルのチェックポイント判定と連動しません。</p>
      <div ref={element} style={{height:300,width:"100%",minWidth:0,background:"#020b10",padding:8,overflow:"hidden"}}/>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>
        <button type="button" className="button primary" onClick={()=>void connect()} disabled={!initialized}>接続 / 再接続</button>
        <button type="button" className="button secondary" onClick={()=>term.current?.clear()}>画面クリア</button>
        <button type="button" className="button secondary" onClick={()=>{if(ready.current&&socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify({type:"input",data:"\x03"}));}}>Ctrl+C</button>
        <button type="button" className="button secondary" onClick={disconnect}>切断</button>
      </div>
    </section>
  );
}
