/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BehaviorSubject, Subject } from "rxjs";
import { type LocalVideoMediaTrack } from "@element-hq/matrixrtc-sdk";

import { ObservableScope } from "./ObservableScope";
import {
  createLiveShare,
  createLiveShareAudio,
  liveShare$,
  type LiveShareQuality,
} from "./liveShare";
import {
  liveShareAudio$,
  liveShareAudioError$,
  type ShareAudioSupport,
} from "./shareAudioLive";
import {
  screenShareAudioSource,
  screenShareRotations,
} from "../settings/settings";
import { type ShareCaptureHost, type SharedSource } from "../shareCaptureHost";
import { type RotationProcessor } from "../tracks/rotateVideo";
import { type ShareRotation } from "./shareRotation";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const sideways: SharedSource = {
  kind: "screen",
  name: "Screen 2",
  display: {
    id: "2",
    label: "Side",
    rotation: 90,
    width: 1200,
    height: 1920,
  },
  displays: [],
};

function fakeHost(source: SharedSource | undefined): ShareCaptureHost {
  return {
    capabilities: vi.fn().mockResolvedValue(undefined),
    prepareSystemAudio: vi.fn().mockResolvedValue(true),
    sharedSource: vi.fn().mockResolvedValue(source),
  };
}

function fakeTrack(
  size = { width: 1920, height: 1200 },
): LocalVideoMediaTrack & { setProcessor: ReturnType<typeof vi.fn> } {
  return {
    setProcessor: vi.fn().mockResolvedValue(undefined),
    dimensions: () => size,
  } as unknown as LocalVideoMediaTrack & {
    setProcessor: ReturnType<typeof vi.fn>;
  };
}

const fakeProcessor = (rotation: ShareRotation): RotationProcessor => ({
  name: "fake-rotate",
  rotation,
  init: vi.fn(),
  restart: vi.fn(),
  destroy: vi.fn(),
});

let scope: ObservableScope;
beforeEach(() => {
  scope = new ObservableScope();
  screenShareRotations.setValue({});
});
afterEach(() => {
  scope.end();
  screenShareRotations.setValue({});
});

describe("the controls of the share that is on", () => {
  // null: the host cannot say what is shared
  function setUp(source: SharedSource | null = sideways): {
    screenShare$: BehaviorSubject<LocalVideoMediaTrack | undefined>;
    host: ShareCaptureHost;
    changeSource: ReturnType<typeof vi.fn>;
    changed: ReturnType<typeof vi.fn>;
    swapped: ReturnType<typeof vi.fn>;
  } {
    const screenShare$ = new BehaviorSubject<LocalVideoMediaTrack | undefined>(
      undefined,
    );
    const host = fakeHost(source ?? undefined);
    const changeSource = vi.fn().mockResolvedValue(undefined);
    const sourceChanged = new Subject<void>();
    const changed = vi.fn();
    const swapped = vi.fn();
    sourceChanged.subscribe(changed);
    createLiveShare(scope, {
      screenShare$,
      host,
      changeSource,
      sourceChanged,
      onSourceSwapped: swapped,
      canRotate: () => true,
      makeProcessor: fakeProcessor,
    });
    return { screenShare$, host, changeSource, changed, swapped };
  }

  it("are there only while a share is on", async () => {
    const { screenShare$ } = setUp();
    expect(liveShare$.value).toBeNull();
    screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).not.toBeNull();
    screenShare$.next(undefined);
    expect(liveShare$.value).toBeNull();
  });

  it("turn a screen whose frames come sideways by themselves", async () => {
    const { screenShare$ } = setUp();
    const track = fakeTrack();
    screenShare$.next(track);
    await flush();
    expect(liveShare$.value).toMatchObject({
      canRotate: true,
      rotation: 270,
      detected: { rotation: 270, via: "display" },
      chosen: false,
    });
    expect(track.setProcessor).toHaveBeenCalledTimes(1);
    expect(
      (track.setProcessor.mock.calls[0][0] as RotationProcessor).rotation,
    ).toBe(270);
  });

  it("leave a screen whose frames come upright alone", async () => {
    const { screenShare$ } = setUp();
    const track = fakeTrack({ width: 1200, height: 1920 });
    screenShare$.next(track);
    await flush();
    expect(liveShare$.value).toMatchObject({ canRotate: true, rotation: 0 });
    expect(track.setProcessor).not.toHaveBeenCalled();
  });

  it("offer no turn for a window, or where the host cannot say what is shared", async () => {
    const { screenShare$ } = setUp({
      kind: "window",
      name: "Editor",
      displays: [],
    });
    screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).toMatchObject({
      canRotate: false,
      rotation: 0,
    });
    scope.end();
    scope = new ObservableScope();
    const other = setUp(null);
    other.screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).toMatchObject({ canRotate: false });
  });

  it("remember the user's turn for the screen, and forget it on auto", async () => {
    const { screenShare$ } = setUp();
    const track = fakeTrack();
    screenShare$.next(track);
    await flush();
    liveShare$.value!.setRotation(0);
    await flush();
    expect(screenShareRotations.getValue()).toEqual({ "display:2:Side": 0 });
    expect(track.setProcessor).toHaveBeenLastCalledWith(undefined);
    expect(liveShare$.value).toMatchObject({ rotation: 0, chosen: true });

    liveShare$.value!.setRotation(90);
    await flush();
    expect(liveShare$.value).toMatchObject({ rotation: 90, chosen: true });
    expect(
      (track.setProcessor.mock.lastCall![0] as RotationProcessor).rotation,
    ).toBe(90);

    // A turn while one is on changes the running processor's
    liveShare$.value!.setRotation(180);
    await flush();
    expect(track.setProcessor).toHaveBeenCalledTimes(3);
    expect(
      (track.setProcessor.mock.lastCall![0] as RotationProcessor).rotation,
    ).toBe(180);

    liveShare$.value!.setRotation("auto");
    await flush();
    expect(screenShareRotations.getValue()).toEqual({});
    expect(liveShare$.value).toMatchObject({ rotation: 270, chosen: false });
  });

  it("take the remembered turn for the screen when it is shared again", async () => {
    screenShareRotations.setValue({ "display:2:Side": 90 });
    const { screenShare$ } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).toMatchObject({ rotation: 90, chosen: true });
  });

  it("share another source in place of the one shared, then find out its turn", async () => {
    const { screenShare$, host, changeSource, changed, swapped } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    // Turned once already, which its encoding limits follow
    expect(changed).toHaveBeenCalledTimes(1);
    liveShare$.value!.changeSource();
    expect(liveShare$.value).toMatchObject({ changing: true });
    await flush();
    expect(changeSource).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(2);
    // Told once, for the shared window's app (Windows) to follow
    expect(swapped).toHaveBeenCalledTimes(1);
    expect(host.sharedSource).toHaveBeenCalledTimes(2);
    expect(liveShare$.value).toMatchObject({ changing: false, error: null });
  });

  it("change nothing where the picker is closed", async () => {
    const { screenShare$, changeSource, changed, swapped } = setUp();
    changeSource.mockRejectedValue(
      new DOMException("Permission denied", "NotAllowedError"),
    );
    screenShare$.next(fakeTrack());
    await flush();
    changed.mockClear();
    liveShare$.value!.changeSource();
    await flush();
    expect(changed).not.toHaveBeenCalled();
    expect(swapped).not.toHaveBeenCalled();
    expect(liveShare$.value).toMatchObject({ changing: false, error: null });
  });

  it("say so where the new source could not be shared", async () => {
    const { screenShare$, changeSource } = setUp();
    changeSource.mockRejectedValue(new Error("Could not start video source"));
    screenShare$.next(fakeTrack());
    await flush();
    liveShare$.value!.changeSource();
    await flush();
    expect(liveShare$.value).toMatchObject({
      changing: false,
      error: "change",
    });
  });
});

describe("the quality of the share that is on", () => {
  const sharp: LiveShareQuality = {
    preset: "sharp",
    resolution: "auto",
    framerate: 0,
  };
  function setUp(apply = vi.fn().mockResolvedValue({})): {
    screenShare$: BehaviorSubject<LocalVideoMediaTrack | undefined>;
    apply: ReturnType<typeof vi.fn>;
    changed: ReturnType<typeof vi.fn>;
  } {
    const screenShare$ = new BehaviorSubject<LocalVideoMediaTrack | undefined>(
      undefined,
    );
    const sourceChanged = new Subject<void>();
    const changed = vi.fn();
    sourceChanged.subscribe(changed);
    createLiveShare(scope, {
      screenShare$,
      host: fakeHost({ kind: "window", name: "Editor", displays: [] }),
      changeSource: vi.fn(),
      sourceChanged,
      quality: { initial: () => sharp, apply },
      canRotate: () => true,
      makeProcessor: fakeProcessor,
    });
    return { screenShare$, apply, changed };
  }

  it("starts as the share was started", async () => {
    const { screenShare$ } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).toMatchObject({
      quality: sharp,
      qualityBusy: false,
    });
  });

  it("changes while the share runs, and its encoding limits follow", async () => {
    const { screenShare$, apply, changed } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    changed.mockClear();

    liveShare$.value!.setQuality({ preset: "motion" });
    // Shown at once, applied in turn
    expect(liveShare$.value).toMatchObject({
      quality: { ...sharp, preset: "motion" },
      qualityBusy: true,
    });
    await flush();
    expect(apply).toHaveBeenCalledWith({ ...sharp, preset: "motion" });
    expect(changed).toHaveBeenCalledOnce();
    expect(liveShare$.value).toMatchObject({ qualityBusy: false, error: null });

    liveShare$.value!.setQuality({ resolution: "1080p", framerate: 60 });
    await flush();
    expect(apply).toHaveBeenLastCalledWith({
      preset: "motion",
      resolution: "1080p",
      framerate: 60,
    });
  });

  it("asks nothing for what is sent already", async () => {
    const { screenShare$, apply } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    liveShare$.value!.setQuality({ preset: "sharp" });
    await flush();
    expect(apply).not.toHaveBeenCalled();
  });

  it("goes back to what is sent where the change fails", async () => {
    const { screenShare$, apply, changed } = setUp(
      vi.fn().mockRejectedValue(new Error("no")),
    );
    screenShare$.next(fakeTrack());
    await flush();
    changed.mockClear();
    liveShare$.value!.setQuality({ preset: "low" });
    await flush();
    expect(apply).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
    expect(liveShare$.value).toMatchObject({
      quality: sharp,
      qualityBusy: false,
      error: "quality",
    });
  });

  it("says what the capture gives where it could not follow", async () => {
    const { screenShare$ } = setUp(
      vi.fn().mockResolvedValue({ limitedTo: 30 }),
    );
    screenShare$.next(fakeTrack());
    await flush();
    liveShare$.value!.setQuality({ framerate: 120 });
    await flush();
    expect(liveShare$.value).toMatchObject({
      quality: { ...sharp, framerate: 120 },
      qualityLimit: 30,
    });
  });

  it("starts afresh with the next share", async () => {
    const { screenShare$ } = setUp();
    screenShare$.next(fakeTrack());
    await flush();
    liveShare$.value!.setQuality({ preset: "motion" });
    await flush();
    screenShare$.next(undefined);
    screenShare$.next(fakeTrack());
    await flush();
    expect(liveShare$.value).toMatchObject({ quality: sharp });
  });

  it("is not offered where it cannot be changed", async () => {
    const screenShare$ = new BehaviorSubject<LocalVideoMediaTrack | undefined>(
      fakeTrack(),
    );
    createLiveShare(scope, {
      screenShare$,
      changeSource: vi.fn(),
      sourceChanged: new Subject<void>(),
      canRotate: () => false,
    });
    await flush();
    expect(liveShare$.value?.quality).toBeUndefined();
    liveShare$.value!.setQuality({ preset: "motion" });
    expect(liveShare$.value?.qualityBusy).toBe(false);
  });
});

describe("the audio of the share that is on", () => {
  const windows: ShareAudioSupport = {
    platform: "windows",
    systemAudio: "live",
    appAudio: false,
  };
  const browser: ShareAudioSupport = {
    platform: "linux",
    systemAudio: "start",
    appAudio: false,
  };
  const mixTrack = { kind: "audio", id: "mix" } as MediaStreamTrack;

  function setUp(
    support: ShareAudioSupport,
    armed = true,
  ): {
    sharing$: BehaviorSubject<boolean>;
    host: ShareCaptureHost;
    setAudio: ReturnType<typeof vi.fn>;
    startMix: ReturnType<typeof vi.fn>;
    endMix: ReturnType<typeof vi.fn>;
  } {
    const sharing$ = new BehaviorSubject(false);
    const host = fakeHost(undefined);
    vi.mocked(host.prepareSystemAudio).mockResolvedValue(armed);
    const setAudio = vi.fn().mockResolvedValue(undefined);
    const startMix = vi.fn().mockReturnValue(mixTrack);
    const endMix = vi.fn();
    createLiveShareAudio(scope, {
      sharing$,
      support$: new BehaviorSubject(support),
      host,
      setAudio,
      startMix,
      endMix,
    });
    return { sharing$, host, setAudio, startMix, endMix };
  }

  beforeEach(() => screenShareAudioSource.setValue("system"));
  afterEach(() => {
    screenShareAudioSource.setValue("system");
    liveShareAudioError$.next(null);
  });

  it("switches between none and the system's sound on Windows without the picker", async () => {
    const { sharing$, host, setAudio, endMix } = setUp(windows);
    sharing$.next(true);
    expect(liveShareAudio$.value).toBe("picker");

    screenShareAudioSource.setValue("none");
    await flush();
    expect(setAudio).toHaveBeenLastCalledWith(false);
    expect(liveShareAudio$.value).toBe("none");

    screenShareAudioSource.setValue("system");
    await flush();
    expect(host.prepareSystemAudio).toHaveBeenCalledTimes(1);
    expect(setAudio).toHaveBeenLastCalledWith({ kind: "system" });
    expect(endMix).toHaveBeenCalled();
    expect(liveShareAudio$.value).toBe("picker");
  });

  it("puts the mix in place of the picker's sound, and back on Windows", async () => {
    const { sharing$, setAudio, startMix } = setUp(windows);
    sharing$.next(true);
    screenShareAudioSource.setValue("mix");
    await flush();
    expect(startMix).toHaveBeenCalledTimes(1);
    expect(setAudio).toHaveBeenLastCalledWith({
      kind: "track",
      track: mixTrack,
    });
    expect(liveShareAudio$.value).toBe("mix");

    // The mix goes silent by itself for no sound
    screenShareAudioSource.setValue("none");
    await flush();
    expect(setAudio).toHaveBeenCalledTimes(1);
    expect(liveShareAudio$.value).toBe("mix");

    screenShareAudioSource.setValue("system");
    await flush();
    expect(setAudio).toHaveBeenLastCalledWith({ kind: "system" });
    expect(liveShareAudio$.value).toBe("picker");
  });

  it("goes back to what is sent where the system's sound could not be captured again", async () => {
    const { sharing$, setAudio } = setUp(windows, false);
    screenShareAudioSource.setValue("none");
    sharing$.next(true);
    expect(liveShareAudio$.value).toBe("mix");
    screenShareAudioSource.setValue("system");
    await flush();
    expect(setAudio).not.toHaveBeenCalled();
    expect(liveShareAudioError$.value).toBe("system");
    expect(screenShareAudioSource.getValue()).toBe("none");
    expect(liveShareAudio$.value).toBe("mix");
  });

  it("never asks for the system's sound where only a new share brings it", async () => {
    const { sharing$, host, setAudio } = setUp(browser);
    screenShareAudioSource.setValue("mix");
    sharing$.next(true);
    screenShareAudioSource.setValue("system");
    await flush();
    expect(host.prepareSystemAudio).not.toHaveBeenCalled();
    expect(setAudio).not.toHaveBeenCalled();
  });

  it("can still take the picker's sound away where only a new share brings it back", async () => {
    const { sharing$, setAudio } = setUp(browser);
    sharing$.next(true);
    screenShareAudioSource.setValue("none");
    await flush();
    expect(setAudio).toHaveBeenLastCalledWith(false);
    expect(liveShareAudio$.value).toBe("none");
    // Chosen sources afterwards: the mix is published anew
    screenShareAudioSource.setValue("mix");
    await flush();
    expect(setAudio).toHaveBeenLastCalledWith({
      kind: "track",
      track: mixTrack,
    });
  });

  it("does nothing while nothing is shared", async () => {
    const { setAudio } = setUp(windows);
    screenShareAudioSource.setValue("none");
    await flush();
    expect(setAudio).not.toHaveBeenCalled();
    expect(liveShareAudio$.value).toBeNull();
  });
});
