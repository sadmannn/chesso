import type {
  CandidateMove,
  EngineCapabilities,
  EngineLoadProgress,
  EngineSettings,
  SearchInfo,
  SearchResult,
} from "../types";
import {
  type EngineAdapter,
  buildOptionCommands,
  extractCandidatesFromDepths,
  parseUciInfoLine,
  parseUciOptionRange,
} from "./adapter";

interface WebViewHostMessage {
  type: "uci" | "meta" | "error";
  line?: string;
  cores?: number;
  message?: string;
}

interface ChromeWebView {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: { data: WebViewHostMessage }) => void): void;
  removeEventListener(type: "message", listener: (ev: { data: WebViewHostMessage }) => void): void;
}

declare global {
  interface Window {
    chrome?: {
      webview?: ChromeWebView;
    };
  }
}

export function isNativeWebViewHost(): boolean {
  return Boolean(typeof window !== "undefined" && window.chrome?.webview);
}

export class NativeWebViewEngine implements EngineAdapter {
  private webview: ChromeWebView;
  private listeners: Array<(line: string) => void> = [];
  private hostCores = navigator.hardwareConcurrency || 4;
  private caps: EngineCapabilities | null = null;
  private activeSearchCancel: (() => void) | null = null;
  private searchToken = 0;

  private messageHandler = (ev: { data: WebViewHostMessage }) => {
    const msg = ev.data;
    if (!msg) return;
    if (msg.type === "meta" && typeof msg.cores === "number" && msg.cores > 0) {
      this.hostCores = msg.cores;
    } else if (msg.type === "uci" && typeof msg.line === "string") {
      const snapshot = [...this.listeners];
      for (const fn of snapshot) fn(msg.line);
    }
  };

  constructor() {
    const wv = window.chrome?.webview;
    if (!wv) throw new Error("Native WebView2 bridge is not available.");
    this.webview = wv;
    this.webview.addEventListener("message", this.messageHandler);
  }

  private send(cmd: string): void {
    this.webview.postMessage({ type: "uci", cmd });
  }

  private waitFor(predicate: (line: string) => boolean, onLine?: (line: string) => void): Promise<string> {
    return new Promise((resolve) => {
      const handler = (line: string) => {
        onLine?.(line);
        if (predicate(line)) {
          this.removeLineListener(handler);
          resolve(line);
        }
      };
      this.listeners.push(handler);
    });
  }

  private removeLineListener(fn: (line: string) => void): void {
    const idx = this.listeners.indexOf(fn);
    if (idx !== -1) this.listeners.splice(idx, 1);
  }

  public async init(onProgress?: (progress: EngineLoadProgress) => void): Promise<EngineCapabilities> {
    let name = "Stockfish 19 Native";
    let eloMin = 1320;
    let eloMax = 3190;
    let maxThreads = this.hostCores;

    onProgress?.({
      phase: "initializing",
      percent: 30,
      label: "Starting Stockfish 19 Native…",
    });

    this.webview.postMessage({ type: "init" });

    const uciOkPromise = this.waitFor(
      (line) => line === "uciok",
      (line) => {
        if (line.startsWith("id name ")) {
          name = line.slice("id name ".length).trim();
        }
        const eloRange = parseUciOptionRange(line, "UCI_Elo");
        if (eloRange) {
          eloMin = eloRange.min;
          eloMax = eloRange.max;
        }
        const threadRange = parseUciOptionRange(line, "Threads");
        if (threadRange) {
          maxThreads = Math.min(this.hostCores, threadRange.max);
        }
      }
    );

    this.send("uci");
    await uciOkPromise;

    onProgress?.({
      phase: "initializing",
      percent: 75,
      label: "Configuring Stockfish 19 Native…",
    });

    const readyPromise = this.waitFor((line) => line === "readyok");
    this.send("isready");
    await readyPromise;

    onProgress?.({
      phase: "ready",
      percent: 100,
      label: "Stockfish 19 Native Ready",
    });

    const defaultThreads = Math.max(1, Math.min(maxThreads, this.hostCores > 2 ? this.hostCores - 1 : 1));
    this.caps = {
      mode: "native",
      name,
      eloMin,
      eloMax,
      maxThreads: Math.max(1, maxThreads),
      defaultThreads,
    };
    return this.caps;
  }

  public async applySettings(settings: EngineSettings): Promise<void> {
    if (!this.caps) return;
    const cmds = buildOptionCommands(settings, this.caps);
    for (const cmd of cmds) this.send(cmd);
    const ready = this.waitFor((l) => l === "readyok");
    this.send("isready");
    await ready;
  }

  public async newGame(): Promise<void> {
    this.stop();
    this.send("ucinewgame");
    const ready = this.waitFor((l) => l === "readyok");
    this.send("isready");
    await ready;
  }

  public search(
    positionCmd: string,
    movetimeMs: number,
    onInfo?: (info: SearchInfo) => void
  ): Promise<SearchResult> {
    this.stop();
    const myToken = ++this.searchToken;

    return new Promise((resolve) => {
      let settled = false;
      let waitingForSync = true;
      const byDepth = new Map<number, Map<number, CandidateMove>>();

      const cleanup = () => {
        this.removeLineListener(onLine);
        if (this.activeSearchCancel === cancel) {
          this.activeSearchCancel = null;
        }
      };

      const cancel = () => {
        if (settled) return;
        settled = true;
        this.send("stop");
        cleanup();
        resolve({ bestMove: null, candidates: [], depth: 0 });
      };

      const onLine = (line: string) => {
        if (settled || myToken !== this.searchToken) return;
        if (waitingForSync) {
          if (line === "readyok") {
            waitingForSync = false;
            this.send(positionCmd);
            this.send(`go movetime ${Math.max(100, Math.round(movetimeMs))}`);
          }
          return;
        }
        if (line.startsWith("info ")) {
          const parsed = parseUciInfoLine(line);
          if (!parsed) return;
          if (!parsed.multipv || parsed.multipv === 1) {
            onInfo?.(parsed);
          }
          if (!parsed.isBound && parsed.pv) {
            const firstMove = parsed.pv.split(/\s+/)[0];
            if (firstMove) {
              const mpv = parsed.multipv ?? 1;
              let depthMap = byDepth.get(parsed.depth);
              if (!depthMap) {
                depthMap = new Map();
                byDepth.set(parsed.depth, depthMap);
              }
              depthMap.set(mpv, {
                multipv: mpv,
                move: firstMove,
                scoreCp: parsed.scoreCp,
                scoreMate: parsed.scoreMate,
                depth: parsed.depth,
                pv: parsed.pv,
              });
            }
          }
          return;
        }
        if (line.startsWith("bestmove ")) {
          settled = true;
          cleanup();
          const rawBest = line.split(/\s+/)[1];
          const bestMove = rawBest && rawBest !== "(none)" ? rawBest : null;
          const { candidates, depth } = extractCandidatesFromDepths(byDepth, bestMove);
          resolve({ bestMove, candidates, depth });
        }
      };

      this.activeSearchCancel = cancel;
      this.listeners.push(onLine);
      this.send("isready");
    });
  }

  public stop(): void {
    if (this.activeSearchCancel) {
      this.activeSearchCancel();
    }
  }

  public dispose(): void {
    this.stop();
    this.webview.removeEventListener("message", this.messageHandler);
    this.listeners = [];
  }
}
