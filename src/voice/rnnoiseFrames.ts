/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * RNNoise works on frames of 480 samples (10 ms at 48 kHz). The microphone's
 * track hands over 10 ms at a time, so a frame is as a rule denoised as it
 * comes, with no delay beyond RNNoise's own. Where blocks of another length
 * come (another source, another browser), the adapter collects them into
 * frames and gives the denoised frames back out in blocks, one frame later: a
 * delay of 480 samples, held from then on, so that the output never runs dry.
 */

/** One denoiser: works in place on a frame of 16-bit-scaled samples and says how likely a voice is. */
export interface FrameDenoiser {
  readonly frameSize: number;
  process(frame: Float32Array): number;
}

/** The scale RNNoise expects its samples on: that of 16-bit PCM. */
const PCM_SCALE = 32768;

export class FrameAdapter {
  private readonly frame: Float32Array;
  private readonly input: Float32Array;
  private inputFill = 0;
  /** Denoised samples waiting to be given out: a ring */
  private readonly output: Float32Array;
  private outputRead = 0;
  private outputFill = 0;
  private lastVad = 0;
  /** Whether a block of another length than a frame came: frames are collected from then on. */
  private collecting = false;

  public constructor(private readonly denoiser: FrameDenoiser) {
    const size = denoiser.frameSize;
    this.frame = new Float32Array(size);
    this.input = new Float32Array(size);
    // Room for the delay and a frame on top of it
    this.output = new Float32Array(size * 3);
  }

  /** The delay the adapter adds on top of the denoiser's own, in samples. */
  public get latency(): number {
    return this.collecting ? this.denoiser.frameSize : 0;
  }

  /** How likely a voice was in the last frame denoised, 0 to 1. */
  public get vad(): number {
    return this.lastVad;
  }

  /**
   * Takes a block in and gives a block out, of any length up to a frame.
   * `input` and `output` may be the same array.
   */
  public process(input: Float32Array, output: Float32Array): void {
    const size = this.denoiser.frameSize;
    const n = input.length;
    if (!this.collecting) {
      if (n === size) {
        this.denoise(input);
        for (let i = 0; i < n; i++) output[i] = this.toSample(this.frame[i]);
        return;
      }
      // From here on, a frame of silence ahead of the first denoised one
      this.collecting = true;
      this.outputFill = size;
    }
    for (let i = 0; i < n; i++) {
      this.input[this.inputFill++] = input[i];
      if (this.inputFill === size) {
        this.inputFill = 0;
        this.denoise(this.input);
        const ring = this.output;
        let write = (this.outputRead + this.outputFill) % ring.length;
        for (let k = 0; k < size; k++) {
          ring[write] = this.toSample(this.frame[k]);
          write = (write + 1) % ring.length;
        }
        this.outputFill += size;
      }
    }
    const ring = this.output;
    for (let i = 0; i < n; i++) {
      if (this.outputFill > 0) {
        output[i] = ring[this.outputRead];
        this.outputRead = (this.outputRead + 1) % ring.length;
        this.outputFill--;
      } else {
        // Cannot happen with the delay held; silence rather than garbage
        output[i] = 0;
      }
    }
  }

  /** Denoises a frame's worth of samples into `this.frame`, on RNNoise's scale. */
  private denoise(samples: Float32Array): void {
    const frame = this.frame;
    const size = frame.length;
    for (let i = 0; i < size; i++) frame[i] = samples[i] * PCM_SCALE;
    let vad = 0;
    try {
      vad = this.denoiser.process(frame);
    } catch {
      // A denoiser that fails passes the voice through as it came
      for (let i = 0; i < size; i++) frame[i] = samples[i] * PCM_SCALE;
    }
    this.lastVad = Number.isFinite(vad) ? vad : 0;
  }

  private toSample(value: number): number {
    const sample = value / PCM_SCALE;
    return sample > 1 ? 1 : sample < -1 ? -1 : sample;
  }
}
