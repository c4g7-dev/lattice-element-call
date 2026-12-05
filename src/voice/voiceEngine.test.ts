/*
Copyright 2026 Lattice contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { firstValueFrom } from "rxjs";

import {
  inputMode,
  inputSensitivityAuto,
  inputSensitivityDb,
  noiseSuppressionLevel,
  pushToTalkReleaseDelay,
  pushToTalkSounds,
} from "../settings/settings";
import { browserNoiseSuppression, VoiceEngine } from "./voiceEngine";

let playSound: ReturnType<typeof vi.fn<(on: boolean) => void>>;
let engine: VoiceEngine;

beforeEach(() => {
  vi.useFakeTimers();
  inputMode.setValue("push-to-talk");
  pushToTalkReleaseDelay.setValue(200);
  pushToTalkSounds.setValue(true);
  playSound = vi.fn<(on: boolean) => void>();
  // As in Chromium, which can process the microphone (jsdom cannot)
  engine = new VoiceEngine(playSound, true);
});

afterEach(() => {
  engine.pushToTalk.reset();
  vi.useRealTimers();
  inputMode.setValue("voice-activity");
  inputSensitivityAuto.setValue(true);
  inputSensitivityDb.setValue(-50);
  noiseSuppressionLevel.setValue("standard");
  localStorage.clear();
});

describe("push to talk", () => {
  it("opens the gate while held and for the release delay, with a sound each way", () => {
    engine.pushToTalk.press("key");
    expect(engine.gateParams()).toMatchObject({
      mode: "push-to-talk",
      transmitting: true,
    });
    expect(playSound.mock.calls).toEqual([[true]]);
    engine.pushToTalk.release("key");
    vi.advanceTimersByTime(199);
    expect(engine.gateParams().transmitting).toBe(true);
    vi.advanceTimersByTime(1);
    expect(engine.gateParams().transmitting).toBe(false);
    expect(playSound.mock.calls).toEqual([[true], [false]]);
  });

  it("sends nothing, and plays nothing, while muted or deafened", () => {
    engine.setMicrophoneAllowed(false);
    engine.pushToTalk.press("key");
    expect(engine.gateParams().transmitting).toBe(false);
    expect(engine.pushToTalkTransmits$.value).toBe(false);
    expect(playSound).not.toHaveBeenCalled();
    // Unmuted while held: it goes on from there
    engine.setMicrophoneAllowed(true);
    expect(engine.gateParams().transmitting).toBe(true);
    // And muting or deafening while held closes it
    engine.setMicrophoneAllowed(false);
    expect(engine.gateParams().transmitting).toBe(false);
    expect(playSound.mock.calls).toEqual([[true], [false]]);
  });

  it("plays no sounds where they are turned off", () => {
    pushToTalkSounds.setValue(false);
    engine.pushToTalk.press("key");
    engine.pushToTalk.release("key");
    vi.advanceTimersByTime(200);
    expect(playSound).not.toHaveBeenCalled();
  });

  it("lets go of the key when the input mode changes", () => {
    engine.pushToTalk.press("command-line");
    inputMode.setValue("voice-activity");
    expect(engine.pushToTalk.isHeld()).toBe(false);
    expect(engine.gateParams()).toMatchObject({
      mode: "voice-activity",
      transmitting: false,
    });
  });
});

describe("the gate's settings", () => {
  it("are read from the settings", () => {
    inputMode.setValue("voice-activity");
    inputSensitivityAuto.setValue(false);
    inputSensitivityDb.setValue(-37);
    expect(engine.gateParams()).toEqual({
      mode: "voice-activity",
      autoThreshold: false,
      thresholdDb: -37,
      transmitting: false,
    });
  });

  it("are read defensively: the app around the call writes them too", () => {
    inputMode.setValue("loud" as never);
    inputSensitivityDb.setValue("very" as never);
    inputSensitivityAuto.setValue(false);
    expect(engine.gateParams()).toMatchObject({
      mode: "voice-activity",
      thresholdDb: -50,
    });
    inputSensitivityDb.setValue(-400);
    expect(engine.gateParams().thresholdDb).toBe(-100);
  });
});

it("has no processor and no meter where the browser cannot run one, and push to talk plays nothing there", async () => {
  const unsupported = new VoiceEngine(playSound);
  // jsdom has no MediaStreamTrackProcessor
  expect(unsupported.supported).toBe(false);
  expect(unsupported.processor).toBeUndefined();
  await expect(
    firstValueFrom(unsupported.meter$(undefined)),
  ).resolves.toBeNull();
  unsupported.pushToTalk.press("key");
  unsupported.pushToTalk.release("key");
  vi.advanceTimersByTime(500);
  expect(playSound).not.toHaveBeenCalled();
  expect(engine.supported).toBe(true);
});

describe("the browser's own noise suppression", () => {
  it("runs for Standard, and for Strong only where RNNoise cannot", () => {
    expect(browserNoiseSuppression("off", true, undefined)).toBe(false);
    expect(browserNoiseSuppression("off", false, undefined)).toBe(false);
    expect(browserNoiseSuppression("standard", true, undefined)).toBe(true);
    expect(browserNoiseSuppression("strong", true, undefined)).toBe(false);
    expect(
      browserNoiseSuppression(
        "strong",
        true,
        "The microphone runs at 44100 Hz",
      ),
    ).toBe(true);
    expect(browserNoiseSuppression("strong", false, undefined)).toBe(true);
    // What another version wrote is the standard one
    expect(browserNoiseSuppression("loud", true, undefined)).toBe(true);
    expect(browserNoiseSuppression(undefined, true, undefined)).toBe(true);
  });
});
