/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type GateParams } from "./gate";

/** From the page to the voice worker. */
export type ToVoiceWorker =
  /**
   * Where the processed frames go (the generator's writable side), and how
   * to start. Sent once, first.
   */
  | {
      type: "init";
      writable: WritableStream<AudioData>;
      gate: GateParams;
      meter: boolean;
      /** Whether Strong noise suppression is wanted from the start. */
      denoise: boolean;
      /** RNNoise, compiled, where it is wanted from the start. */
      rnnoise?: WebAssembly.Module;
    }
  /** The microphone's frames: a new capture replaces the one before. */
  | { type: "source"; readable: ReadableStream<AudioData> }
  | { type: "gate"; params: Partial<GateParams> }
  /** Strong noise suppression on (with the module, the first time) or off. */
  | { type: "denoise"; on: boolean; rnnoise?: WebAssembly.Module }
  /** Whether to send the level meter's readings. */
  | { type: "meter"; on: boolean }
  /** Stops reading and lets the generator go. */
  | { type: "stop" };

/** How the microphone is, as the level meter shows it. */
export interface MeterReading {
  /** The loudest moment since the last reading, in dBFS. */
  levelDb: number;
  /** Whether the voice went through in that time. */
  open: boolean;
  /** The threshold in force, in dBFS. */
  thresholdDb: number;
  /** The room's noise as the automatic threshold sees it, in dBFS. */
  noiseFloorDb: number;
}

/** From the voice worker to the page. */
export type FromVoiceWorker =
  | ({ type: "meter" } & MeterReading)
  /** Whether RNNoise runs, and why not where it was asked for and does not. */
  | { type: "denoise"; on: boolean; error?: string }
  /**
   * Frames could not be processed (and went out as they came, or as silence
   * in push to talk), or could not be sent at all.
   */
  | { type: "error"; message: string }
  /** It let go of the frames it held, after `stop`: it can be terminated. */
  | { type: "stopped" };

/** How often the level meter is read: about 20 times a second. */
export const METER_INTERVAL_MS = 50;
