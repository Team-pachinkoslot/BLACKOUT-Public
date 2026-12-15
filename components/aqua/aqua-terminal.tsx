"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Lightbulb, CheckCircle2 } from "lucide-react";
import { AquaRealTerminal, loadAquaRealCheckpoints } from "./AquaRealTerminal";
import { initialTerminal, lessonProgress, terminalLessons, type CommandHint, type TerminalResult, type TerminalState } from "@/lib/aqua/scenarios/terminal-lessons";

interface Entry { command: string; output: string; error: boolean }
/** 画面の並べ方: 図解(全幅・折りたたみ) / 左カラム(aside: ミッション一覧・確認できたこと・ヒント) / 右カラム(header・ターミナル・below) */
export function AquaTerminal({ stageId, terminal = initialTerminal(), busy, execute, hint, aside, header, below, figureOpen = true, onFigureToggle }: { stageId: string; terminal?: TerminalState; busy: boolean; execute: (command: string) => Promise<TerminalResult>; hint: (index: number) => Promise<CommandHint>; aside?: ReactNode; header?: ReactNode; below?: ReactNode; figureOpen?: boolean; onFigureToggle?: (open: boolean) => void }) {
  const [command, setCommand] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [commands, setCommands] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<TerminalResult | null>(null);
  const [phase, setPhase] = useState<"sending" | "processing" | "complete" | "error">("complete");
  const [generated, setGenerated] = useState<CommandHint | null>(null);
  const [hintLevel, setHintLevel] = useState(0);
  const [hintLoading, setHintLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const lesson = terminalLessons[stageId];
  const [realCheckpoints, setRealCheckpoints] = useState<string[]>([]);
  useEffect(() => {
    if (!["S01", "S02", "S03", "S04", "S05"].includes(stageId)) return;
    let active = true;
    loadAquaRealCheckpoints().then(ids => { if (active) setRealCheckpoints(ids); })
      .catch(err => console.error("AQUA checkpoints:", err));
    return () => { active = false; };
  }, [stageId]);
  const progress = ["S01", "S02", "S03", "S04", "S05"].includes(stageId)
    ? { done: lesson.steps.filter(s => realCheckpoints.includes(s.observation)).length, total: lesson.steps.length }
    : lessonProgress(stageId, terminal);
  const disabled = busy || pending || hintLoading;
  async function submit() {
    const value = command.trim(); if (!value || disabled) return;
    setPending(true); setCommand(""); setHistoryIndex(-1); setPhase("sending");
    setCommands(previous => [...previous, value].slice(-50));
    const began = Date.now();
    const processing = setTimeout(() => setPhase("processing"), 240);
    try {
      const response = await execute(value);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 750 - (Date.now() - began))));
      setResult(response); setPhase(response.exitCode === 0 ? "complete" : "error");
      if (value === "clear" && response.exitCode === 0) setEntries([]);
      else setEntries(previous => [...previous, { command: value, output: response.output, error: response.exitCode !== 0 }].slice(-30));
      if (response.observation) { setGenerated(null); setHintLevel(0); }
    } catch (error) {
      setPhase("error");
      setEntries(previous => [...previous, { command: value, output: error instanceof Error ? error.message : "実行結果を取得できませんでした。", error: true }].slice(-30));
    } finally {
      clearTimeout(processing); setPending(false);
      requestAnimationFrame(() => { input.current?.focus(); log.current?.scrollTo({ top: log.current.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); });
    }
  }
  async function generate(level: number) {
    if (disabled) return;
    setHintLoading(true);
    try { setGenerated(await hint(level)); setHintLevel(level); }
    catch (error) { setEntries(previous => [...previous, { command: "[ヒント]", output: error instanceof Error ? error.message : "ヒントを取得できませんでした。", error: true }]); }
    finally { setHintLoading(false); }
  }
  return <div className="terminal-workspace">
    <div className="lab-columns is-red">
      <aside className="lab-aside" aria-label="調査の進み具合とヒント">
        <div className="lab-aside-missions">{aside}</div>
        <div className="lab-aside-status"><section className="panel terminal-observations"><div className="eyebrow">INVESTIGATION CHECKPOINTS</div><h3>確認できたこと <span>{progress.done} / {progress.total}</span></h3><ul>{lesson.steps.map(step => <li key={step.observation} className={(["S01", "S02", "S03", "S04", "S05"].includes(stageId) ? realCheckpoints : terminal.observations).includes(step.observation) ? "is-observed" : ""}><CheckCircle2 size={16}/><span>{step.concept}</span></li>)}</ul><p>コマンドの結果はターミナルに表示されます。FLAGと根拠を読み取り、下のフォームへ提出してください。</p></section></div>
        <div className="lab-aside-hints"><section className="command-hint-panel panel" id="red-hints" aria-label="進捗に応じたコマンドヒント">
        <div className="command-hint-heading"><div><Lightbulb size={18}/><h3>何を入力すればいい？</h3></div><span>次の一手を案内</span></div>
        <p>いまの調査状況と入力エラーに合わせて、段階的にヒントを作ります。</p>
        <div className="hint-levels">{["考え方", "書き方", "実行例"].map((label,index) => <button key={label} disabled={disabled} aria-pressed={generated?.level === index} onClick={() => void generate(index)}><span>0{index+1}</span>{label}</button>)}</div>
        {!generated ? <button className="button secondary" disabled={disabled} onClick={() => void generate(0)}>{hintLoading ? "ヒントを生成中…" : "ヒントを生成"}</button> : <div className="generated-hint"><small>{generated.step}</small><p>{generated.hint}</p>{generated.command && <div className="command-example"><code>{generated.command}</code><button disabled={disabled} onClick={() => { setCommand(generated.command!); input.current?.focus(); }}>入力欄に入れる</button></div>}<p className="hint-explanation">{generated.explanation}</p>{hintLevel < 2 && <button className="text-link" disabled={disabled} onClick={() => void generate(hintLevel + 1)}>もう少し具体的なヒント →</button>}<button className="text-link hint-refresh" disabled={disabled} onClick={() => void generate(hintLevel)}>現在の進捗で作り直す</button></div>}
      </section></div>
      </aside>
      <div className="lab-work">
        <section className="panel terminal-panel" aria-label="作業パネル">
          {header}
          <AquaRealTerminal stageId={stageId} onCheckpoint={observation => setRealCheckpoints(previous => previous.includes(observation) ? previous : [...previous, observation])} />
        </section>
        {below}
      </div>
    </div>
  </div>;
}
