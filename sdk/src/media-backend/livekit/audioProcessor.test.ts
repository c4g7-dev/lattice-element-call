/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type AudioProcessorOptions,
  type LocalAudioTrack,
  Track,
} from "livekit-client";
import { describe, expect, it, vi } from "vitest";

import { type AudioProcessor } from "../../media-api";
import {
  type LivekitAudioProcessor,
  setAudioCapture,
  setAudioProcessor,
  toLivekitAudioProcessor,
} from "./audioProcessor";

const captured = { id: "captured", readyState: "live" } as MediaStreamTrack;
const processed = { id: "processed" } as MediaStreamTrack;
const options = {
  kind: Track.Kind.Audio,
  track: captured,
  audioContext: {} as AudioContext,
} as AudioProcessorOptions;

function fakeProcessor(): AudioProcessor {
  return {
    name: "voice",
    init: vi.fn().mockResolvedValue(processed),
    restart: vi.fn().mockResolvedValue(processed),
    destroy: vi.fn().mockResolvedValue(undefined),
  };
}

describe("toLivekitAudioProcessor", () => {
  it("builds on the track LiveKit gives it, and leaves the processed one where LiveKit reads it", async () => {
    const processor = fakeProcessor();
    const adapter = toLivekitAudioProcessor(processor);
    expect(adapter.source).toBe(processor);
    await adapter.init(options);
    expect(processor.init).toHaveBeenCalledWith(captured);
    expect(adapter.processedTrack).toBe(processed);
    await adapter.restart(options);
    expect(processor.restart).toHaveBeenCalledWith(captured);
    await adapter.destroy();
    expect(processor.destroy).toHaveBeenCalledTimes(1);
    // Only what was built is torn down
    await adapter.destroy();
    expect(processor.destroy).toHaveBeenCalledTimes(1);
  });

  it("builds on a restart that comes before any init", async () => {
    const processor = fakeProcessor();
    await toLivekitAudioProcessor(processor).restart(options);
    expect(processor.init).toHaveBeenCalledWith(captured);
    expect(processor.restart).not.toHaveBeenCalled();
  });
});

/** As much of a LiveKit microphone track as the helpers use. */
function fakeTrack(
  init: {
    audioContext?: AudioContext;
    processor?: LivekitAudioProcessor;
    settings?: MediaTrackSettings;
    deviceId?: string;
  } = {},
): LocalAudioTrack & { audioContext?: AudioContext } {
  let processor = init.processor;
  return {
    audioContext: init.audioContext,
    isMuted: false,
    mediaStreamTrack: captured,
    getProcessor: () => processor,
    // Awaited where they are called: a value is as good as a promise there
    setProcessor: vi.fn((p: LivekitAudioProcessor) => {
      processor = p;
    }),
    stopProcessor: vi.fn(() => {
      processor = undefined;
    }),
    setAudioContext: vi.fn(),
    getSourceTrackSettings: () => init.settings ?? {},
    getDeviceId: vi.fn().mockResolvedValue(init.deviceId),
    restartTrack: vi.fn().mockResolvedValue(undefined),
  } as unknown as LocalAudioTrack & { audioContext?: AudioContext };
}

describe("setAudioProcessor", () => {
  it("sets a processor once, and takes it off again", async () => {
    const processor = fakeProcessor();
    const track = fakeTrack({ audioContext: {} as AudioContext });
    await setAudioProcessor(track, processor);
    await setAudioProcessor(track, processor);
    expect(track.setProcessor).toHaveBeenCalledTimes(1);
    await setAudioProcessor(track, undefined);
    expect(track.stopProcessor).toHaveBeenCalledTimes(1);
    await setAudioProcessor(track, undefined);
    expect(track.stopProcessor).toHaveBeenCalledTimes(1);
  });

  it("gives a track without an audio context one to carry, which LiveKit insists on", async () => {
    const context = { state: "running" } as AudioContext;
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        return context;
      }),
    );
    try {
      const track = fakeTrack();
      await setAudioProcessor(track, fakeProcessor());
      expect(track.setAudioContext).toHaveBeenCalledWith(context);
      expect(track.setProcessor).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("setAudioCapture", () => {
  it("captures again, on the same device, where a setting differs", async () => {
    const track = fakeTrack({
      settings: { noiseSuppression: true, echoCancellation: true },
      deviceId: "mic-2",
    });
    await setAudioCapture(track, {
      noiseSuppression: false,
      echoCancellation: true,
    });
    expect(track.restartTrack).toHaveBeenCalledWith({
      noiseSuppression: false,
      echoCancellation: true,
      deviceId: { exact: "mic-2" },
    });
  });

  it("leaves the track alone where nothing differs, or the browser does not say", async () => {
    const same = fakeTrack({ settings: { noiseSuppression: false } });
    await setAudioCapture(same, { noiseSuppression: false });
    const unknown = fakeTrack({ settings: {} });
    await setAudioCapture(unknown, { noiseSuppression: true });
    expect(same.restartTrack).not.toHaveBeenCalled();
    expect(unknown.restartTrack).not.toHaveBeenCalled();
  });
});
