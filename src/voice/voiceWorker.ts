/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The voice worker: reads the microphone's frames (a MediaStreamTrackProcessor's
 * readable side), puts each through the voice pipeline and writes it to the
 * track that is sent (a MediaStreamTrackGenerator's writable side). Frames
 * are handled one by one as they arrive, off the page's thread, so that
 * nothing the page does holds the voice up. See `VoiceProcessor.ts`.
 */

import { VoicePipeline } from "./voicePipeline";
import { type FromVoiceWorker, type ToVoiceWorker } from "./voiceProtocol";

/** Frames waiting to be taken by the track beyond this many are dropped: it does not take them. */
const MAX_QUEUED = 10;

interface WorkerScope {
  onmessage: ((event: MessageEvent<ToVoiceWorker>) => void) | null;
  postMessage(message: FromVoiceWorker): void;
}
const worker = self as unknown as WorkerScope;

let pipeline: VoicePipeline | undefined;
let writer: WritableStreamDefaultWriter<AudioData> | undefined;
let reader: ReadableStreamDefaultReader<AudioData> | undefined;
let reported = false;

function post(message: FromVoiceWorker): void {
  worker.postMessage(message);
}

/** Says once that something went wrong with the frames; it is logged on the page. */
function reportOnce(e: unknown): void {
  if (reported) return;
  reported = true;
  post({ type: "error", message: e instanceof Error ? e.message : String(e) });
}

async function pump(readable: ReadableStream<AudioData>): Promise<void> {
  const previous = reader;
  const mine = readable.getReader();
  reader = mine;
  previous?.cancel().catch(() => undefined);
  for (;;) {
    let result: ReadableStreamReadResult<AudioData>;
    try {
      result = await mine.read();
    } catch {
      return;
    }
    if (result.done) return;
    const frame = result.value;
    if (reader !== mine || pipeline === undefined || writer === undefined) {
      frame.close();
      return;
    }
    let out: AudioData | undefined;
    try {
      out = pipeline.process(frame);
    } catch (e) {
      reportOnce(e);
      try {
        out = pipeline.fallback(frame);
      } catch {
        out = undefined;
      }
    }
    if (out !== frame) frame.close();
    if (out === undefined) continue;
    if ((writer.desiredSize ?? 0) < -MAX_QUEUED) {
      out.close();
      continue;
    }
    writer.write(out).catch(reportOnce);
  }
}

async function stop(): Promise<void> {
  const r = reader;
  const w = writer;
  reader = undefined;
  writer = undefined;
  pipeline?.destroy();
  pipeline = undefined;
  await Promise.allSettled([r?.cancel(), w?.close()]);
  post({ type: "stopped" });
}

worker.onmessage = (event: MessageEvent<ToVoiceWorker>): void => {
  const message = event.data;
  switch (message.type) {
    case "init":
      writer = message.writable.getWriter();
      pipeline = new VoicePipeline(post, message);
      break;
    case "source":
      void pump(message.readable);
      break;
    case "gate":
      pipeline?.setGate(message.params);
      break;
    case "denoise":
      pipeline?.setDenoise(message.on, message.rnnoise);
      break;
    case "meter":
      pipeline?.setMeter(message.on);
      break;
    case "stop":
      void stop();
      break;
  }
};
