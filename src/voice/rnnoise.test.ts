/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { FrameAdapter, type FrameDenoiser } from "./rnnoiseFrames";
import { createRnnoise } from "./rnnoiseWasm";

// Next to this file
const wasmPath = resolve(__dirname, "rnnoise/rnnoise.wasm");

/** A denoiser that halves the signal and says how many frames it saw. */
class Halver implements FrameDenoiser {
  public readonly frameSize = 480;
  public frames = 0;
  public process(frame: Float32Array): number {
    this.frames++;
    for (let i = 0; i < frame.length; i++) frame[i] /= 2;
    return 0.75;
  }
}

function ramp(samples: number): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) out[i] = ((i % 1000) - 500) / 1000;
  return out;
}

/**
 * Something like a voice: a glottal pulse train at about 120 Hz with vibrato,
 * through three formants of an "a", in syllables of 0.4 s.
 */
function vowels(rate: number, seconds: number): Float32Array {
  const resonator = (frequency: number, bandwidth: number) => {
    const r = Math.exp((-Math.PI * bandwidth) / rate);
    const theta = (2 * Math.PI * frequency) / rate;
    return { a1: 2 * r * Math.cos(theta), a2: -r * r, y1: 0, y2: 0 };
  };
  const formants = [
    resonator(700, 80),
    resonator(1220, 90),
    resonator(2600, 120),
  ];
  const out = new Float32Array(rate * seconds);
  let phase = 0;
  let seed = 5;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    phase += (120 + 15 * Math.sin(2 * Math.PI * 4 * t)) / rate;
    let excitation = 0;
    if (phase >= 1) {
      phase -= 1;
      excitation = 1;
    }
    seed = (seed * 1664525 + 1013904223) >>> 0;
    excitation += 0.02 * (seed / 2 ** 32 - 0.5);
    let y = 0;
    for (const f of formants) {
      const v = excitation + f.a1 * f.y1 + f.a2 * f.y2;
      f.y2 = f.y1;
      f.y1 = v;
      y += v;
    }
    const inSyllable = t % 0.6;
    out[i] =
      0.05 *
      y *
      (inSyllable < 0.4 ? Math.sin((Math.PI * inSyllable) / 0.4) : 0);
  }
  return out;
}

function runAdapter(
  adapter: FrameAdapter,
  input: Float32Array,
  blocks: number[],
): Float32Array {
  const output = new Float32Array(input.length);
  let at = 0;
  for (let b = 0; at < input.length; b++) {
    const size = Math.min(blocks[b % blocks.length], input.length - at);
    adapter.process(
      input.subarray(at, at + size),
      output.subarray(at, at + size),
    );
    at += size;
  }
  return output;
}

describe("FrameAdapter", () => {
  it("denoises frames as they come, with no delay of its own, where they are a frame long", () => {
    const denoiser = new Halver();
    const adapter = new FrameAdapter(denoiser);
    const input = ramp(48000);
    const output = runAdapter(adapter, input, [480]);
    expect(adapter.latency).toBe(0);
    for (let i = 0; i < input.length; i++)
      expect(output[i]).toBeCloseTo(input[i] / 2, 6);
    expect(denoiser.frames).toBe(100);
    expect(adapter.vad).toBe(0.75);
  });

  it("collects blocks of other lengths into frames: every sample back, processed, exactly one frame later", () => {
    for (const blocks of [[128], [127, 129, 64], [441], [1, 2, 300]]) {
      const denoiser = new Halver();
      const adapter = new FrameAdapter(denoiser);
      const input = ramp(48000);
      const output = runAdapter(adapter, input, blocks);
      expect(adapter.latency).toBe(480);
      // The first frame's time is silence: nothing is invented
      expect(output.subarray(0, 480).every((s) => s === 0)).toBe(true);
      for (let i = 0; i < input.length - 480; i++)
        expect(output[i + 480]).toBeCloseTo(input[i] / 2, 6);
      expect(denoiser.frames).toBe(100);
      expect(adapter.vad).toBe(0.75);
    }
  });

  it("goes over to collecting, once, when a block of another length comes", () => {
    const adapter = new FrameAdapter(new Halver());
    const input = ramp(4800);
    const output = runAdapter(adapter, input, [480, 480, 100, 380]);
    expect(adapter.latency).toBe(480);
    // Two frames as they came, then a frame of silence, then the rest a frame late
    for (let i = 0; i < 960; i++)
      expect(output[i]).toBeCloseTo(input[i] / 2, 6);
    expect(output.subarray(960, 1440).every((s) => s === 0)).toBe(true);
    for (let i = 1440; i < input.length; i++)
      expect(output[i]).toBeCloseTo(input[i - 480] / 2, 6);
  });

  it("works in place", () => {
    for (const size of [128, 480]) {
      const adapter = new FrameAdapter(new Halver());
      const signal = ramp(4800);
      const copy = signal.slice();
      for (let at = 0; at < signal.length; at += size) {
        const block = signal.subarray(at, at + size);
        adapter.process(block, block);
      }
      const delay = adapter.latency;
      for (let i = 0; i < copy.length - delay; i++)
        expect(signal[i + delay]).toBeCloseTo(copy[i] / 2, 6);
    }
  });

  it("passes the voice through as it came where the denoiser fails", () => {
    const adapter = new FrameAdapter({
      frameSize: 480,
      process: () => {
        throw new Error("broken");
      },
    });
    const input = ramp(4800);
    const output = runAdapter(adapter, input, [480]);
    for (let i = 0; i < input.length; i++)
      expect(output[i]).toBeCloseTo(input[i], 6);
    expect(adapter.vad).toBe(0);
  });

  it("keeps the output within full scale", () => {
    for (const size of [128, 480]) {
      const output = runAdapter(
        new FrameAdapter({
          frameSize: 480,
          process: (frame) => (frame.fill(40000), 1),
        }),
        ramp(1920),
        [size],
      );
      expect(Math.max(...output)).toBe(1);
    }
  });
});

describe("RNNoise (the binary shipped)", () => {
  const bytes = readFileSync(wasmPath);

  it("is the build its README names", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "b3b67c9eae8f0791aad468c708659e0850bb37b0fb9c8a8666f2d7b0b6869bc4",
    );
  });

  it("runs without Emscripten's loader and takes the noise out", () => {
    const denoiser = createRnnoise(new WebAssembly.Module(bytes));
    expect(denoiser.frameSize).toBe(480);
    const adapter = new FrameAdapter(denoiser);
    // Two seconds of white noise at -30 dBFS
    let state = 7;
    const input = new Float32Array(96000).map(() => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return (state / 2 ** 32 - 0.5) * 2 * Math.sqrt(3) * 0.0316;
    });
    const output = runAdapter(adapter, input, [480]);
    const rms = (signal: Float32Array): number =>
      Math.sqrt(signal.reduce((sum, s) => sum + s * s, 0) / signal.length);
    const reduction =
      20 * Math.log10(rms(output.subarray(48000)) / rms(input.subarray(48000)));
    expect(reduction).toBeLessThan(-15);
    expect(adapter.vad).toBeGreaterThanOrEqual(0);
    expect(adapter.vad).toBeLessThanOrEqual(1);
    denoiser.destroy();
    denoiser.destroy();
    expect(denoiser.process(new Float32Array(480))).toBe(0);
  });

  it("keeps a voice, delayed by its own 20 ms", () => {
    const denoiser = createRnnoise(new WebAssembly.Module(bytes));
    const adapter = new FrameAdapter(denoiser);
    const rate = 48000;
    const input = vowels(rate, 3);
    const output = runAdapter(adapter, input, [480]);
    // Where the two line up best: RNNoise 0.2 looks 960 samples ahead
    let best = -Infinity;
    let delay = 0;
    for (let lag = 0; lag < 2000; lag += 10) {
      let sum = 0;
      for (let i = rate; i < input.length - 2000; i++)
        sum += input[i] * output[i + lag];
      if (sum > best) [best, delay] = [sum, lag];
    }
    expect(delay).toBe(960);
    const rms = (signal: Float32Array): number =>
      Math.sqrt(signal.reduce((sum, s) => sum + s * s, 0) / signal.length);
    // Most of the voice is still there
    expect(
      rms(output.subarray(rate + 960)) / rms(input.subarray(rate, -960)),
    ).toBeGreaterThan(0.75);
    denoiser.destroy();
  });

  it("refuses a module that is not RNNoise", () => {
    // The smallest valid module: no exports at all
    const empty = new WebAssembly.Module(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
    );
    expect(() => createRnnoise(empty)).toThrow(/no export/);
  });
});
