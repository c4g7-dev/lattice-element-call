/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { defaultGateParams, type GateParams } from "./gate";
import { VoicePipeline } from "./voicePipeline";
import {
  loadRnnoise,
  VoiceProcessor,
  voiceProcessingSupported,
} from "./VoiceProcessor";
import { type FromVoiceWorker, type MeterReading } from "./voiceProtocol";

const RATE = 48000;
const FRAME = 480;

const gate = (params: Partial<GateParams>): GateParams => ({
  ...defaultGateParams,
  ...params,
});

/** Noise of a level in dBFS, the same every run. */
function noise(samples: number, db: number, seed = 3): Float32Array {
  let state = seed;
  const amplitude = Math.sqrt(3) * 10 ** (db / 20);
  return new Float32Array(samples).map(() => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return amplitude * ((state / 2 ** 32) * 2 - 1);
  });
}

function rmsDb(signal: Float32Array): number {
  let sum = 0;
  for (const s of signal) sum += s * s;
  return 20 * Math.log10(Math.sqrt(sum / signal.length) || 1e-9);
}

/** A frame as the microphone's track hands it over. */
function audioData(
  planes: Float32Array[],
  timestamp: number,
  sampleRate = RATE,
): AudioData {
  const n = planes[0].length;
  const data = new Float32Array(n * planes.length);
  planes.forEach((plane, c) => data.set(plane, c * n));
  return new AudioData({
    format: "f32-planar",
    sampleRate,
    numberOfFrames: n,
    numberOfChannels: planes.length,
    timestamp,
    data,
  });
}

function planesOf(frame: AudioData): Float32Array[] {
  return Array.from({ length: frame.numberOfChannels }, (_, c) => {
    const plane = new Float32Array(frame.numberOfFrames);
    frame.copyTo(plane, { planeIndex: c, format: "f32-planar" });
    return plane;
  });
}

/** Runs a signal through a pipeline in frames of 10 ms and gives the output back. */
function runPipeline(
  pipeline: VoicePipeline,
  input: Float32Array,
  sampleRate = RATE,
): Float32Array {
  const frame = sampleRate / 100;
  const output = new Float32Array(input.length);
  for (let at = 0; at + frame <= input.length; at += frame) {
    const inFrame = audioData([input.slice(at, at + frame)], at, sampleRate);
    const outFrame = pipeline.process(inFrame);
    output.set(planesOf(outFrame)[0], at);
    if (outFrame !== inFrame) outFrame.close();
    inFrame.close();
  }
  return output;
}

describe("the voice pipeline, on real frames", () => {
  it("passes a frame that goes through whole on as it is, and keeps the time stamps", () => {
    const pipeline = new VoicePipeline(() => {}, {
      gate: gate({ mode: "push-to-talk", transmitting: true }),
    });
    const left = noise(FRAME, -20, 1);
    const right = noise(FRAME, -20, 2);
    // The first frame fades in; then frames go through untouched
    pipeline.process(audioData([left, right], 0)).close();
    const frame = audioData([left, right], 10_000);
    expect(pipeline.process(frame)).toBe(frame);
    frame.close();
  });

  it("sends digital silence, on every channel, while closed", () => {
    const pipeline = new VoicePipeline(() => {}, {
      gate: gate({ mode: "push-to-talk", transmitting: false }),
    });
    const frame = audioData(
      [noise(FRAME, -10, 1), noise(FRAME, -10, 2)],
      20_000,
    );
    const out = pipeline.process(frame);
    expect(out).not.toBe(frame);
    expect(out.timestamp).toBe(20_000);
    expect(out.numberOfChannels).toBe(2);
    for (const plane of planesOf(out))
      expect(plane.every((s) => s === 0)).toBe(true);
    out.close();
    frame.close();
  });

  it("opens on a voice and closes after it", () => {
    const pipeline = new VoicePipeline(() => {}, {
      gate: gate({ autoThreshold: false, thresholdDb: -40 }),
    });
    const input = new Float32Array(3 * RATE);
    input.set(noise(RATE, -62), 0);
    input.set(noise(RATE, -20, 9), RATE);
    input.set(noise(RATE, -62), 2 * RATE);
    const output = runPipeline(pipeline, input);
    expect(output.subarray(0, RATE).every((s) => s === 0)).toBe(true);
    expect(rmsDb(output.subarray(RATE + FRAME, 2 * RATE))).toBeCloseTo(-20, 0);
    // Closed again after the hold and the fade
    expect(output.subarray(2 * RATE + RATE / 2).every((s) => s === 0)).toBe(
      true,
    );
  });

  it("reports the level to the meter, about 20 times a second", () => {
    const messages: FromVoiceWorker[] = [];
    const pipeline = new VoicePipeline((m) => messages.push(m), {
      gate: gate({ autoThreshold: false, thresholdDb: -40 }),
      meter: true,
    });
    runPipeline(pipeline, noise(RATE, -30));
    const readings = messages.filter(
      (m): m is MeterReading & { type: "meter" } => m.type === "meter",
    );
    expect(readings.length).toBe(20);
    const last = readings[readings.length - 1];
    expect(last.levelDb).toBeGreaterThan(-31);
    expect(last.levelDb).toBeLessThan(-25);
    expect(last.open).toBe(true);
    expect(last.thresholdDb).toBe(-40);
  });

  it("loads RNNoise from the app's own files and takes noise out with it, at a cost measured here", async () => {
    const module = await loadRnnoise();
    const messages: FromVoiceWorker[] = [];
    const open = gate({ mode: "push-to-talk", transmitting: true });
    const seconds = 4;
    const input = noise(seconds * RATE, -30);
    const plain = new VoicePipeline(() => {}, { gate: open });
    const strong = new VoicePipeline((m) => messages.push(m), {
      gate: open,
      denoise: true,
      rnnoise: module,
    });
    let started = performance.now();
    const plainOut = runPipeline(plain, input);
    const plainMs = performance.now() - started;
    started = performance.now();
    const strongOut = runPipeline(strong, input);
    const strongMs = performance.now() - started;
    expect(messages).toContainEqual({ type: "denoise", on: true });
    expect(strong.isDenoising).toBe(true);
    const before = rmsDb(input.subarray(RATE));
    expect(rmsDb(strongOut.subarray(RATE)) - before).toBeLessThan(-15);
    expect(rmsDb(plainOut.subarray(RATE))).toBeCloseTo(before, 1);
    const share = (strongMs - plainMs) / (seconds * 1000);
    // eslint-disable-next-line no-console
    console.log(
      `[voice] ${seconds} s of frames: gate ${plainMs.toFixed(0)} ms, with RNNoise ${strongMs.toFixed(0)} ms: RNNoise ≈ ${(share * 100).toFixed(1)} % of a core`,
    );
    expect(share).toBeLessThan(0.5);
    strong.destroy();
  });

  it("refuses RNNoise at another rate than 48 kHz, says why, and goes on without it", async () => {
    const module = await loadRnnoise();
    const messages: FromVoiceWorker[] = [];
    const pipeline = new VoicePipeline((m) => messages.push(m), {
      gate: gate({ mode: "push-to-talk", transmitting: true }),
      denoise: true,
      rnnoise: module,
    });
    const input = noise(44100, -30);
    const output = runPipeline(pipeline, input, 44100);
    expect(messages.filter((m) => m.type === "denoise")).toEqual([
      {
        type: "denoise",
        on: false,
        error: "The microphone runs at 44100 Hz, RNNoise needs 48000 Hz",
      },
    ]);
    expect(rmsDb(output.subarray(4410))).toBeCloseTo(rmsDb(input), 1);
  });
});

describe("VoiceProcessor, on real tracks", () => {
  let context: AudioContext | undefined;
  let processor: VoiceProcessor | undefined;
  const readers: ReadableStreamDefaultReader<AudioData>[] = [];

  // An audio context starts only after the user did something on the page
  beforeAll(async () => {
    await userEvent.click(document.body);
  });
  afterEach(async () => {
    for (const reader of readers.splice(0))
      await reader.cancel().catch(() => undefined);
    await processor?.destroy();
    processor = undefined;
    await context?.close();
    context = undefined;
  });

  /** A microphone that hums at -20 dBFS, at 48 kHz; or that clicks five times a second. */
  function fakeMicrophone(kind: "hum" | "clicks" = "hum"): MediaStreamTrack {
    context ??= new AudioContext({ sampleRate: RATE });
    const destination = context.createMediaStreamDestination();
    if (kind === "hum") {
      const oscillator = context.createOscillator();
      const level = context.createGain();
      level.gain.value = 0.14;
      oscillator.connect(level).connect(destination);
      oscillator.start();
    } else {
      const buffer = context.createBuffer(1, RATE / 5, RATE);
      buffer.getChannelData(0).fill(0.8, 0, 48);
      const clicks = context.createBufferSource();
      clicks.buffer = buffer;
      clicks.loop = true;
      clicks.connect(destination);
      clicks.start();
    }
    return destination.stream.getAudioTracks()[0];
  }

  interface Seen {
    /** When the frame arrived, by the page's clock */
    at: number;
    db: number;
    peak: number;
  }

  /** The frames of a track, in the order they arrive: when, and how loud. */
  function watch(track: MediaStreamTrack): Seen[] {
    const seen: Seen[] = [];
    const Processor = (
      globalThis as unknown as {
        MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => {
          readable: ReadableStream<AudioData>;
        };
      }
    ).MediaStreamTrackProcessor;
    const reader = new Processor({ track }).readable.getReader();
    readers.push(reader);
    void (async (): Promise<void> => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({
          value: undefined,
          done: true,
        }));
        if (done || !value) return;
        const plane = planesOf(value)[0];
        seen.push({
          at: performance.now(),
          db: rmsDb(plane),
          peak: plane.reduce((max, s) => Math.max(max, Math.abs(s)), 0),
        });
        value.close();
      }
    })();
    return seen;
  }

  it("is supported in Chromium", () => {
    expect(voiceProcessingSupported()).toBe(true);
  });

  it("sends the microphone as soon as it comes, and follows a new capture", async () => {
    processor = new VoiceProcessor({
      gate: () => gate({ autoThreshold: false, thresholdDb: -100 }),
      strong: () => false,
      meter: () => false,
    });
    const microphone = fakeMicrophone("clicks");
    const input = watch(microphone.clone());
    const output = await processor.init(microphone);
    expect(output.kind).toBe("audio");
    expect(output.readyState).toBe("live");
    const sent = watch(output);
    await new Promise((resolve) => setTimeout(resolve, 2500));

    // Each click as it was captured, and as it is sent
    const clicksIn = input.filter(({ peak }) => peak > 0.5);
    const clicksOut = sent.filter(({ peak }) => peak > 0.5);
    const lags: number[] = [];
    for (const click of clicksIn) {
      const out = clicksOut.find(
        ({ at }) => at >= click.at - 1 && at < click.at + 100,
      );
      if (out) lags.push(out.at - click.at);
    }
    expect(lags.length).toBeGreaterThanOrEqual(8);
    lags.sort((a, b) => a - b);
    const median = lags[Math.floor(lags.length / 2)];
    // eslint-disable-next-line no-console
    console.log(
      `[voice] ${lags.length} clicks: sent ${median.toFixed(2)} ms after they were captured (median), at most ${lags[lags.length - 1].toFixed(2)} ms`,
    );
    expect(median).toBeLessThan(3);

    // Another device: the same track goes on, with the new microphone
    expect(await processor.restart(fakeMicrophone("hum"))).toBe(output);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sent.slice(-10).every(({ db }) => db > -24 && db < -16)).toBe(true);
    await processor.destroy();
    expect(output.readyState).toBe("ended");
    expect(processor.running).toBe(false);
    // And it can be started again, as LiveKit does after stopping a track
    const again = await processor.init(fakeMicrophone());
    expect(again.readyState).toBe("live");
  });

  it("sends silence while push to talk is not held, and the voice while it is", async () => {
    let params = gate({ mode: "push-to-talk", transmitting: false });
    processor = new VoiceProcessor({
      gate: () => params,
      strong: () => false,
      meter: () => false,
    });
    const sent = watch(await processor.init(fakeMicrophone()));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const closed = sent.slice(-10);
    expect(closed.length).toBe(10);
    expect(closed.every(({ db }) => db < -150)).toBe(true);
    params = { ...params, transmitting: true };
    processor.setGate({ transmitting: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sent.slice(-10).every(({ db }) => db > -24)).toBe(true);
  });

  it("runs RNNoise where Strong is chosen, and reports the meter", async () => {
    const readings: MeterReading[] = [];
    let denoise: { on: boolean; error?: string } | undefined;
    processor = new VoiceProcessor({
      gate: () => gate({ autoThreshold: false, thresholdDb: -100 }),
      strong: () => true,
      meter: () => true,
      onMeter: (reading) => readings.push(reading),
      onDenoise: (state) => (denoise = state),
    });
    await processor.init(fakeMicrophone());
    await expect.poll(() => denoise).toEqual({ on: true, error: undefined });
    await expect.poll(() => readings.length).toBeGreaterThan(5);
    processor.setStrong(false);
    await expect.poll(() => denoise).toEqual({ on: false, error: undefined });
  });

  it("is stopped cleanly while it still starts", async () => {
    processor = new VoiceProcessor({
      gate: () => defaultGateParams,
      strong: () => true,
      meter: () => false,
    });
    const starting = processor.init(fakeMicrophone());
    await processor.destroy();
    await expect(starting).rejects.toThrow(/stopped/);
    expect(processor.running).toBe(false);
  });
});
