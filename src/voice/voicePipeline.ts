/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { defaultGateParams, type GateParams, VoiceGate } from "./gate";
import { FrameAdapter } from "./rnnoiseFrames";
import { createRnnoise, type RnnoiseDenoiser } from "./rnnoiseWasm";
import { type FromVoiceWorker, METER_INTERVAL_MS } from "./voiceProtocol";

/** RNNoise is made for 48 kHz and for nothing else. */
export const RNNOISE_RATE = 48000;

export interface VoicePipelineOptions {
  gate?: GateParams;
  meter?: boolean;
  denoise?: boolean;
  rnnoise?: WebAssembly.Module;
}

/**
 * What the voice worker does to each frame of the microphone (an `AudioData`
 * of 10 ms, as the track hands it over): RNNoise where noise suppression is
 * *Strong*, then the gate of voice activity or push to talk, then the level
 * meter. A frame that goes through as it came is passed on as it is; any
 * other becomes a new one, with the same time stamp. Nothing is held back:
 * every frame comes out as soon as it went in, so the voice is not delayed
 * beyond RNNoise's own 20 ms, and not at all without it.
 */
export class VoicePipeline {
  private params: GateParams;
  private gate?: VoiceGate;
  private meterOn: boolean;
  private meterSamples = 0;

  private module?: WebAssembly.Module;
  private denoiser?: RnnoiseDenoiser;
  private adapter?: FrameAdapter;
  private denoiseWanted: boolean;
  private denoising = false;
  /** Strong was asked for and could not start: not tried again until asked anew. */
  private denoiseFailed = false;

  private planes: Float32Array[] = [];
  private mono = new Float32Array(480);
  private denoised = new Float32Array(480);
  private out = new Float32Array(960);

  public constructor(
    private readonly post: (message: FromVoiceWorker) => void,
    options: VoicePipelineOptions = {},
  ) {
    this.params = { ...(options.gate ?? defaultGateParams) };
    this.meterOn = options.meter === true;
    this.module = options.rnnoise;
    this.denoiseWanted = options.denoise === true;
  }

  public setGate(params: Partial<GateParams>): void {
    this.params = { ...this.params, ...params };
    this.gate?.setParams(params);
  }

  public setMeter(on: boolean): void {
    this.meterOn = on;
    this.meterSamples = 0;
  }

  /** Strong noise suppression on or off; it starts with the next frame. */
  public setDenoise(on: boolean, rnnoise?: WebAssembly.Module): void {
    if (rnnoise !== undefined) this.module ??= rnnoise;
    this.denoiseWanted = on;
    this.denoiseFailed = false;
    if (!on && this.denoising) {
      this.denoising = false;
      this.post({ type: "denoise", on: false });
    }
  }

  /** Whether RNNoise runs now. */
  public get isDenoising(): boolean {
    return this.denoising;
  }

  /**
   * Processes one frame. Returns the frame itself where it goes through
   * unchanged (the caller then must not close it), a new one otherwise.
   */
  public process(frame: AudioData): AudioData {
    const n = frame.numberOfFrames;
    const channels = frame.numberOfChannels;
    const rate = frame.sampleRate;
    if (this.gate?.sampleRate !== rate) {
      this.gate = new VoiceGate(rate);
      this.gate.setParams(this.params);
    }
    this.readPlanes(frame, n, channels);
    const mono = this.monoOf(n, channels);

    let signal = mono;
    let vad: number | undefined;
    if (this.startDenoising(rate) && this.adapter) {
      if (this.denoised.length < n) this.denoised = new Float32Array(n);
      signal = this.denoised.subarray(0, n);
      this.adapter.process(mono, signal);
      vad = this.adapter.vad;
    }
    const { gains, outcome } = this.gate.decide(signal, vad);
    this.meter(n, rate);

    if (outcome === "open" && signal === mono) return frame;
    const size = n * channels;
    if (this.out.length < size) this.out = new Float32Array(size);
    const out = this.out.subarray(0, size);
    if (outcome === "closed") {
      out.fill(0);
    } else {
      for (let c = 0; c < channels; c++) {
        // RNNoise's voice is one channel: every channel sends it
        const source = signal === mono ? this.planes[c] : signal;
        const offset = c * n;
        if (outcome === "open") out.set(source.subarray(0, n), offset);
        else
          for (let i = 0; i < n; i++)
            out[offset + i] = gains[i] === 0 ? 0 : source[i] * gains[i];
      }
    }
    // The constructor copies the samples: the buffer is used again
    return new AudioData({
      format: "f32-planar",
      sampleRate: rate,
      numberOfFrames: n,
      numberOfChannels: channels,
      timestamp: frame.timestamp,
      data: out,
    });
  }

  /**
   * What goes out where a frame could not be processed: the frame as it came
   * in voice activity, where the voice was going out anyway; silence in push
   * to talk while the key is not held, which must never send the room.
   */
  public fallback(frame: AudioData): AudioData {
    const { mode, transmitting } = this.params;
    if (mode !== "push-to-talk" || transmitting) return frame;
    const size = frame.numberOfFrames * frame.numberOfChannels;
    return new AudioData({
      format: "f32-planar",
      sampleRate: frame.sampleRate,
      numberOfFrames: frame.numberOfFrames,
      numberOfChannels: frame.numberOfChannels,
      timestamp: frame.timestamp,
      data: new Float32Array(size),
    });
  }

  public destroy(): void {
    this.denoiser?.destroy();
    this.denoiser = undefined;
    this.adapter = undefined;
    this.denoising = false;
  }

  private readPlanes(frame: AudioData, n: number, channels: number): void {
    for (let c = 0; c < channels; c++) {
      if (!this.planes[c] || this.planes[c].length < n)
        this.planes[c] = new Float32Array(Math.max(n, 480));
      const plane = this.planes[c].subarray(0, n);
      // Chromium hands the microphone over as f32-planar; anything else is
      // converted on the way
      if (frame.format === "f32-planar") frame.copyTo(plane, { planeIndex: c });
      else frame.copyTo(plane, { planeIndex: c, format: "f32-planar" });
    }
  }

  private monoOf(n: number, channels: number): Float32Array {
    if (channels === 1) return this.planes[0].subarray(0, n);
    if (this.mono.length < n) this.mono = new Float32Array(n);
    const mono = this.mono.subarray(0, n);
    mono.fill(0);
    for (let c = 0; c < channels; c++) {
      const plane = this.planes[c];
      for (let i = 0; i < n; i++) mono[i] += plane[i];
    }
    for (let i = 0; i < n; i++) mono[i] /= channels;
    return mono;
  }

  /** Whether RNNoise is to run on this frame, starting it where it was asked for and can. */
  private startDenoising(rate: number): boolean {
    if (!this.denoiseWanted) return false;
    if (this.denoising) {
      if (rate === RNNOISE_RATE) return true;
      // Another capture, at another rate
      this.denoising = false;
    }
    if (this.denoiseFailed) return false;
    try {
      if (rate !== RNNOISE_RATE)
        throw new Error(
          `The microphone runs at ${rate} Hz, RNNoise needs ${RNNOISE_RATE} Hz`,
        );
      if (this.module === undefined) return false; // on its way
      if (this.denoiser === undefined) {
        this.denoiser = createRnnoise(this.module);
        this.adapter = new FrameAdapter(this.denoiser);
      }
      this.denoising = true;
      this.post({ type: "denoise", on: true });
      return true;
    } catch (e) {
      this.denoiseFailed = true;
      this.post({
        type: "denoise",
        on: false,
        error: e instanceof Error ? e.message : String(e),
      });
      return false;
    }
  }

  private meter(n: number, rate: number): void {
    if (!this.meterOn || !this.gate) return;
    this.meterSamples += n;
    if (this.meterSamples < (METER_INTERVAL_MS / 1000) * rate) return;
    this.meterSamples = 0;
    this.post({
      type: "meter",
      ...this.gate.takeMeter(),
      noiseFloorDb: this.gate.noiseFloorDb,
    });
  }
}
