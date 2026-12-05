/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The voice gate: what decides, one captured frame (10 ms) at a time, whether
 * the microphone is sent or silence is. Runs in the voice worker (see
 * `voiceWorker.ts`) and has no dependency on the DOM, so that it can be
 * tested as it is.
 *
 * Voice activity: the gate opens when the level reaches the threshold and
 * stays open for {@link HOLD_MS} after it last did, so that the end of a word
 * and the pause between two are not cut. A frame is looked at whole before it
 * is let through, and the gate opens from the frame's start: a word that
 * starts in the middle of a frame is not cut either, and nothing is delayed
 * for it.
 *
 * Push to talk: the gate is open exactly while the key is held (the release
 * delay is the key's, see `pushToTalk.ts`).
 *
 * Closed, the output is digital silence: nothing for the server's speaking
 * detection to hear, so whoever speaks is shown only while the gate is open.
 */

export type InputMode = "voice-activity" | "push-to-talk";

export interface GateParams {
  mode: InputMode;
  /** Whether the threshold follows the room's noise (see {@link autoThresholdDb}) */
  autoThreshold: boolean;
  /** The threshold chosen by hand, in dBFS */
  thresholdDb: number;
  /** Push to talk: whether the key is held (release delay included) */
  transmitting: boolean;
}

/** How long the gate stays open after the level last reached the threshold. */
export const HOLD_MS = 220;
/** How long opening takes, from the start of the frame that opens it: no click. */
export const ATTACK_MS = 2;
/** How long closing takes, after the hold: no click. */
export const RELEASE_MS = 40;
/**
 * The level of a frame is that of its loudest stretch of this length: a word
 * that starts late in a frame opens it, where the frame's average would not.
 */
export const DETECTOR_WINDOW_MS = 2.5;

/** The range of the threshold, as Discord shows it: -100 dB (always open) to 0 dB. */
export const MIN_THRESHOLD_DB = -100;
export const MAX_THRESHOLD_DB = 0;
/** Where an automatic threshold stays within, whatever the noise. */
export const AUTO_MIN_THRESHOLD_DB = -70;
export const AUTO_MAX_THRESHOLD_DB = -26;
/** How far above the room's noise the automatic threshold is. */
export const AUTO_MARGIN_DB = 14;
/** The level of nothing at all. */
export const SILENCE_DB = -120;
/** With Strong noise suppression: how sure it must be that a voice is there for the automatic gate to open. */
export const VAD_OPEN = 0.5;

/** Below this there is no microphone signal at all (muted, stopped): no real microphone is this quiet. */
const NO_SIGNAL_DB = -100;
/** The noise floor is the quietest moment of this window, in buckets of {@link FLOOR_BUCKET_MS}. */
const FLOOR_WINDOW_MS = 1600;
const FLOOR_BUCKET_MS = 100;
/** The quietest moment is below the noise's average by about this much. */
const FLOOR_BIAS_DB = 2;

/** A level in dBFS (1.0 is full scale), {@link SILENCE_DB} for nothing at all. */
export function toDb(rms: number): number {
  if (!(rms > 0)) return SILENCE_DB;
  return Math.max(SILENCE_DB, 20 * Math.log10(rms));
}

/** The threshold that follows the noise: a margin above it, within bounds. */
export function autoThresholdDb(noiseFloorDb: number): number {
  return Math.min(
    AUTO_MAX_THRESHOLD_DB,
    Math.max(AUTO_MIN_THRESHOLD_DB, noiseFloorDb + AUTO_MARGIN_DB),
  );
}

export function clampThresholdDb(db: number): number {
  if (!Number.isFinite(db)) return -50;
  return Math.min(MAX_THRESHOLD_DB, Math.max(MIN_THRESHOLD_DB, db));
}

export const defaultGateParams: GateParams = {
  mode: "voice-activity",
  autoThreshold: true,
  thresholdDb: -50,
  transmitting: false,
};

/** What a frame came out as: let through whole, silenced whole, or partly (opening or closing). */
export type GateOutcome = "open" | "closed" | "fading";

export class VoiceGate {
  private params: GateParams = { ...defaultGateParams };

  private readonly holdSamples: number;
  private readonly attackStep: number;
  private readonly releaseStep: number;
  private readonly windowSamples: number;
  private holdLeft = 0;
  private gain = 0;
  private wantOpen = false;
  private gains = new Float32Array(480);

  private readonly bucketSamples: number;
  private bucketMin = Infinity;
  private bucketFill = 0;
  private readonly buckets: number[] = [];
  private readonly bucketCount: number;
  private floorDb = -60;
  private floorKnown = false;

  /** The loudest frame since {@link takeMeter} was last asked */
  private meterPeakDb = SILENCE_DB;
  private meterOpen = false;

  public constructor(public readonly sampleRate: number) {
    this.holdSamples = Math.round((HOLD_MS / 1000) * sampleRate);
    this.attackStep = 1 / Math.max(1, (ATTACK_MS / 1000) * sampleRate);
    this.releaseStep = 1 / Math.max(1, (RELEASE_MS / 1000) * sampleRate);
    this.windowSamples = Math.max(
      1,
      Math.round((DETECTOR_WINDOW_MS / 1000) * sampleRate),
    );
    this.bucketSamples = Math.round((FLOOR_BUCKET_MS / 1000) * sampleRate);
    this.bucketCount = Math.round(FLOOR_WINDOW_MS / FLOOR_BUCKET_MS);
  }

  public setParams(params: Partial<GateParams>): void {
    this.params = { ...this.params, ...params };
    this.params.thresholdDb = clampThresholdDb(this.params.thresholdDb);
  }

  public getParams(): GateParams {
    return { ...this.params };
  }

  /** The room's noise, as far as it is known yet. */
  public get noiseFloorDb(): number {
    return this.floorDb;
  }

  /** The threshold in force now: the hand-set one, or the one that follows the noise. */
  public get thresholdDb(): number {
    return this.params.autoThreshold
      ? autoThresholdDb(this.floorDb)
      : this.params.thresholdDb;
  }

  /** Whether the gate lets the voice through (or is opening, or closing). */
  public get open(): boolean {
    return this.wantOpen || this.gain > 0;
  }

  /**
   * What the level meter shows: the loudest moment since it was last asked,
   * and whether the gate was open then. Starts over with every call.
   */
  public takeMeter(): { levelDb: number; open: boolean; thresholdDb: number } {
    const reading = {
      levelDb: this.meterPeakDb,
      open: this.meterOpen,
      thresholdDb: this.thresholdDb,
    };
    this.meterPeakDb = SILENCE_DB;
    this.meterOpen = false;
    return reading;
  }

  /**
   * Looks at one frame and says how much of each of its samples goes through:
   * the gains, 0 to 1, valid until the next call. A frame of any length.
   * @param vad How sure noise suppression is that a voice is in the frame,
   *   0 to 1, where it says; used by the automatic threshold only.
   */
  public decide(
    frame: Float32Array,
    vad?: number,
  ): { gains: Float32Array; outcome: GateOutcome } {
    const n = frame.length;
    const levelDb = this.levelOf(frame);
    this.trackFloor(levelDb, n);
    if (levelDb > this.meterPeakDb) this.meterPeakDb = levelDb;

    const { mode, autoThreshold, transmitting } = this.params;
    if (mode === "push-to-talk") {
      this.wantOpen = transmitting;
      this.holdLeft = 0;
    } else {
      const loudEnough = levelDb >= this.thresholdDb;
      // Noise suppression's voice detection keeps the automatic gate shut on
      // what it lets through that is not a voice (a click, a bump); once open,
      // the level alone keeps it so
      const voice = !autoThreshold || vad === undefined || vad >= VAD_OPEN;
      if (loudEnough && (voice || this.wantOpen)) {
        this.wantOpen = true;
        this.holdLeft = this.holdSamples;
      } else if (this.wantOpen) {
        this.holdLeft -= n;
        if (this.holdLeft <= 0) this.wantOpen = false;
      }
    }
    if (this.wantOpen) this.meterOpen = true;

    if (this.gains.length < n) this.gains = new Float32Array(n);
    const gains = this.gains.subarray(0, n);
    // The common cases at no cost: open throughout, or closed throughout
    if (this.wantOpen && this.gain === 1) {
      gains.fill(1);
      return { gains, outcome: "open" };
    }
    if (!this.wantOpen && this.gain === 0) {
      gains.fill(0);
      return { gains, outcome: "closed" };
    }
    for (let i = 0; i < n; i++) {
      if (this.wantOpen) this.gain = Math.min(1, this.gain + this.attackStep);
      else this.gain = Math.max(0, this.gain - this.releaseStep);
      gains[i] = this.gain;
    }
    return { gains, outcome: "fading" };
  }

  /** Gates one frame of one channel. `input` and `output` may be the same array. */
  public process(
    input: Float32Array,
    output: Float32Array,
    vad?: number,
  ): void {
    const { gains, outcome } = this.decide(input, vad);
    const n = input.length;
    if (outcome === "open") {
      if (output !== input) output.set(input);
    } else if (outcome === "closed") {
      output.fill(0, 0, n);
    } else {
      for (let i = 0; i < n; i++)
        output[i] = gains[i] === 0 ? 0 : input[i] * gains[i];
    }
  }

  /** The level of the frame's loudest stretch of {@link DETECTOR_WINDOW_MS}, in dBFS. */
  private levelOf(frame: Float32Array): number {
    const n = frame.length;
    const window = Math.min(this.windowSamples, n);
    let loudest = 0;
    for (let start = 0; start < n; start += window) {
      const end = Math.min(n, start + window);
      let sum = 0;
      for (let i = start; i < end; i++) sum += frame[i] * frame[i];
      const mean = sum / (end - start);
      if (mean > loudest) loudest = mean;
    }
    return toDb(Math.sqrt(loudest));
  }

  /**
   * The noise floor: the quietest 100 ms of the last 1.6 s. Speech has
   * pauses between words, so the floor stays at the room's noise while
   * somebody talks; a room that gets louder for good is followed within
   * the window.
   */
  private trackFloor(levelDb: number, n: number): void {
    // Digital silence is a muted or stopped microphone, not a quiet room: a
    // floor learnt from it would let the room's noise through on unmuting
    if (levelDb < NO_SIGNAL_DB) return;
    if (levelDb < this.bucketMin) this.bucketMin = levelDb;
    this.bucketFill += n;
    if (this.bucketFill < this.bucketSamples) return;
    this.buckets.push(this.bucketMin);
    if (this.buckets.length > this.bucketCount) this.buckets.shift();
    this.bucketMin = Infinity;
    this.bucketFill = 0;
    let min = Infinity;
    for (const bucket of this.buckets) if (bucket < min) min = bucket;
    const target = min + FLOOR_BIAS_DB;
    if (!this.floorKnown) {
      this.floorDb = target;
      this.floorKnown = true;
    } else {
      // Smoothed, so that the threshold does not jump about
      this.floorDb += (target - this.floorDb) * 0.35;
    }
  }
}
