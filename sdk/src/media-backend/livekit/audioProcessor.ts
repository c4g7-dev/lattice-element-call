/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type AudioProcessorOptions,
  type LocalAudioTrack,
  type Track,
  type TrackProcessor,
} from "livekit-client";

import {
  type AudioCaptureSettings,
  type AudioProcessor,
} from "../../media-api";
import { inTurn } from "../../utils/processorTurns";

export interface LivekitAudioProcessor extends TrackProcessor<
  Track.Kind.Audio,
  AudioProcessorOptions
> {
  /** The processor this adapts, so that setting the same one again is a no-op. */
  source: AudioProcessor;
}

/**
 * An `AudioProcessor` as a livekit-client processor. LiveKit hands an audio
 * processor its own audio context, and moves it to another one (with a
 * `restart`) when the room's changes; the processor here keeps a context of
 * its own, at the rate it needs, and only follows the track. As with video,
 * LiveKit reads the processed track off the processor, and every step takes
 * its turn on the processor.
 */
export function toLivekitAudioProcessor(
  processor: AudioProcessor,
): LivekitAudioProcessor {
  let built = false;
  const adapter: LivekitAudioProcessor = {
    name: processor.name,
    source: processor,
    init: async (opts) =>
      inTurn(processor, async () => {
        adapter.processedTrack = await processor.init(opts.track);
        built = true;
      }),
    restart: async (opts) =>
      inTurn(processor, async () => {
        adapter.processedTrack = built
          ? await processor.restart(opts.track)
          : await processor.init(opts.track);
        built = true;
      }),
    destroy: async () =>
      inTurn(processor, async () => {
        if (built) await processor.destroy();
        built = false;
      }),
  };
  return adapter;
}

let fallbackContext: AudioContext | undefined;

/**
 * Sets a processor on a microphone track. LiveKit refuses one on a track
 * without an audio context, which a track has from the room once it is
 * published; one that has none yet is given a context to carry, which the
 * processor does not use and the room replaces when it publishes the track.
 */
export async function setAudioProcessor(
  track: LocalAudioTrack,
  processor: AudioProcessor | undefined,
): Promise<void> {
  const current = track.getProcessor() as LivekitAudioProcessor | undefined;
  if (processor === current?.source) return;
  if (!processor) {
    if (current) await track.stopProcessor();
    return;
  }
  if (track.mediaStreamTrack.readyState === "ended" && !track.isMuted) return;
  // Protected in LiveKit's types; read only to know whether one is there
  const { audioContext } = track as unknown as { audioContext?: AudioContext };
  if (!audioContext && typeof AudioContext !== "undefined") {
    if (fallbackContext === undefined || fallbackContext.state === "closed")
      fallbackContext = new AudioContext();
    await track.setAudioContext(fallbackContext);
  }
  await track.setProcessor(toLivekitAudioProcessor(processor));
}

/**
 * Captures again with other settings (noise suppression, echo cancellation,
 * gain control) on the device in use, where they differ from those it has.
 * A capture's processing cannot be changed on the running track in Chromium,
 * so the track is restarted; a processor follows it onto the new one.
 */
export async function setAudioCapture(
  track: LocalAudioTrack,
  capture: AudioCaptureSettings,
): Promise<void> {
  const settings = track.getSourceTrackSettings();
  // Only what the browser reports, and reports otherwise: one that does not
  // say would otherwise have the microphone restarted every time
  const wanted = Object.entries(capture).filter(([key, value]) => {
    const current = settings[key as keyof MediaTrackSettings];
    return value !== undefined && current !== undefined && current !== value;
  });
  if (wanted.length === 0 || track.mediaStreamTrack.readyState === "ended")
    return;
  const deviceId = await track.getDeviceId(false);
  await track.restartTrack({
    ...capture,
    ...(deviceId !== undefined && { deviceId: { exact: deviceId } }),
  });
}
