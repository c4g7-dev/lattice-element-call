/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type AudioProcessor } from "@element-hq/matrixrtc-sdk";
import { type Logger, logger as rootLogger } from "matrix-js-sdk/lib/logger";

import VoiceWorker from "./voiceWorker?worker";
import rnnoiseUrl from "./rnnoise/rnnoise.wasm?url&no-inline";
import { type GateParams } from "./gate";
import {
  type FromVoiceWorker,
  type MeterReading,
  type ToVoiceWorker,
} from "./voiceProtocol";

/** Made when first logged to, after the rageshake logger is set up. */
const logger = (): Logger => rootLogger.getChild("[VoiceProcessor]");

/** The name the processor goes by on the track. */
export const VOICE_PROCESSOR_NAME = "lattice-voice";

// Chromium's breakout box: not in TypeScript's DOM library
interface TrackProcessor {
  readable: ReadableStream<AudioData>;
}
interface TrackGenerator extends MediaStreamTrack {
  writable: WritableStream<AudioData>;
}
interface BreakoutBox {
  MediaStreamTrackProcessor?: new (init: {
    track: MediaStreamTrack;
  }) => TrackProcessor;
  MediaStreamTrackGenerator?: new (init: { kind: "audio" }) => TrackGenerator;
}
const breakoutBox = globalThis as unknown as BreakoutBox;

/**
 * Whether this browser can run the voice processor: Chromium's breakout box
 * (MediaStreamTrackProcessor and MediaStreamTrackGenerator for audio) and a
 * worker to run it in. Lattice runs in Chromium; elsewhere the microphone is
 * sent as it is captured, and the settings say so.
 */
export function voiceProcessingSupported(): boolean {
  return (
    typeof breakoutBox.MediaStreamTrackProcessor === "function" &&
    typeof breakoutBox.MediaStreamTrackGenerator === "function" &&
    typeof Worker === "function" &&
    typeof AudioData === "function"
  );
}

let rnnoise: Promise<WebAssembly.Module> | undefined;

/**
 * RNNoise, fetched from the app's own files and compiled, once. It is only
 * fetched where noise suppression is set to *Strong*.
 */
export async function loadRnnoise(): Promise<WebAssembly.Module> {
  if (rnnoise === undefined) {
    const loading = (async (): Promise<WebAssembly.Module> => {
      const response = await fetch(rnnoiseUrl);
      if (!response.ok)
        throw new Error(`RNNoise could not be loaded: HTTP ${response.status}`);
      // Not compileStreaming: that needs the server to say application/wasm,
      // which the desktop app's own scheme need not
      return WebAssembly.compile(await response.arrayBuffer());
    })();
    rnnoise = loading;
    loading.catch(() => {
      if (rnnoise === loading) rnnoise = undefined;
    });
  }
  return rnnoise;
}

/** What the processor asks of whoever runs it. */
export interface VoiceProcessorHooks {
  /** How the gate is set now. */
  gate(): GateParams;
  /** Whether noise suppression is *Strong* now. */
  strong(): boolean;
  /** Whether the level meter is wanted now. */
  meter(): boolean;
  onMeter?(reading: MeterReading): void;
  /** Whether RNNoise runs, and why not where it was asked for and does not. */
  onDenoise?(state: { on: boolean; error?: string }): void;
}

interface Graph {
  worker: Worker;
  output: TrackGenerator;
  /** Whether RNNoise was handed to the worker. */
  rnnoiseSent: boolean;
}

/**
 * The microphone through the voice worker: the captured track's frames are
 * read with Chromium's breakout box, go through RNNoise (where noise
 * suppression is *Strong*) and the gate in a worker, and are written into a
 * track of their own, which is what is sent. Each 10 ms frame is passed on as
 * soon as it is processed: no audio context, whose clock the voice would have
 * to wait for (20 ms in Chromium), and no buffering, so the voice is delayed
 * only by RNNoise's own 20 ms where it runs, and not at all otherwise.
 *
 * LiveKit calls `init` with the microphone's track, `restart` when it
 * captures anew (another device, the microphone opened again) and `destroy`
 * when the track stops; it can be initialised again after that. The track
 * sent stays the same across restarts.
 */
export class VoiceProcessor implements AudioProcessor {
  public readonly name = VOICE_PROCESSOR_NAME;
  private graph?: Graph;
  /** Counts the inits and destroys: an init that another one or a destroy overtook gives up. */
  private generation = 0;

  public constructor(private readonly hooks: VoiceProcessorHooks) {}

  /** Whether the processor runs now. */
  public get running(): boolean {
    return this.graph !== undefined;
  }

  public async init(track: MediaStreamTrack): Promise<MediaStreamTrack> {
    const generation = ++this.generation;
    void this.teardown();
    // RNNoise is compiled ahead where it is wanted, so that the first sound
    // sent is already denoised
    let module: WebAssembly.Module | undefined;
    if (this.hooks.strong())
      module = await loadRnnoise().catch((e: unknown) => {
        logger().error("RNNoise could not be loaded", e);
        this.hooks.onDenoise?.({ on: false, error: describe(e) });
        return undefined;
      });
    if (generation !== this.generation)
      throw new Error("The voice processor was stopped while it started");
    this.graph = this.build(module);
    this.connect(track);
    return this.graph.output;
  }

  public async restart(track: MediaStreamTrack): Promise<MediaStreamTrack> {
    if (this.graph === undefined) return this.init(track);
    this.connect(track);
    return this.graph.output;
  }

  public async destroy(): Promise<void> {
    this.generation++;
    await this.teardown();
  }

  /** Sets the gate: the mode, the threshold, whether push to talk is held. */
  public setGate(params: Partial<GateParams>): void {
    this.post({ type: "gate", params });
  }

  /** Strong noise suppression on or off. */
  public setStrong(on: boolean): void {
    const graph = this.graph;
    if (graph === undefined) return;
    if (!on || graph.rnnoiseSent) {
      this.post({ type: "denoise", on });
      return;
    }
    loadRnnoise().then(
      (module) => {
        if (this.graph !== graph || !this.hooks.strong()) return;
        graph.rnnoiseSent = true;
        this.post({ type: "denoise", on: true, rnnoise: module });
      },
      (e: unknown) => {
        logger().error("RNNoise could not be loaded", e);
        this.hooks.onDenoise?.({ on: false, error: describe(e) });
      },
    );
  }

  /** Whether the level meter's readings are sent. */
  public setMeter(on: boolean): void {
    this.post({ type: "meter", on });
  }

  private post(message: ToVoiceWorker, transfer: Transferable[] = []): void {
    this.graph?.worker.postMessage(message, transfer);
  }

  private connect(track: MediaStreamTrack): void {
    const Processor = breakoutBox.MediaStreamTrackProcessor;
    if (this.graph === undefined || Processor === undefined) return;
    const { readable } = new Processor({ track });
    this.post({ type: "source", readable }, [
      readable as unknown as Transferable,
    ]);
  }

  private build(module: WebAssembly.Module | undefined): Graph {
    const Generator = breakoutBox.MediaStreamTrackGenerator;
    if (Generator === undefined || !voiceProcessingSupported())
      throw new Error("This browser cannot process the microphone");
    const worker = new VoiceWorker();
    const output = new Generator({ kind: "audio" });
    worker.onmessage = (event: MessageEvent<FromVoiceWorker>): void => {
      const message = event.data;
      if (message.type === "meter") this.hooks.onMeter?.(message);
      else if (message.type === "denoise")
        this.hooks.onDenoise?.({ on: message.on, error: message.error });
      else if (message.type === "error")
        logger().error("The voice worker:", message.message);
    };
    worker.onerror = (event): void => {
      logger().error("The voice worker failed", event.message);
    };
    const init: ToVoiceWorker = {
      type: "init",
      writable: output.writable,
      gate: this.hooks.gate(),
      meter: this.hooks.meter(),
      denoise: this.hooks.strong(),
      rnnoise: module,
    };
    worker.postMessage(init, [output.writable as unknown as Transferable]);
    return { worker, output, rnnoiseSent: module !== undefined };
  }

  /**
   * Stops the output at once, then lets the worker let go of the frames it
   * holds (200 ms at most) before it is terminated.
   */
  private async teardown(): Promise<void> {
    const graph = this.graph;
    this.graph = undefined;
    if (graph === undefined) return;
    graph.output.stop();
    const { worker } = graph;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 200);
      worker.onmessage = (event: MessageEvent<FromVoiceWorker>): void => {
        if (event.data.type !== "stopped") return;
        clearTimeout(timer);
        resolve();
      };
      worker.postMessage({ type: "stop" } satisfies ToVoiceWorker);
    });
    worker.onmessage = null;
    worker.terminate();
  }
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
