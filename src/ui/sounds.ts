class SoundEffects {
  private ctx: AudioContext | null = null;
  private enabled = true;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    durationSec: number,
    gainPeak: number,
    type: OscillatorType = "triangle",
    delaySec = 0
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + durationSec);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  }

  public move(): void {
    this.playTone(230, 115, 0.065, 0.14, "triangle");
  }

  public capture(): void {
    this.playTone(340, 95, 0.085, 0.2, "sawtooth");
    this.playTone(170, 70, 0.07, 0.14, "triangle", 0.01);
  }

  public castle(): void {
    this.playTone(240, 120, 0.055, 0.12, "triangle", 0);
    this.playTone(270, 130, 0.06, 0.13, "triangle", 0.065);
  }

  public check(): void {
    this.playTone(540, 420, 0.11, 0.14, "sine");
    this.playTone(260, 130, 0.06, 0.12, "triangle");
  }

  public gameEnd(): void {
    this.playTone(392, 392, 0.16, 0.11, "sine", 0);
    this.playTone(523.25, 523.25, 0.24, 0.12, "sine", 0.11);
  }
}

export const sounds = new SoundEffects();
