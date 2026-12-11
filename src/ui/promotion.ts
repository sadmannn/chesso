import type { CgColor, PromotionPiece } from "../types";

const PROMO_PIECES: Array<{ code: PromotionPiece; role: string; label: string }> = [
  { code: "q", role: "queen", label: "Queen" },
  { code: "r", role: "rook", label: "Rook" },
  { code: "b", role: "bishop", label: "Bishop" },
  { code: "n", role: "knight", label: "Knight" },
];

export class PromotionPicker {
  private overlay: HTMLElement;
  private menu: HTMLElement;
  private resolver: ((piece: PromotionPiece | null) => void) | null = null;

  constructor(boardShell: HTMLElement) {
    this.overlay = document.createElement("div");
    this.overlay.className = "promo-overlay hidden";

    this.menu = document.createElement("div");
    this.menu.className = "promo-menu";
    this.overlay.appendChild(this.menu);
    boardShell.appendChild(this.overlay);

    this.overlay.addEventListener("click", (e) => {
      if (e.target === this.overlay) {
        this.cancel();
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.resolver) {
        this.cancel();
      }
    });
  }

  public pick(
    color: CgColor,
    targetSquare: string,
    orientation: CgColor
  ): Promise<PromotionPiece | null> {
    this.cancel();

    const fileIdx = targetSquare.charCodeAt(0) - 97; // 0..7
    const rankNum = Number.parseInt(targetSquare[1], 10); // 1 or 8

    const col = orientation === "white" ? fileIdx : 7 - fileIdx;
    const isTop =
      (orientation === "white" && rankNum === 8) ||
      (orientation === "black" && rankNum === 1);

    this.menu.innerHTML = "";
    const ordered = isTop ? PROMO_PIECES : [...PROMO_PIECES].reverse();

    for (const item of ordered) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "promo-btn";
      btn.title = item.label;
      btn.setAttribute("aria-label", `Promote to ${item.label}`);
      btn.innerHTML = `<span class="cg-wrap piece-glyph"><piece class="${item.role} ${color}"></piece></span>`;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.finish(item.code);
      });
      this.menu.appendChild(btn);
    }

    this.menu.style.left = `${col * 12.5}%`;
    this.menu.style.top = isTop ? "0%" : "50%";
    this.overlay.classList.remove("hidden");

    return new Promise<PromotionPiece | null>((resolve) => {
      this.resolver = resolve;
    });
  }

  public cancel(): void {
    this.finish(null);
  }

  private finish(choice: PromotionPiece | null): void {
    if (!this.resolver) return;
    const fn = this.resolver;
    this.resolver = null;
    this.overlay.classList.add("hidden");
    fn(choice);
  }
}
