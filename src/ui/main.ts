import { Chessground } from "chessground";
import type { Api as CgApi } from "chessground/api";
import type * as cg from "chessground/types";
import { type EngineAdapter } from "../engine/adapter";
import { NativeWebViewEngine, isNativeWebViewHost } from "../engine/native-bridge";
import { selectNaturalMove } from "../engine/natural";
import { WasmWorkerEngine } from "../engine/wasm-bridge";
import { GameManager } from "../game";
import {
  type AppMode,
  type BoardTheme,
  type CastlingRights,
  type CgColor,
  type CgRole,
  type EngineCapabilities,
  type EngineLoadProgress,
  type EngineSettings,
  type MoveTone,
  type SearchInfo,
  type SideChoice,
  STANDARD_START_FEN,
  oppositeCgColor,
} from "../types";
import { parseFenToBoardState, validatePosition } from "../validator";
import { BoardEditorController, type EditorStateSnapshot } from "./board-editor";
import { PromotionPicker } from "./promotion";
import { sounds } from "./sounds";

const STORAGE_KEY = "chesso_prefs_v1";
const THEMES: BoardTheme[] = ["slate", "walnut", "emerald"];
const THEME_LABELS: Record<BoardTheme, string> = {
  slate: "Slate",
  walnut: "Walnut",
  emerald: "Emerald",
};
const PALETTE_ROLES: CgRole[] = ["king", "queen", "rook", "bishop", "knight", "pawn"];

interface SavedPrefs {
  theme: BoardTheme;
  sound: boolean;
  elo: number | "max";
  movetimeMs: number;
  threads?: number;
  naturalMode: boolean;
}

function loadPrefs(): SavedPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error("empty");
    const parsed = JSON.parse(raw) as Partial<SavedPrefs>;
    return {
      theme: THEMES.includes(parsed.theme as BoardTheme) ? (parsed.theme as BoardTheme) : "slate",
      sound: typeof parsed.sound === "boolean" ? parsed.sound : true,
      elo: parsed.elo === "max" || typeof parsed.elo === "number" ? parsed.elo : "max",
      movetimeMs: typeof parsed.movetimeMs === "number" ? parsed.movetimeMs : 800,
      threads: typeof parsed.threads === "number" ? parsed.threads : undefined,
      naturalMode: typeof parsed.naturalMode === "boolean" ? parsed.naturalMode : false,
    };
  } catch {
    return { theme: "slate", sound: true, elo: "max", movetimeMs: 800, naturalMode: false };
  }
}

function savePrefs(prefs: SavedPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

class ChessoApp {
  private game = new GameManager(STANDARD_START_FEN);
  private cgApi: CgApi;
  private promoPicker: PromotionPicker;
  private editor: BoardEditorController;
  private engine: EngineAdapter;
  private engineCaps: EngineCapabilities | null = null;

  private mode: AppMode = "play";
  private sideChoice: SideChoice = "white";
  private playerColor: CgColor = "white";
  private orientation: CgColor = "white";
  private theme: BoardTheme = "slate";
  private engineThinking = false;
  private lastSearchInfo: SearchInfo | null = null;
  private searchEpoch = 0;
  private consecutiveCasualMoves = 0;
  private lastAiDecision: { tone: MoveTone; tag: string } | null = null;

  private settings: EngineSettings = {
    elo: "max",
    movetimeMs: 800,
    threads: 2,
    hashMb: 128,
    naturalMode: false,
  };

  private editorSnapshot: EditorStateSnapshot | null = null;
  private toastTimer: number | null = null;

  // DOM references
  private boardShell = byId<HTMLElement>("board-shell");
  private boardMount = byId<HTMLElement>("board-mount");
  private playPanel = byId<HTMLElement>("play-panel");
  private editorPanel = byId<HTMLElement>("editor-panel");
  private modePlayBtn = byId<HTMLButtonElement>("mode-play-btn");
  private modeEditorBtn = byId<HTMLButtonElement>("mode-editor-btn");
  private engineBadge = byId<HTMLElement>("engine-badge");
  private engineBadgeText = byId<HTMLElement>("engine-badge-text");
  private engineLoader = byId<HTMLElement>("engine-loader");
  private engineLoaderLabel = byId<HTMLElement>("engine-loader-label");
  private engineLoaderPct = byId<HTMLElement>("engine-loader-pct");
  private engineLoaderFill = byId<HTMLElement>("engine-loader-fill");
  private themeBtn = byId<HTMLButtonElement>("btn-theme");
  private themeLabel = byId<HTMLElement>("theme-label");
  private soundBtn = byId<HTMLButtonElement>("btn-sound");
  private topFlipBtn = byId<HTMLButtonElement>("btn-top-flip");
  private mobileMenuBtn = byId<HTMLButtonElement>("btn-mobile-menu");
  private sheetBackdrop = byId<HTMLElement>("sheet-backdrop");

  // Mobile docks & top strips DOM
  private mobilePlayTop = byId<HTMLElement>("mobile-play-top");
  private mobileEditorTop = byId<HTMLElement>("mobile-editor-top");
  private mobilePlayDock = byId<HTMLElement>("mobile-play-dock");
  private mobileEditorDock = byId<HTMLElement>("mobile-editor-dock");
  private mNewGameBtn = byId<HTMLButtonElement>("m-btn-new-game");
  private mRematchBtn = byId<HTMLButtonElement>("m-btn-rematch");
  private mUndoBtn = byId<HTMLButtonElement>("m-btn-undo");
  private mRedoBtn = byId<HTMLButtonElement>("m-btn-redo");
  private mFlipBtn = byId<HTMLButtonElement>("m-btn-flip");
  private mResetBtn = byId<HTMLButtonElement>("m-btn-reset");
  private mMenuBtn = byId<HTMLButtonElement>("m-btn-menu");
  private mNaturalBtn = byId<HTMLButtonElement>("m-btn-natural");
  private mEloPill = byId<HTMLElement>("m-elo-pill");
  private mEloSlider = byId<HTMLInputElement>("m-elo-slider");
  private mMovetimeSelect = byId<HTMLSelectElement>("m-movetime-select");
  private mCopyFenBtn = byId<HTMLButtonElement>("m-copy-fen");
  private mPasteFenBtn = byId<HTMLButtonElement>("m-paste-fen");
  private mCopyPgnBtn = byId<HTMLButtonElement>("m-copy-pgn");
  private mDockThemeBtn = byId<HTMLButtonElement>("m-dock-theme");
  private mDockSoundBtn = byId<HTMLButtonElement>("m-dock-sound");
  private mThemeBtn = byId<HTMLButtonElement>("m-btn-theme");
  private mSoundBtn = byId<HTMLButtonElement>("m-btn-sound");

  private mToolMoveBtn = byId<HTMLButtonElement>("m-tool-move");
  private mToolEraseBtn = byId<HTMLButtonElement>("m-tool-erase");
  private mPaletteWhite = byId<HTMLElement>("m-palette-white");
  private mPaletteBlack = byId<HTMLElement>("m-palette-black");
  private mEdTurnBtn = byId<HTMLButtonElement>("m-ed-turn");
  private mEdSideBtn = byId<HTMLButtonElement>("m-ed-side");
  private mEdPlayBtn = byId<HTMLButtonElement>("m-ed-play");

  private topColorChip = byId<HTMLElement>("top-color-chip");
  private topPlayerName = byId<HTMLElement>("top-player-name");
  private topPlayerMeta = byId<HTMLElement>("top-player-meta");
  private bottomColorChip = byId<HTMLElement>("bottom-color-chip");
  private bottomPlayerName = byId<HTMLElement>("bottom-player-name");
  private bottomPlayerMeta = byId<HTMLElement>("bottom-player-meta");

  private statusBanner = byId<HTMLElement>("status-banner");
  private statusText = byId<HTMLElement>("status-text");
  private statusSub = byId<HTMLElement>("status-sub");
  private rematchBtn = byId<HTMLButtonElement>("btn-rematch");
  private newGameBtn = byId<HTMLButtonElement>("btn-new-game");
  private naturalBtn = byId<HTMLButtonElement>("btn-natural");
  private naturalBtnLabel = byId<HTMLElement>("btn-natural-label");
  private naturalLegend = byId<HTMLElement>("natural-legend");
  private eloPill = byId<HTMLElement>("elo-pill");
  private eloSlider = byId<HTMLInputElement>("elo-slider");
  private movetimeSelect = byId<HTMLSelectElement>("movetime-select");
  private threadsField = byId<HTMLElement>("threads-field");
  private threadsSelect = byId<HTMLSelectElement>("threads-select");

  private undoBtn = byId<HTMLButtonElement>("btn-undo");
  private redoBtn = byId<HTMLButtonElement>("btn-redo");
  private playFlipBtn = byId<HTMLButtonElement>("btn-flip-view");
  private resetPosBtn = byId<HTMLButtonElement>("btn-reset-pos");
  private copyFenBtn = byId<HTMLButtonElement>("btn-copy-fen");
  private pasteFenBtn = byId<HTMLButtonElement>("btn-paste-fen");
  private copyPgnBtn = byId<HTMLButtonElement>("btn-copy-pgn");
  private movesBox = byId<HTMLElement>("moves-box");
  private moveCountEl = byId<HTMLElement>("move-count");

  // Editor DOM
  private toolMoveBtn = byId<HTMLButtonElement>("tool-move");
  private toolEraseBtn = byId<HTMLButtonElement>("tool-erase");
  private paletteWhite = byId<HTMLElement>("palette-white");
  private paletteBlack = byId<HTMLElement>("palette-black");
  private edMatchSummary = byId<HTMLElement>("ed-match-summary");
  private edFenInput = byId<HTMLInputElement>("ed-fen-input");
  private edEpSelect = byId<HTMLSelectElement>("ed-ep-select");
  private edValidation = byId<HTMLElement>("ed-validation");
  private edCancelBtn = byId<HTMLButtonElement>("ed-cancel-btn");
  private edPlayBtn = byId<HTMLButtonElement>("ed-play-btn");
  private toastEl = byId<HTMLElement>("toast");

  constructor() {
    const prefs = loadPrefs();
    this.theme = prefs.theme;
    sounds.setEnabled(prefs.sound);
    this.settings.elo = prefs.elo;
    this.settings.movetimeMs = prefs.movetimeMs;
    this.settings.naturalMode = prefs.naturalMode;
    if (prefs.threads) this.settings.threads = prefs.threads;

    this.boardShell.dataset.theme = this.theme;
    this.themeLabel.textContent = THEME_LABELS[this.theme];
    this.mThemeBtn.textContent = `Theme: ${THEME_LABELS[this.theme]}`;
    this.mDockThemeBtn.textContent = THEME_LABELS[this.theme];
    this.soundBtn.classList.toggle("active", sounds.isEnabled());
    this.mSoundBtn.classList.toggle("active", sounds.isEnabled());
    this.mDockSoundBtn.classList.toggle("active", sounds.isEnabled());
    this.mSoundBtn.textContent = sounds.isEnabled() ? "Sound: On" : "Sound: Off";
    this.movetimeSelect.value = String(this.settings.movetimeMs);
    this.mMovetimeSelect.value = String(this.settings.movetimeMs);

    this.cgApi = Chessground(this.boardMount, {
      fen: this.game.getFen(),
      orientation: this.orientation,
      coordinates: true,
      blockTouchScroll: true,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      drawable: { enabled: true, visible: true },
      premovable: { enabled: false },
    });

    this.promoPicker = new PromotionPicker(this.boardShell);
    this.editor = new BoardEditorController(this.cgApi, this.boardMount, (snap) => {
      this.onEditorStateChange(snap);
    });

    const scheduleRedraw = () => requestAnimationFrame(() => this.cgApi.redrawAll());
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(scheduleRedraw).observe(this.boardShell);
    }
    window.addEventListener("resize", scheduleRedraw);

    this.engine = isNativeWebViewHost() ? new NativeWebViewEngine() : new WasmWorkerEngine();

    this.buildEditorPalette();
    this.bindEvents();
    this.syncStrengthUI();
    this.syncPlayBoard();
    this.initEngine();
    this.registerPwaServiceWorker();
  }

  private updateEngineLoader(p: EngineLoadProgress): void {
    const pct = Math.max(3, Math.min(100, Math.round(p.percent)));
    this.engineLoader.classList.remove("hidden");
    this.engineLoader.classList.toggle("error", p.phase === "error");
    this.engineLoader.setAttribute("aria-valuenow", String(pct));
    this.engineLoaderLabel.textContent = p.label;
    this.engineLoaderPct.textContent = p.phase === "error" ? "!" : `${pct}%`;
    this.engineLoaderFill.style.width = `${pct}%`;

    if (p.phase === "ready") {
      this.engineLoader.classList.add("done");
      window.setTimeout(() => {
        this.engineLoader.classList.add("hidden");
      }, 380);
    }
  }

  private async initEngine(): Promise<void> {
    try {
      const caps = await this.engine.init((progress) => {
        // Defer final "ready" fade-out until applySettings finishes
        if (progress.phase === "ready") {
          this.updateEngineLoader({
            phase: "initializing",
            percent: 97,
            label: "Applying engine settings…",
          });
        } else {
          this.updateEngineLoader(progress);
        }
      });
      this.engineCaps = caps;

      this.eloSlider.min = String(caps.eloMin);
      this.eloSlider.max = String(caps.eloMax + 60);
      this.mEloSlider.min = String(caps.eloMin);
      this.mEloSlider.max = String(caps.eloMax + 60);

      if (caps.maxThreads <= 1) {
        this.threadsField.classList.add("hidden");
        this.settings.threads = 1;
      } else {
        this.threadsField.classList.remove("hidden");
        const prefs = loadPrefs();
        this.settings.threads = prefs.threads
          ? Math.max(1, Math.min(caps.maxThreads, prefs.threads))
          : caps.defaultThreads;
        this.threadsSelect.innerHTML = "";
        for (let t = 1; t <= caps.maxThreads; t++) {
          const opt = document.createElement("option");
          opt.value = String(t);
          opt.textContent = t === 1 ? "1 thread" : `${t} threads`;
          if (t === this.settings.threads) opt.selected = true;
          this.threadsSelect.appendChild(opt);
        }
      }

      await this.engine.applySettings(this.settings);
      this.syncStrengthUI();

      this.engineBadge.classList.remove("error");
      this.engineBadge.classList.add("ready");
      this.engineBadgeText.textContent =
        caps.mode === "native" ? "SF 19 Native" : "SF 19 WASM";

      this.updateEngineLoader({
        phase: "ready",
        percent: 100,
        label: caps.mode === "native" ? "Stockfish 19 Native Ready" : "Stockfish 19 Lite Ready",
      });

      this.updatePlayerBars();

      // If it's already the engine's turn (e.g., user switched side while loading), start thinking
      if (this.mode === "play") {
        this.maybeTriggerEngineMove();
      }
    } catch (err) {
      const msg = (err as Error).message || "Engine failed to start";
      this.engineBadge.classList.add("error");
      this.engineBadgeText.textContent = "Engine Error";
      this.updateEngineLoader({ phase: "error", percent: 100, label: msg });
      this.showToast(`Engine failed to start: ${msg}`);
    }
  }

  private registerPwaServiceWorker(): void {
    if (isNativeWebViewHost()) return;
    if ("serviceWorker" in navigator && window.location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  private saveCurrentPrefs(): void {
    savePrefs({
      theme: this.theme,
      sound: sounds.isEnabled(),
      elo: this.settings.elo,
      movetimeMs: this.settings.movetimeMs,
      threads: this.settings.threads,
      naturalMode: this.settings.naturalMode,
    });
  }

  private showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add("show");
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove("show");
    }, 2200);
  }

  private resolveSide(choice: SideChoice): CgColor {
    if (choice === "random") return Math.random() < 0.5 ? "white" : "black";
    return choice;
  }

  private getEngineLabel(): string {
    const base = this.engineCaps?.name ?? "Stockfish 19";
    if (this.settings.naturalMode) return `${base} (Natural)`;
    if (this.settings.elo === "max") return `${base} (Max)`;
    return `${base} (${this.settings.elo} Elo)`;
  }

  private cancelPendingEngine(): void {
    this.searchEpoch++;
    if (this.engineThinking) {
      this.engine.stop();
      this.engineThinking = false;
      this.lastSearchInfo = null;
    }
  }

  private openSheet(): void {
    const activePanel = this.mode === "editor" ? this.editorPanel : this.playPanel;
    const otherPanel = this.mode === "editor" ? this.playPanel : this.editorPanel;
    otherPanel.classList.remove("sheet-open");
    activePanel.classList.add("sheet-open");
    this.sheetBackdrop.classList.remove("hidden");
  }

  private closeSheet(): void {
    this.playPanel.classList.remove("sheet-open");
    this.editorPanel.classList.remove("sheet-open");
    this.sheetBackdrop.classList.add("hidden");
  }

  private syncModeLayout(): void {
    const isEditor = this.mode === "editor";
    document.body.classList.toggle("mode-editor", isEditor);
    this.modePlayBtn.classList.toggle("active", !isEditor);
    this.modeEditorBtn.classList.toggle("active", isEditor);
    this.playPanel.classList.toggle("hidden", isEditor);
    this.editorPanel.classList.toggle("hidden", !isEditor);
    this.mobilePlayTop.classList.toggle("hidden", isEditor);
    this.mobilePlayDock.classList.toggle("hidden", isEditor);
    this.mobileEditorTop.classList.toggle("hidden", !isEditor);
    this.mobileEditorDock.classList.toggle("hidden", !isEditor);
    this.closeSheet();
    requestAnimationFrame(() => this.cgApi.redrawAll());
  }

  private cancelEditorAndReturn(): void {
    if (this.mode !== "editor") return;
    this.editor.exit();
    this.mode = "play";
    this.syncModeLayout();
    this.boardMount.removeAttribute("data-editor-tool");
    this.syncPlayBoard();
    this.maybeTriggerEngineMove();
  }

  private switchMode(next: AppMode): void {
    if (this.mode === next) return;
    this.promoPicker.cancel();
    this.cancelPendingEngine();

    if (next === "editor") {
      this.mode = "editor";
      this.syncModeLayout();
      this.editor.setTool({ kind: "move" });
      this.syncEditorToolButtons();
      this.syncSideButtons("ed-side-group", this.sideChoice);
      this.editor.enter(this.game.getFen());
      this.updatePlayerBars();
    } else {
      const snap = this.editor.getSnapshot();
      if (!snap.validation.valid || snap.alreadyEndedNote) {
        this.showToast(snap.alreadyEndedNote ?? snap.validation.errors[0] ?? "Fix position errors before playing");
        return;
      }
      void this.startMatchFromFen(snap.fen, this.sideChoice, true);
    }
  }

  private async startMatchFromFen(fen: string, choice: SideChoice, resetEngineHash = true): Promise<void> {
    this.cancelPendingEngine();
    this.promoPicker.cancel();
    this.consecutiveCasualMoves = 0;
    this.lastAiDecision = null;
    delete this.boardShell.dataset.aiTone;

    this.sideChoice = choice;
    this.playerColor = this.resolveSide(choice);
    this.orientation = this.playerColor;
    this.syncSideButtons("play-side-group", choice);
    this.syncSideButtons("m-play-side-group", choice);
    this.syncSideButtons("ed-side-group", choice);

    this.game.loadFen(fen);

    if (this.mode === "editor") {
      this.editor.exit();
      this.mode = "play";
      this.boardMount.removeAttribute("data-editor-tool");
    }
    this.syncModeLayout();

    this.syncPlayBoard();

    if (resetEngineHash && this.engineCaps) {
      await this.engine.newGame();
      await this.engine.applySettings(this.settings);
    }

    this.maybeTriggerEngineMove();
  }

  private syncPlayBoard(): void {
    const status = this.game.getStatus();
    const isPlayersTurn =
      status.kind === "playing" &&
      status.turn === this.playerColor &&
      !this.engineThinking;

    const legalDests = isPlayersTurn
      ? (this.game.getLegalDests() as cg.Dests)
      : new Map<cg.Key, cg.Key[]>();

    this.cgApi.set({
      fen: this.game.getFen(),
      orientation: this.orientation,
      turnColor: status.turn,
      lastMove: this.game.getLastMove() as cg.Key[] | undefined,
      check: status.inCheck ? status.turn : false,
      autoCastle: true,
      animation: { enabled: true, duration: 180 },
      highlight: { lastMove: true, check: true },
      selectable: { enabled: true },
      drawable: { enabled: true, visible: true },
      draggable: { enabled: true, deleteOnDropOff: false, showGhost: true },
      movable: {
        free: false,
        color: isPlayersTurn ? this.playerColor : undefined,
        dests: legalDests,
        showDests: true,
        events: {
          after: (orig, dest) => {
            void this.handlePlayerMove(orig, dest);
          },
        },
      },
      events: {
        change: undefined,
      },
    });

    this.updatePlayUI();
  }

  private async handlePlayerMove(orig: string, dest: string): Promise<void> {
    if (this.mode !== "play") return;
    if (this.engineThinking || this.game.isGameOver()) {
      this.syncPlayBoard();
      return;
    }

    let promo: "q" | "r" | "b" | "n" | undefined;
    if (this.game.isPromotionMove(orig, dest)) {
      const picked = await this.promoPicker.pick(this.playerColor, dest, this.orientation);
      if (!picked) {
        this.syncPlayBoard();
        return;
      }
      promo = picked;
    }

    const rec = this.game.makeMove(orig, dest, promo);
    if (!rec) {
      this.syncPlayBoard();
      return;
    }

    this.lastAiDecision = null;
    delete this.boardShell.dataset.aiTone;
    this.playMoveSound(rec);
    this.syncPlayBoard();
    this.maybeTriggerEngineMove();
  }

  private async maybeTriggerEngineMove(): Promise<void> {
    if (this.mode !== "play" || !this.engineCaps) return;
    if (this.game.isGameOver()) return;
    if (this.game.getTurn() === this.playerColor) return;

    const myEpoch = ++this.searchEpoch;
    this.engineThinking = true;
    this.lastSearchInfo = null;
    this.syncPlayBoard();

    const posCmd = this.game.getUciPositionCommand();
    const searchTime = this.settings.naturalMode
      ? Math.max(450, Math.min(this.settings.movetimeMs, 1400))
      : this.settings.movetimeMs;
    const result = await this.engine.search(posCmd, searchTime, (info) => {
      if (myEpoch !== this.searchEpoch) return;
      this.lastSearchInfo = info;
      this.updatePlayerBars();
    });

    if (myEpoch !== this.searchEpoch || this.mode !== "play") return;

    this.engineThinking = false;

    if (this.settings.naturalMode) {
      const decision = selectNaturalMove(result, {
        plyCount: this.game.getHistory().length,
        consecutiveCasual: this.consecutiveCasualMoves,
      });
      if (decision) {
        this.consecutiveCasualMoves =
          decision.tone === "casual" ? this.consecutiveCasualMoves + 1 : 0;
        this.lastAiDecision = { tone: decision.tone, tag: decision.tag };
        const rec = this.game.makeUciMove(decision.move, {
          aiTone: decision.tone,
          aiTag: decision.tag,
        });
        if (rec) {
          this.boardShell.dataset.aiTone = decision.tone;
          this.playMoveSound(rec);
        }
      }
    } else if (result.bestMove) {
      this.lastAiDecision = null;
      delete this.boardShell.dataset.aiTone;
      const rec = this.game.makeUciMove(result.bestMove);
      if (rec) {
        this.playMoveSound(rec);
      }
    }

    this.syncPlayBoard();
  }

  private playMoveSound(rec: { isCheckmate: boolean; isCheck: boolean; captured?: string; isCastle: boolean }): void {
    if (this.game.isGameOver()) {
      sounds.gameEnd();
    } else if (rec.isCheck) {
      sounds.check();
    } else if (rec.captured) {
      sounds.capture();
    } else if (rec.isCastle) {
      sounds.castle();
    } else {
      sounds.move();
    }
  }

  private updatePlayUI(): void {
    const status = this.game.getStatus();
    const isOver = status.kind !== "playing";

    this.statusBanner.classList.toggle("check", !isOver && status.inCheck);
    this.statusBanner.classList.toggle("gameover", isOver);
    this.rematchBtn.classList.toggle("hidden", !isOver);

    this.statusText.textContent = status.label;
    if (isOver) {
      this.statusSub.textContent = "Game finished";
    } else if (this.engineThinking) {
      this.statusSub.textContent = "Stockfish 19 is thinking…";
    } else if (status.turn === this.playerColor) {
      this.statusSub.textContent = "Your turn";
    } else {
      this.statusSub.textContent = this.engineCaps ? "Engine turn" : "Waiting for Stockfish 19…";
    }

    const canUndo = this.canPlayerUndo();
    const canRedo = this.game.canRedo();
    this.undoBtn.disabled = !canUndo;
    this.redoBtn.disabled = !canRedo;
    this.mUndoBtn.disabled = !canUndo;
    this.mRedoBtn.disabled = !canRedo;
    this.mRematchBtn.classList.toggle("hidden", !isOver);

    this.updatePlayerBars();
    this.renderMoveHistory();
  }

  private updatePlayerBars(): void {
    const topColor: CgColor = oppositeCgColor(this.orientation);
    const bottomColor: CgColor = this.orientation;

    this.topColorChip.className = `color-chip ${topColor}`;
    this.bottomColorChip.className = `color-chip ${bottomColor}`;

    if (this.mode === "editor") {
      this.topPlayerName.textContent = topColor === "white" ? "White Side" : "Black Side";
      this.bottomPlayerName.textContent = bottomColor === "white" ? "White Side" : "Black Side";
      this.topPlayerMeta.textContent = "Custom Board Editor";
      this.bottomPlayerMeta.textContent = "";
      return;
    }

    const engineLabel = this.getEngineLabel();
    const topIsEngine = topColor !== this.playerColor;
    const colorTag = (c: CgColor) => (c === "white" ? "White" : "Black");

    this.topPlayerName.textContent = topIsEngine
      ? `${engineLabel} · ${colorTag(topColor)}`
      : `You · ${colorTag(topColor)}`;
    this.bottomPlayerName.textContent = topIsEngine
      ? `You · ${colorTag(bottomColor)}`
      : `${engineLabel} · ${colorTag(bottomColor)}`;

    const infoHtml = this.formatSearchMeta();
    const status = this.game.getStatus();
    const userStatusText =
      status.kind === "checkmate"
        ? "Checkmate"
        : status.kind !== "playing"
          ? "Draw"
          : status.inCheck && status.turn === this.playerColor
            ? "Check!"
            : status.turn === this.playerColor
              ? "Your turn"
              : "";
    this.topPlayerMeta.innerHTML = topIsEngine ? infoHtml : userStatusText;
    this.bottomPlayerMeta.innerHTML = topIsEngine ? userStatusText : infoHtml;
  }

  private formatSearchMeta(): string {
    const parts: string[] = [];
    if (this.engineThinking) {
      parts.push(`<span class="thinking-dot"></span>`);
    } else if (this.settings.naturalMode && this.lastAiDecision) {
      parts.push(
        `<span class="ai-tone-pill ${this.lastAiDecision.tone}"><i></i>${this.lastAiDecision.tag}</span>`
      );
    }
    if (this.lastSearchInfo) {
      parts.push(`d${this.lastSearchInfo.depth}`);
      if (this.lastSearchInfo.nps && this.lastSearchInfo.nps > 0) {
        const knps =
          this.lastSearchInfo.nps >= 1_000_000
            ? `${(this.lastSearchInfo.nps / 1_000_000).toFixed(1)}M/s`
            : `${Math.round(this.lastSearchInfo.nps / 1000)}k/s`;
        parts.push(knps);
      }
    }
    return parts.join(" ");
  }

  private renderMoveHistory(): void {
    const history = this.game.getHistory();
    const totalPlies = history.length;
    this.moveCountEl.textContent =
      totalPlies === 1 ? "1 ply" : `${totalPlies} plies`;

    if (totalPlies === 0) {
      this.movesBox.textContent = "Make a move or switch to Custom Setup.";
      return;
    }

    const fenParts = this.game.getInitialFen().split(/\s+/);
    let turn: "w" | "b" = fenParts[1] === "b" ? "b" : "w";
    let moveNum = Math.max(1, Number.parseInt(fenParts[5] ?? "1", 10) || 1);

    let html = "";
    for (let i = 0; i < totalPlies; i++) {
      const m = history[i];
      const latestCls = i === totalPlies - 1 ? " latest" : "";
      const toneCls = m.aiTone ? ` ai-${m.aiTone}` : "";
      const titleAttr = m.aiTag ? ` title="${m.aiTag}"` : "";
      if (turn === "w") {
        html += `<span class="move-num">${moveNum}.</span><span class="move-san${latestCls}${toneCls}"${titleAttr}>${m.san}</span>`;
        turn = "b";
      } else {
        if (i === 0) {
          html += `<span class="move-num">${moveNum}...</span>`;
        }
        html += `<span class="move-san${latestCls}${toneCls}"${titleAttr}>${m.san}</span>`;
        turn = "w";
        moveNum++;
      }
    }
    this.movesBox.innerHTML = html;
    this.movesBox.scrollTop = this.movesBox.scrollHeight;
  }

  private syncStrengthUI(): void {
    const eloMax = this.engineCaps?.eloMax ?? 3190;
    const isMax = this.settings.elo === "max";
    const isNatural = this.settings.naturalMode;

    this.naturalBtn.classList.toggle("active", isNatural);
    this.naturalBtn.setAttribute("aria-pressed", String(isNatural));
    this.mNaturalBtn.classList.toggle("active", isNatural);
    this.mNaturalBtn.setAttribute("aria-pressed", String(isNatural));
    this.naturalBtnLabel.textContent = isNatural ? "Natural Mode: ON" : "Natural Mode: Off";
    this.naturalLegend.classList.toggle("hidden", !isNatural);

    this.eloSlider.classList.toggle("dimmed", isNatural);
    this.mEloSlider.classList.toggle("dimmed", isNatural);

    if (isMax) {
      this.eloSlider.value = String(eloMax + 60);
      this.mEloSlider.value = String(eloMax + 60);
    } else {
      this.eloSlider.value = String(this.settings.elo);
      this.mEloSlider.value = String(this.settings.elo);
    }

    if (isNatural) {
      this.eloPill.textContent = "Natural";
      this.eloPill.classList.remove("max");
      this.eloPill.classList.add("natural");
      this.mEloPill.textContent = "Natural";
      this.mEloPill.classList.remove("max");
      this.mEloPill.classList.add("natural");
    } else if (isMax) {
      this.eloPill.textContent = "MAX (~3700+)";
      this.eloPill.classList.remove("natural");
      this.eloPill.classList.add("max");
      this.mEloPill.textContent = "MAX (~3700+)";
      this.mEloPill.classList.remove("natural");
      this.mEloPill.classList.add("max");
    } else {
      this.eloPill.textContent = `${this.settings.elo} Elo`;
      this.eloPill.classList.remove("max", "natural");
      this.mEloPill.textContent = `${this.settings.elo} Elo`;
      this.mEloPill.classList.remove("max", "natural");
    }

    const presetBtns = document.querySelectorAll<HTMLButtonElement>(
      "#elo-presets .preset-btn, #m-elo-presets .preset-btn"
    );
    for (const btn of presetBtns) {
      const val = btn.dataset.elo;
      const active =
        !isNatural &&
        ((val === "max" && isMax) ||
          (!isMax && val !== "max" && Number(val) === this.settings.elo));
      btn.classList.toggle("active", active);
      btn.classList.toggle("dimmed", isNatural);
    }

    this.updatePlayerBars();
  }

  private syncSideButtons(groupId: string, activeSide: SideChoice): void {
    const btns = document.querySelectorAll<HTMLButtonElement>(`#${groupId} .seg-btn`);
    for (const b of btns) {
      b.classList.toggle("active", b.dataset.side === activeSide);
    }
  }

  private canPlayerUndo(): boolean {
    const len = this.game.getHistory().length;
    if (len === 0) return false;
    if (this.engineThinking) return true;
    // If only 1 ply has been played and it's currently player's turn, that ply was the engine's opening move.
    if (len === 1 && this.game.getTurn() === this.playerColor) return false;
    return true;
  }

  private handleUndo(): void {
    if (this.mode !== "play" || !this.canPlayerUndo()) return;
    const wasThinking = this.engineThinking;
    this.cancelPendingEngine();

    let pliesToUndo = 1;
    if (!wasThinking && this.game.getTurn() === this.playerColor) {
      // Revert both computer's reply and player's previous move
      pliesToUndo = 2;
    }

    this.game.undo(pliesToUndo);
    this.consecutiveCasualMoves = 0;
    this.lastAiDecision = null;
    delete this.boardShell.dataset.aiTone;
    this.syncPlayBoard();
  }

  private handleRedo(): void {
    if (this.mode !== "play" || !this.game.canRedo()) return;
    this.cancelPendingEngine();

    // Redo up to 2 plies so it returns cleanly to the player's turn when available
    this.game.redo(1);
    if (this.game.canRedo() && this.game.getTurn() !== this.playerColor) {
      this.game.redo(1);
    }
    this.syncPlayBoard();
    this.maybeTriggerEngineMove();
  }

  private buildEditorPalette(): void {
    const buildRow = (container: HTMLElement, color: CgColor) => {
      container.innerHTML = "";
      for (const role of PALETTE_ROLES) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "palette-piece";
        btn.dataset.color = color;
        btn.dataset.role = role;
        btn.title = `${color === "white" ? "White" : "Black"} ${role} (click to paint, or drag onto board)`;
        btn.innerHTML = `<span class="cg-wrap piece-glyph"><piece class="${role} ${color}"></piece></span>`;

        btn.addEventListener("click", () => {
          this.editor.setTool({ kind: "piece", color, role });
          this.syncEditorToolButtons();
        });

        btn.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          this.editor.startPaletteDrag({ color, role }, e);
        });

        btn.addEventListener("touchstart", (e) => {
          this.editor.startPaletteDrag({ color, role }, e);
        });

        container.appendChild(btn);
      }
    };

    buildRow(this.paletteWhite, "white");
    buildRow(this.paletteBlack, "black");
    buildRow(this.mPaletteWhite, "white");
    buildRow(this.mPaletteBlack, "black");
  }

  private syncEditorToolButtons(): void {
    const tool = this.editor.getTool();
    this.toolMoveBtn.classList.toggle("active", tool.kind === "move");
    this.mToolMoveBtn.classList.toggle("active", tool.kind === "move");
    this.toolEraseBtn.classList.toggle("active", tool.kind === "erase");
    this.mToolEraseBtn.classList.toggle("active", tool.kind === "erase");

    const pieceBtns = document.querySelectorAll<HTMLButtonElement>(".palette-piece");
    for (const b of pieceBtns) {
      const match =
        tool.kind === "piece" &&
        b.dataset.color === tool.color &&
        b.dataset.role === tool.role;
      b.classList.toggle("active", match);
    }
  }

  private updateEditorSummary(): void {
    const turn = this.editorSnapshot?.turn ?? "w";
    const turnLabel = turn === "w" ? "White" : "Black";
    this.mEdSideBtn.textContent =
      this.sideChoice === "white"
        ? "You: W"
        : this.sideChoice === "black"
          ? "You: B"
          : "You: ?";
    if (this.sideChoice === "random") {
      this.edMatchSummary.textContent = `You play Random · ${turnLabel} moves next`;
      return;
    }
    const youLabel = this.sideChoice === "white" ? "White" : "Black";
    const aiLabel = this.sideChoice === "white" ? "Black" : "White";
    const youMoveNext =
      (this.sideChoice === "white" && turn === "w") ||
      (this.sideChoice === "black" && turn === "b");
    this.edMatchSummary.textContent = youMoveNext
      ? `You play ${youLabel} · You move next`
      : `You play ${youLabel} · Stockfish 19 (${aiLabel}) moves first`;
  }

  private onEditorStateChange(snap: EditorStateSnapshot): void {
    this.editorSnapshot = snap;

    // Sync turn toggle
    const turnBtns = document.querySelectorAll<HTMLButtonElement>("#ed-turn-group .seg-btn");
    for (const b of turnBtns) {
      b.classList.toggle("active", b.dataset.turn === snap.turn);
    }
    this.mEdTurnBtn.textContent = snap.turn === "w" ? "Turn: W" : "Turn: B";
    this.updateEditorSummary();

    // Sync castling checkboxes (desktop + mobile)
    const flags: Array<keyof CastlingRights> = ["K", "Q", "k", "q"];
    for (const f of flags) {
      const input = byId<HTMLInputElement>(`castle-${f}`);
      const lbl = byId<HTMLElement>(`lbl-castle-${f}`);
      input.checked = snap.castling[f];
      input.disabled = !snap.availableCastling[f];
      lbl.classList.toggle("disabled", !snap.availableCastling[f]);

      const mInput = byId<HTMLInputElement>(`m-castle-${f}`);
      const mLbl = byId<HTMLElement>(`m-lbl-castle-${f}`);
      mInput.checked = snap.castling[f];
      mInput.disabled = !snap.availableCastling[f];
      mLbl.classList.toggle("disabled", !snap.availableCastling[f]);
    }

    // Sync en passant dropdown
    this.edEpSelect.innerHTML = `<option value="-">None (-)</option>`;
    for (const sq of snap.validEnPassantSquares) {
      const opt = document.createElement("option");
      opt.value = sq;
      opt.textContent = sq;
      this.edEpSelect.appendChild(opt);
    }
    this.edEpSelect.value = snap.enPassant;

    // Sync FEN field unless user is actively typing in it
    if (document.activeElement !== this.edFenInput) {
      this.edFenInput.value = snap.fen;
    }

    // Sync validation banner & Play CTA
    if (!snap.validation.valid) {
      this.edValidation.className = "validation-box err";
      this.edValidation.innerHTML = `<ul>${snap.validation.errors
        .map((e) => `<li>${e}</li>`)
        .join("")}</ul>`;
      this.edPlayBtn.disabled = true;
      this.mEdPlayBtn.disabled = true;
      const firstErr = snap.validation.errors[0] ?? "";
      this.mEdPlayBtn.textContent = firstErr.toLowerCase().includes("king")
        ? "Need Kings"
        : firstErr.toLowerCase().includes("pawn")
          ? "Bad Pawn"
          : firstErr.toLowerCase().includes("check")
            ? "In Check"
            : "Fix Setup";
    } else if (snap.alreadyEndedNote) {
      this.edValidation.className = "validation-box warn";
      this.edValidation.textContent = snap.alreadyEndedNote;
      this.edPlayBtn.disabled = true;
      this.mEdPlayBtn.disabled = true;
      this.mEdPlayBtn.textContent = "Game Over";
    } else if (snap.validation.warnings.length > 0) {
      this.edValidation.className = "validation-box warn";
      this.edValidation.textContent = snap.validation.warnings.join(" ");
      this.edPlayBtn.disabled = false;
      this.mEdPlayBtn.disabled = false;
      this.mEdPlayBtn.textContent = "Play ▶";
    } else {
      this.edValidation.className = "validation-box ok";
      this.edValidation.textContent = "Position valid — ready for Stockfish 19.";
      this.edPlayBtn.disabled = false;
      this.mEdPlayBtn.disabled = false;
      this.mEdPlayBtn.textContent = "Play ▶";
    }
  }

  private async copyToClipboard(text: string, successLabel: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.showToast(successLabel);
    } catch {
      // Fallback textarea copy
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      this.showToast(successLabel);
    }
  }

  private async readClipboardOrPrompt(): Promise<string | null> {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) return text.trim();
    } catch {
      // Fall through to prompt
    }
    const manual = window.prompt("Paste FEN string:");
    return manual?.trim() || null;
  }

  private bindEvents(): void {
    // Mode switch
    this.modePlayBtn.addEventListener("click", () => this.switchMode("play"));
    this.modeEditorBtn.addEventListener("click", () => this.switchMode("editor"));

    // Theme cycle
    const cycleTheme = () => {
      const idx = THEMES.indexOf(this.theme);
      this.theme = THEMES[(idx + 1) % THEMES.length];
      this.boardShell.dataset.theme = this.theme;
      this.themeLabel.textContent = THEME_LABELS[this.theme];
      this.mThemeBtn.textContent = `Theme: ${THEME_LABELS[this.theme]}`;
      this.mDockThemeBtn.textContent = THEME_LABELS[this.theme];
      this.saveCurrentPrefs();
    };
    this.themeBtn.addEventListener("click", cycleTheme);
    this.mThemeBtn.addEventListener("click", cycleTheme);
    this.mDockThemeBtn.addEventListener("click", cycleTheme);

    // Sound toggle
    const toggleSound = () => {
      const next = !sounds.isEnabled();
      sounds.setEnabled(next);
      this.soundBtn.classList.toggle("active", next);
      this.mSoundBtn.classList.toggle("active", next);
      this.mDockSoundBtn.classList.toggle("active", next);
      this.mSoundBtn.textContent = next ? "Sound: On" : "Sound: Off";
      this.saveCurrentPrefs();
    };
    this.soundBtn.addEventListener("click", toggleSound);
    this.mSoundBtn.addEventListener("click", toggleSound);
    this.mDockSoundBtn.addEventListener("click", toggleSound);

    // Mobile sheet drawer controls
    this.mobileMenuBtn.addEventListener("click", () => this.openSheet());
    this.mMenuBtn.addEventListener("click", () => this.openSheet());
    this.sheetBackdrop.addEventListener("click", () => this.closeSheet());
    document.querySelectorAll<HTMLButtonElement>(".sheet-close-btn").forEach((btn) => {
      btn.addEventListener("click", () => this.closeSheet());
    });

    // Flip board perspective only (does NOT swap player colors)
    const flipBoard = () => {
      this.orientation = oppositeCgColor(this.orientation);
      this.cgApi.set({ orientation: this.orientation });
      this.updatePlayerBars();
      if (this.mode === "play") {
        const sideLabel = this.playerColor === "white" ? "White" : "Black";
        this.showToast(`Flipped view (still playing as ${sideLabel})`);
      } else {
        this.showToast(`Board view: ${this.orientation === "white" ? "White" : "Black"} at bottom`);
      }
    };
    this.topFlipBtn.addEventListener("click", flipBoard);
    this.playFlipBtn.addEventListener("click", flipBoard);
    this.mFlipBtn.addEventListener("click", flipBoard);

    // Side selection in Play mode (switches sides cleanly mid-game or at start!)
    document
      .querySelectorAll<HTMLButtonElement>("#play-side-group .seg-btn, #m-play-side-group .seg-btn")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const choice = btn.dataset.side as SideChoice;
          this.sideChoice = choice;
          this.playerColor = this.resolveSide(choice);
          this.orientation = this.playerColor;
          this.syncSideButtons("play-side-group", choice);
          this.syncSideButtons("m-play-side-group", choice);
          this.syncSideButtons("ed-side-group", choice);
          this.cancelPendingEngine();
          this.syncPlayBoard();
          this.maybeTriggerEngineMove();
          this.showToast(`Playing as ${this.playerColor === "white" ? "White" : "Black"}`);
        });
      });

    // Standard new game & Rematch
    const startStandardGame = () => {
      void this.startMatchFromFen(STANDARD_START_FEN, this.sideChoice, true);
      this.showToast("Started standard game");
    };
    this.newGameBtn.addEventListener("click", startStandardGame);
    this.mNewGameBtn.addEventListener("click", startStandardGame);

    const startRematch = () => {
      void this.startMatchFromFen(this.game.getInitialFen(), this.sideChoice, true);
    };
    this.rematchBtn.addEventListener("click", startRematch);
    this.mRematchBtn.addEventListener("click", startRematch);

    const resetPos = () => {
      void this.startMatchFromFen(this.game.getInitialFen(), this.sideChoice, true);
      this.showToast("Reset to starting position");
    };
    this.resetPosBtn.addEventListener("click", resetPos);
    this.mResetBtn.addEventListener("click", resetPos);

    // Strength controls
    const commitEngineSettings = async () => {
      this.syncStrengthUI();
      this.saveCurrentPrefs();
      if (this.engineCaps) {
        await this.engine.applySettings(this.settings);
      }
    };

    const toggleNaturalMode = () => {
      this.settings.naturalMode = !this.settings.naturalMode;
      this.consecutiveCasualMoves = 0;
      this.lastAiDecision = null;
      delete this.boardShell.dataset.aiTone;
      void commitEngineSettings();
      this.showToast(
        this.settings.naturalMode
          ? "Natural Mode ON — Green = Accurate, Blue = Fast / Low-IQ"
          : "Natural Mode OFF"
      );
    };
    this.naturalBtn.addEventListener("click", toggleNaturalMode);
    this.mNaturalBtn.addEventListener("click", toggleNaturalMode);

    const onSliderInput = (slider: HTMLInputElement) => {
      const maxElo = this.engineCaps?.eloMax ?? 3190;
      const val = Number(slider.value);
      this.settings.naturalMode = false;
      this.settings.elo = val > maxElo ? "max" : val;
      this.syncStrengthUI();
    };

    this.eloSlider.addEventListener("input", () => onSliderInput(this.eloSlider));
    this.eloSlider.addEventListener("change", () => void commitEngineSettings());
    this.mEloSlider.addEventListener("input", () => onSliderInput(this.mEloSlider));
    this.mEloSlider.addEventListener("change", () => void commitEngineSettings());

    document
      .querySelectorAll<HTMLButtonElement>("#elo-presets .preset-btn, #m-elo-presets .preset-btn")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const raw = btn.dataset.elo;
          this.settings.naturalMode = false;
          this.settings.elo = raw === "max" ? "max" : Number(raw);
          void commitEngineSettings();
        });
      });

    const onMovetimeChange = (sel: HTMLSelectElement) => {
      this.settings.movetimeMs = Number(sel.value);
      this.movetimeSelect.value = sel.value;
      this.mMovetimeSelect.value = sel.value;
      this.saveCurrentPrefs();
    };
    this.movetimeSelect.addEventListener("change", () => onMovetimeChange(this.movetimeSelect));
    this.mMovetimeSelect.addEventListener("change", () => onMovetimeChange(this.mMovetimeSelect));

    this.threadsSelect.addEventListener("change", () => {
      this.settings.threads = Number(this.threadsSelect.value);
      void commitEngineSettings();
    });

    // Undo / Redo / FEN / PGN
    this.undoBtn.addEventListener("click", () => this.handleUndo());
    this.redoBtn.addEventListener("click", () => this.handleRedo());
    this.mUndoBtn.addEventListener("click", () => this.handleUndo());
    this.mRedoBtn.addEventListener("click", () => this.handleRedo());

    const copyCurrentFen = () => {
      void this.copyToClipboard(this.game.getFen(), "FEN copied to clipboard");
    };
    this.copyFenBtn.addEventListener("click", copyCurrentFen);
    this.mCopyFenBtn.addEventListener("click", copyCurrentFen);

    const copyCurrentPgn = () => {
      const pgn = this.game.exportPgn(this.playerColor, this.getEngineLabel());
      void this.copyToClipboard(pgn, "PGN copied to clipboard");
    };
    this.copyPgnBtn.addEventListener("click", copyCurrentPgn);
    this.mCopyPgnBtn.addEventListener("click", copyCurrentPgn);

    const pasteFenAndPlay = async () => {
      const raw = await this.readClipboardOrPrompt();
      if (!raw) return;
      const parsed = parseFenToBoardState(raw);
      if (!parsed) {
        this.showToast("Invalid FEN string");
        return;
      }
      const val = validatePosition(parsed.pieces, parsed.turn, parsed.castling, parsed.enPassant);
      if (!val.valid) {
        this.showToast(val.errors[0] ?? "Invalid chess position");
        return;
      }
      await this.startMatchFromFen(val.fen, this.sideChoice, true);
      this.showToast("Loaded position from FEN");
    };
    this.pasteFenBtn.addEventListener("click", () => void pasteFenAndPlay());
    this.mPasteFenBtn.addEventListener("click", () => void pasteFenAndPlay());

    // Editor controls
    const setMoveTool = () => {
      this.editor.setTool({ kind: "move" });
      this.syncEditorToolButtons();
    };
    const setEraseTool = () => {
      this.editor.setTool({ kind: "erase" });
      this.syncEditorToolButtons();
    };
    this.toolMoveBtn.addEventListener("click", setMoveTool);
    this.mToolMoveBtn.addEventListener("click", setMoveTool);
    this.toolEraseBtn.addEventListener("click", setEraseTool);
    this.mToolEraseBtn.addEventListener("click", setEraseTool);

    byId("ed-preset-std").addEventListener("click", () => this.editor.loadStandardPosition());
    byId("ed-preset-kings").addEventListener("click", () => this.editor.loadKingsOnly());
    byId("ed-preset-clear").addEventListener("click", () => this.editor.clearBoard());
    byId("m-ed-std").addEventListener("click", () => this.editor.loadStandardPosition());
    byId("m-ed-kings").addEventListener("click", () => this.editor.loadKingsOnly());
    byId("m-ed-clear").addEventListener("click", () => this.editor.clearBoard());
    byId("m-ed-opts").addEventListener("click", () => this.openSheet());

    this.mEdTurnBtn.addEventListener("click", () => {
      const curr = this.editorSnapshot?.turn ?? "w";
      this.editor.setTurn(curr === "w" ? "b" : "w");
    });

    this.mEdSideBtn.addEventListener("click", () => {
      const order: SideChoice[] = ["white", "black", "random"];
      const next = order[(order.indexOf(this.sideChoice) + 1) % order.length];
      this.sideChoice = next;
      this.syncSideButtons("ed-side-group", next);
      this.syncSideButtons("play-side-group", next);
      this.syncSideButtons("m-play-side-group", next);
      this.updateEditorSummary();
    });

    document.querySelectorAll<HTMLButtonElement>("#ed-turn-group .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.editor.setTurn(btn.dataset.turn as "w" | "b");
      });
    });

    document.querySelectorAll<HTMLButtonElement>("#ed-side-group .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.sideChoice = btn.dataset.side as SideChoice;
        this.syncSideButtons("ed-side-group", this.sideChoice);
        this.syncSideButtons("play-side-group", this.sideChoice);
        this.syncSideButtons("m-play-side-group", this.sideChoice);
        this.updateEditorSummary();
      });
    });

    (["K", "Q", "k", "q"] as Array<keyof CastlingRights>).forEach((flag) => {
      byId<HTMLInputElement>(`castle-${flag}`).addEventListener("change", (e) => {
        this.editor.setCastlingFlag(flag, (e.target as HTMLInputElement).checked);
      });
      byId<HTMLInputElement>(`m-castle-${flag}`).addEventListener("change", (e) => {
        this.editor.setCastlingFlag(flag, (e.target as HTMLInputElement).checked);
      });
    });

    this.edEpSelect.addEventListener("change", () => {
      this.editor.setEnPassant(this.edEpSelect.value);
    });

    this.edFenInput.addEventListener("change", () => {
      const ok = this.editor.loadFenIntoEditor(this.edFenInput.value);
      if (!ok) {
        this.showToast("Could not parse FEN");
        if (this.editorSnapshot) this.edFenInput.value = this.editorSnapshot.fen;
      }
    });

    byId("ed-copy-fen").addEventListener("click", () => {
      if (this.editorSnapshot) {
        void this.copyToClipboard(this.editorSnapshot.fen, "Setup FEN copied");
      }
    });

    byId("ed-paste-fen").addEventListener("click", async () => {
      const raw = await this.readClipboardOrPrompt();
      if (!raw) return;
      if (this.editor.loadFenIntoEditor(raw)) {
        this.showToast("Loaded FEN into editor");
      } else {
        this.showToast("Invalid FEN string");
      }
    });

    this.edCancelBtn.addEventListener("click", () => {
      this.cancelEditorAndReturn();
    });

    const startFromEditor = () => {
      const snap = this.editor.getSnapshot();
      if (!snap.validation.valid || snap.alreadyEndedNote) {
        this.showToast(snap.alreadyEndedNote ?? snap.validation.errors[0] ?? "Fix position errors first");
        return;
      }
      void this.startMatchFromFen(snap.fen, this.sideChoice, true);
      this.showToast("Custom position ready — play!");
    };
    this.edPlayBtn.addEventListener("click", startFromEditor);
    this.mEdPlayBtn.addEventListener("click", startFromEditor);

    // Global keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.sheetBackdrop.classList.contains("hidden")) {
        this.closeSheet();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        this.handleUndo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        e.preventDefault();
        this.handleRedo();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        flipBoard();
      }
    });
  }
}

function bootChesso(): void {
  try {
    new ChessoApp();
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    window.chrome?.webview?.postMessage({ type: "log", message: `Boot error: ${msg}` });
    const badge = document.getElementById("engine-badge-text");
    if (badge) badge.textContent = "Startup Error";
  }
}

window.addEventListener("error", (ev) => {
  window.chrome?.webview?.postMessage({
    type: "log",
    message: `JS error: ${ev.message} (${ev.lineno}:${ev.colno})`,
  });
});

window.addEventListener("unhandledrejection", (ev) => {
  window.chrome?.webview?.postMessage({
    type: "log",
    message: `Unhandled rejection: ${String(ev.reason)}`,
  });
});

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootChesso, { once: true });
} else {
  bootChesso();
}
