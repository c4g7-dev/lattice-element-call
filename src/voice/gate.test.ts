/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  AUTO_MAX_THRESHOLD_DB,
  AUTO_MIN_THRESHOLD_DB,
  autoThresholdDb,
  clampThresholdDb,
  ATTACK_MS,
  HOLD_MS,
  RELEASE_MS,
  toDb,
  VoiceGate,
} from "./gate";

const RATE = 48000;
/** What the microphone's track hands over at a time: 10 ms. */
const BLOCK = 480;

/** A sine at a level in dBFS (of its RMS). */
function tone(samples: number, db: number, frequency = 220): Float32Array {
  const amplitude = Math.SQRT2 * 10 ** (db / 20);
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++)
    out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / RATE);
  return out;
}

/** Noise of a level in dBFS, the same every run. */
function noise(samples: number, db: number, seed = 1): Float32Array {
  let state = seed;
  const amplitude = Math.sqrt(3) * 10 ** (db / 20);
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out[i] = amplitude * ((state / 2 ** 32) * 2 - 1);
  }
  return out;
}

function concat(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Runs a signal through the gate in frames, as the voice worker does. */
function run(
  gate: VoiceGate,
  input: Float32Array,
  vad?: (block: number) => number | undefined,
): Float32Array {
  const output = new Float32Array(input.length);
  for (let at = 0, block = 0; at < input.length; at += BLOCK, block++) {
    const end = Math.min(input.length, at + BLOCK);
    gate.process(
      input.subarray(at, end),
      output.subarray(at, end),
      vad?.(block),
    );
  }
  return output;
}

function rmsDb(signal: Float32Array, from = 0, to = signal.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += signal[i] * signal[i];
  return toDb(Math.sqrt(sum / Math.max(1, to - from)));
}

const ms = (value: number): number => Math.round((value / 1000) * RATE);

describe("VoiceGate", () => {
  it("sends digital silence while closed", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -30 });
    const output = run(gate, noise(ms(500), -50));
    expect(output.every((sample) => sample === 0)).toBe(true);
    expect(gate.open).toBe(false);
  });

  it("opens on a voice above the threshold, and passes it unchanged once open, without a delay", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    const input = concat(new Float32Array(ms(100)), tone(ms(300), -20));
    const output = run(gate, input);
    const onset = ms(100);
    // From the end of the attack on, the output is the input, sample for sample
    for (let i = onset + ms(ATTACK_MS); i < input.length; i++)
      expect(output[i]).toBe(input[i]);
  });

  it("does not cut the start of a word: the frame it starts in opens from its start", () => {
    for (const into of [200, 400]) {
      const gate = new VoiceGate(RATE);
      gate.setParams({ autoThreshold: false, thresholdDb: -40 });
      // A word that starts inside a frame, late in it the second time
      const onset = ms(100) + into;
      const input = concat(new Float32Array(onset), tone(ms(200), -20));
      const output = run(gate, input);
      for (let i = onset; i < input.length; i++)
        expect(output[i]).toBe(input[i]);
    }
  });

  it("holds open over the pause after a word, then fades out without a click", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    const word = ms(300);
    const input = concat(tone(word, -20), tone(ms(1000), -70));
    const output = run(gate, input);
    // Still open shortly after the word: the end of it and a short pause
    expect(rmsDb(output, word, word + ms(HOLD_MS - 20))).toBeGreaterThan(-75);
    // Closed for good after the hold (counted in whole frames) and the fade
    const closed = word + ms(HOLD_MS + 10 + RELEASE_MS);
    expect(output.subarray(closed).every((sample) => sample === 0)).toBe(true);
    // The fade: no sample-to-sample jump larger than the tone itself makes
    let largest = 0;
    for (let i = 1; i < output.length; i++)
      largest = Math.max(largest, Math.abs(output[i] - output[i - 1]));
    expect(largest).toBeLessThan(0.02);
  });

  it("stays closed below the threshold", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    const output = run(gate, tone(ms(500), -55));
    expect(output.every((sample) => sample === 0)).toBe(true);
  });

  it("is open throughout at the lowest threshold", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -100 });
    const input = noise(ms(500), -80);
    const output = run(gate, input);
    expect(rmsDb(output, ms(50))).toBeCloseTo(rmsDb(input, ms(50)), 0);
  });

  describe("push to talk", () => {
    it("sends nothing while the key is not held, however loud", () => {
      const gate = new VoiceGate(RATE);
      gate.setParams({ mode: "push-to-talk", transmitting: false });
      const output = run(gate, tone(ms(300), -6));
      expect(output.every((sample) => sample === 0)).toBe(true);
    });

    it("sends everything while it is held, however quiet", () => {
      const gate = new VoiceGate(RATE);
      gate.setParams({ mode: "push-to-talk", transmitting: true });
      const input = tone(ms(300), -70);
      const output = run(gate, input);
      for (let i = ms(ATTACK_MS); i < input.length; i++)
        expect(output[i]).toBe(input[i]);
    });

    it("closes on the release (the delay is the key's), without a hold", () => {
      const gate = new VoiceGate(RATE);
      gate.setParams({ mode: "push-to-talk", transmitting: true });
      run(gate, tone(ms(200), -20));
      gate.setParams({ transmitting: false });
      const output = run(gate, tone(ms(200), -20));
      expect(
        output.subarray(ms(RELEASE_MS + 10)).every((sample) => sample === 0),
      ).toBe(true);
    });
  });

  describe("automatic threshold", () => {
    it("learns the room's noise and stays closed on it", () => {
      const gate = new VoiceGate(RATE);
      const output = run(gate, noise(ms(3000), -58));
      expect(gate.noiseFloorDb).toBeGreaterThan(-63);
      expect(gate.noiseFloorDb).toBeLessThan(-53);
      expect(gate.thresholdDb).toBeCloseTo(autoThresholdDb(gate.noiseFloorDb));
      // Nothing of the noise after the first moments
      expect(output.subarray(ms(1000)).every((sample) => sample === 0)).toBe(
        true,
      );
    });

    it("opens on a voice over the noise", () => {
      const gate = new VoiceGate(RATE);
      const room = noise(ms(2000), -58);
      const voice = tone(ms(400), -24);
      const noisyVoice = voice.map((sample, i) => sample + room[i]);
      const output = run(gate, concat(room, noisyVoice));
      expect(
        rmsDb(output, room.length + ms(20), room.length + ms(380)),
      ).toBeGreaterThan(-26);
    });

    it("follows the voice detection of noise suppression, where there is one", () => {
      const notVoice = new VoiceGate(RATE);
      const voice = new VoiceGate(RATE);
      const input = concat(new Float32Array(ms(1000)), tone(ms(300), -20));
      expect(
        run(notVoice, input, () => 0.05).every((sample) => sample === 0),
      ).toBe(true);
      expect(
        rmsDb(
          run(voice, input, () => 0.9),
          ms(1050),
        ),
      ).toBeGreaterThan(-30);
    });

    it("leaves the voice detection out where the threshold is set by hand", () => {
      const gate = new VoiceGate(RATE);
      gate.setParams({ autoThreshold: false, thresholdDb: -40 });
      const output = run(gate, tone(ms(300), -20), () => 0);
      expect(rmsDb(output, ms(50))).toBeGreaterThan(-25);
    });

    it("does not learn a floor from a muted microphone's silence", () => {
      const gate = new VoiceGate(RATE);
      run(gate, noise(ms(2000), -55));
      const floor = gate.noiseFloorDb;
      run(gate, new Float32Array(ms(3000)));
      expect(gate.noiseFloorDb).toBeCloseTo(floor, 5);
    });

    it("stays within its bounds whatever the noise", () => {
      expect(autoThresholdDb(-120)).toBe(AUTO_MIN_THRESHOLD_DB);
      expect(autoThresholdDb(-10)).toBe(AUTO_MAX_THRESHOLD_DB);
      expect(autoThresholdDb(-60)).toBe(-46);
    });
  });

  it("reports the loudest moment to the meter, and whether it went through", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    run(gate, tone(ms(100), -20));
    const reading = gate.takeMeter();
    expect(reading.levelDb).toBeGreaterThan(-21);
    expect(reading.levelDb).toBeLessThan(-19);
    expect(reading.open).toBe(true);
    expect(reading.thresholdDb).toBe(-40);
    // Starts over with every reading
    run(gate, new Float32Array(ms(500)));
    const after = gate.takeMeter();
    expect(after.open).toBe(true); // still the hold and fade at first
    run(gate, new Float32Array(ms(500)));
    expect(gate.takeMeter()).toMatchObject({ open: false });
  });

  it("says when a frame went through whole or not at all, so that it can be passed on as it is", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    const quiet = new Float32Array(BLOCK);
    const loud = tone(BLOCK, -20);
    expect(gate.decide(quiet).outcome).toBe("closed");
    expect(gate.decide(loud).outcome).toBe("fading");
    expect(gate.decide(loud).outcome).toBe("open");
    gate.setParams({ mode: "push-to-talk", transmitting: false });
    expect(gate.decide(loud).outcome).toBe("fading");
    for (let i = 0; i < 5; i++) gate.decide(loud);
    expect(gate.decide(loud).outcome).toBe("closed");
  });

  it("takes frames of any length, as other sample rates have", () => {
    const gate = new VoiceGate(44100);
    gate.setParams({ autoThreshold: false, thresholdDb: -40 });
    const input = tone(441 * 20, -20);
    const output = new Float32Array(input.length);
    for (let at = 0; at < input.length; at += 441)
      gate.process(input.subarray(at, at + 441), output.subarray(at, at + 441));
    for (let i = 441; i < input.length; i++) expect(output[i]).toBe(input[i]);
  });

  it("works in place", () => {
    const gate = new VoiceGate(RATE);
    gate.setParams({ mode: "push-to-talk", transmitting: true });
    const signal = tone(ms(50), -20);
    const copy = signal.slice();
    for (let at = 0; at < signal.length; at += BLOCK) {
      const block = signal.subarray(at, at + BLOCK);
      gate.process(block, block);
    }
    for (let i = ms(ATTACK_MS); i < copy.length; i++)
      expect(signal[i]).toBe(copy[i]);
  });
});

describe("thresholds", () => {
  it("are kept within -100 and 0 dB", () => {
    expect(clampThresholdDb(-150)).toBe(-100);
    expect(clampThresholdDb(12)).toBe(0);
    expect(clampThresholdDb(Number.NaN)).toBe(-50);
    expect(clampThresholdDb(-42)).toBe(-42);
  });

  it("measure in dBFS", () => {
    expect(toDb(1)).toBe(0);
    expect(toDb(0.1)).toBeCloseTo(-20);
    expect(toDb(0)).toBe(-120);
  });
});
