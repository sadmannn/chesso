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

export class WasmWorkerEngine implements EngineAdapter {
  private worker: Worker | null = null;
  private listeners: Array<(line: string) => void> = [];
  private caps: EngineCapabilities | null = null;
  private activeSearchCancel: (() => void) | null = null;
  private searchToken = 0;
  private workerUrl: string;

  constructor(workerUrl = "./engine/stockfish-19-lite-single.js") {
    this.workerUrl = workerUrl;
  }

  private send(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  private removeLineListener(fn: (line: string) => void): void {
    const idx = this.listeners.indexOf(fn);
    if (idx !== -1) this.listeners.splice(idx, 1);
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

  public async init(onProgress?: (progress: EngineLoadProgress) => void): Promise<EngineCapabilities> {
    if (typeof window !== "undefined" && window.location.protocol === "file:") {
      const msg =
        "Open over HTTP/HTTPS (GitHub Pages or bun run dev) — browsers block WASM Workers on file://.";
      onProgress?.({ phase: "error", percent: 100, label: msg });
      throw new Error(msg);
    }

    onProgress?.({
      phase: "downloading",
      percent: 5,
      label: "Downloading Stockfish 19 Lite…",
    });

    let progressChannel: MessageChannel | null = null;
    let rejectInit: ((err: Error) => void) | null = null;
    const workerErrorPromise = new Promise<never>((_, reject) => {
      rejectInit = reject;
    });

    this.worker = new Worker(this.workerUrl);

    if (typeof MessageChannel !== "undefined") {
      progressChannel = new MessageChannel();
      progressChannel.port1.onmessage = (ev: MessageEvent) => {
        const d = ev.data as {
          percent?: number;
          loaded?: number;
          total?: number;
          speedText?: string;
        } | null;
        if (!d || typeof d.percent !== "number") return;
        const dlPct = Math.max(0, Math.min(1, d.percent));
        const uiPct = dlPct >= 1 ? 90 : Math.round(5 + dlPct * 83);
        const mbLoaded = ((d.loaded ?? 0) / (1024 * 1024)).toFixed(2);
        const mbTotal = ((d.total ?? 1845971) / (1024 * 1024)).toFixed(2);
        const speed = d.speedText ? ` · ${d.speedText}` : "";
        onProgress?.({
          phase: dlPct >= 1 ? "initializing" : "downloading",
          percent: uiPct,
          loadedBytes: d.loaded,
          totalBytes: d.total,
          speedText: d.speedText,
          label:
            dlPct >= 1
              ? "Compiling Stockfish 19 Lite WASM…"
              : `Downloading Stockfish 19 Lite (${mbLoaded}/${mbTotal} MB${speed})`,
        });
      };
      this.worker.postMessage({ progressPort: progressChannel.port2 }, [progressChannel.port2]);
    }

    this.worker.onerror = (ev: ErrorEvent) => {
      const msg = ev.message || "Failed to load Stockfish 19 Lite WASM worker.";
      progressChannel?.port1.close();
      onProgress?.({ phase: "error", percent: 100, label: msg });
      if (rejectInit) {
        rejectInit(new Error(msg));
        rejectInit = null;
      }
    };
    this.worker.onmessage = (ev: MessageEvent) => {
      const raw = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
      for (const line of raw.split(/\r?\n/)) {
        if (!line) continue;
        const snapshot = [...this.listeners];
        for (const fn of snapshot) fn(line);
      }
    };

    let name = "Stockfish 19 Lite WASM";
    let eloMin = 1320;
    let eloMax = 3190;

    const uciOkPromise = this.waitFor(
      (line) => line === "uciok",
      (line) => {
        if (line.startsWith("id name ")) {
          const rawName = line.slice("id name ".length).trim();
          name = rawName.toLowerCase().includes("wasm") ? rawName : `${rawName} (WASM)`;
        }
        const eloRange = parseUciOptionRange(line, "UCI_Elo");
        if (eloRange) {
          eloMin = eloRange.min;
          eloMax = eloRange.max;
        }
      }
    );

    this.send("uci");
    await Promise.race([uciOkPromise, workerErrorPromise]);

    onProgress?.({
      phase: "initializing",
      percent: 95,
      label: "Initializing Stockfish 19 Lite…",
    });

    const readyPromise = this.waitFor((line) => line === "readyok");
    this.send("isready");
    await Promise.race([readyPromise, workerErrorPromise]);
    rejectInit = null;
    progressChannel?.port1.close();

    onProgress?.({
      phase: "ready",
      percent: 100,
      label: "Stockfish 19 Lite Ready",
    });

    this.caps = {
      mode: "wasm",
      name,
      eloMin,
      eloMax,
      maxThreads: 1,
      defaultThreads: 1,
    };
    return this.caps;
  }

  public async applySettings(settings: EngineSettings): Promise<void> {
    if (!this.caps) return;
    for (const cmd of buildOptionCommands(settings, this.caps)) {
      this.send(cmd);
    }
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
    this.worker?.terminate();
    this.worker = null;
    this.listeners = [];
  }
}
