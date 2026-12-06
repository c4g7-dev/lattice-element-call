/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
  afterLiveShareAudioStep,
  defaultShareAudioSupport,
  effectiveShareAudioMode,
  type LiveShareAudio,
  liveShareAudioModeState,
  liveShareAudioStep,
  offeredShareAudioModes,
  type ShareAudioSupport,
  shareAudioSupport,
  startingShareAudio,
} from "./shareAudioLive";
import { type ShareAudioMode } from "./shareAudioSink";

// What Lattice's desktop app says on each system (see the host's share capture)
const windows: ShareAudioSupport = {
  platform: "windows",
  systemAudio: "live",
  appAudio: false,
};
const linuxDesktop: ShareAudioSupport = {
  platform: "linux",
  systemAudio: "none",
  appAudio: true,
};
const macos15: ShareAudioSupport = {
  platform: "macos",
  systemAudio: "start",
  appAudio: false,
};
const macos14: ShareAudioSupport = {
  platform: "macos",
  systemAudio: "live",
  appAudio: false,
};
const browser = defaultShareAudioSupport("linux");

const modes: ShareAudioMode[] = ["none", "system", "mix"];
const states: LiveShareAudio[] = ["picker", "mix", "none"];

describe("the support for a share's audio", () => {
  it("is the host's where it said, else what a browser's picker gives", () => {
    expect(shareAudioSupport("windows", windows)).toBe(windows);
    expect(shareAudioSupport("windows", undefined)).toEqual({
      platform: "windows",
      systemAudio: "start",
      appAudio: false,
    });
  });

  it("offers the system's sound wherever it can come at all", () => {
    expect(offeredShareAudioModes(windows)).toEqual(["none", "system", "mix"]);
    expect(offeredShareAudioModes(macos15)).toEqual(["none", "system", "mix"]);
    expect(offeredShareAudioModes(browser)).toEqual(["none", "mix", "system"]);
    // The desktop app's picker on Linux never gives it
    expect(offeredShareAudioModes(linuxDesktop)).toEqual(["none", "mix"]);
  });

  it("starts a share set to the system's sound without any where none can come", () => {
    expect(effectiveShareAudioMode("system", linuxDesktop)).toBe("none");
    expect(effectiveShareAudioMode("system", windows)).toBe("system");
    expect(effectiveShareAudioMode("mix", linuxDesktop)).toBe("mix");
    expect(startingShareAudio("system", windows)).toBe("picker");
    expect(startingShareAudio("system", linuxDesktop)).toBe("mix");
    expect(startingShareAudio("none", windows)).toBe("mix");
    expect(startingShareAudio("mix", windows)).toBe("mix");
  });
});

describe("changing the audio of a share that is on", () => {
  it("takes the picker's sound away for no sound, everywhere", () => {
    for (const support of [windows, macos15, macos14, browser])
      expect(liveShareAudioStep("picker", "none", support)).toEqual({
        do: "remove",
      });
  });

  it("puts a mix in place of the picker's sound, everywhere", () => {
    for (const support of [windows, macos15, browser])
      expect(liveShareAudioStep("picker", "mix", support)).toEqual({
        do: "mix",
      });
  });

  it("captures the system's sound again where the host can do it without its picker", () => {
    expect(liveShareAudioStep("none", "system", windows)).toEqual({
      do: "system",
    });
    expect(liveShareAudioStep("mix", "system", windows)).toEqual({
      do: "system",
    });
    expect(liveShareAudioStep("mix", "system", macos14)).toEqual({
      do: "system",
    });
  });

  it("refuses the system's sound where only a new share brings it", () => {
    for (const support of [macos15, browser, linuxDesktop])
      for (const now of ["mix", "none"] as const)
        expect(liveShareAudioStep(now, "system", support)).toEqual({
          do: "refuse",
        });
  });

  it("leaves the mix to follow the settings by itself", () => {
    expect(liveShareAudioStep("mix", "none", windows)).toEqual({
      do: "nothing",
    });
    expect(liveShareAudioStep("mix", "mix", windows)).toEqual({
      do: "nothing",
    });
    expect(liveShareAudioStep("picker", "system", windows)).toEqual({
      do: "nothing",
    });
    // A share whose picker's sound was taken away has no publication: the
    // mix is published anew
    expect(liveShareAudioStep("none", "mix", browser)).toEqual({ do: "mix" });
    expect(liveShareAudioStep("none", "none", browser)).toEqual({
      do: "nothing",
    });
  });

  it("ends where each step says", () => {
    expect(afterLiveShareAudioStep("picker", { do: "remove" })).toBe("none");
    expect(afterLiveShareAudioStep("picker", { do: "mix" })).toBe("mix");
    expect(afterLiveShareAudioStep("none", { do: "mix" })).toBe("mix");
    expect(afterLiveShareAudioStep("mix", { do: "system" })).toBe("picker");
    expect(afterLiveShareAudioStep("mix", { do: "nothing" })).toBe("mix");
    expect(afterLiveShareAudioStep("mix", { do: "refuse" })).toBe("mix");
  });

  it("lets every offered mode be chosen on Windows, from anything", () => {
    for (const now of states)
      for (const mode of offeredShareAudioModes(windows))
        expect(liveShareAudioModeState(mode, now, windows)).toBe("available");
  });

  it("marks only the system's sound as needing a new share where the picker alone gives it", () => {
    for (const support of [macos15, browser])
      for (const mode of modes) {
        expect(liveShareAudioModeState(mode, "picker", support)).toBe(
          "available",
        );
        expect(liveShareAudioModeState(mode, "mix", support)).toBe(
          mode === "system" ? "new-share" : "available",
        );
      }
  });
});
