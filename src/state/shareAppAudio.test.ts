/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { BehaviorSubject } from "rxjs";

import {
  appAudioCaptureOptions,
  AppAudioRefused,
  inCaptureTurn,
  openAppAudio,
  whenTrue,
} from "./shareAppAudio";
import { type ShareCaptureHost } from "../shareCaptureHost";

function fakeTrack(kind: "audio" | "video"): MediaStreamTrack {
  return { kind, stop: vi.fn() } as unknown as MediaStreamTrack;
}

/** A capture with a picture and, unless told otherwise, a sound. */
function fakeStream(
  sound = true,
): MediaStream & { tracks: MediaStreamTrack[] } {
  const tracks = [fakeTrack("video"), ...(sound ? [fakeTrack("audio")] : [])];
  return {
    tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    removeTrack: (track: MediaStreamTrack) =>
      tracks.splice(tracks.indexOf(track), 1),
  } as unknown as MediaStream & { tracks: MediaStreamTrack[] };
}

function fakeHost(
  answer: (app: string) => { armed: boolean; reason?: string } = () => ({
    armed: true,
  }),
  log: string[] = [],
): ShareCaptureHost {
  return {
    capabilities: vi.fn(),
    prepareSystemAudio: vi.fn(),
    sharedSource: vi.fn(),
    prepareAppAudio: vi.fn(async (app: string) => {
      log.push(`arm ${app}`);
      await Promise.resolve();
      return answer(app) as { armed: boolean };
    }),
  };
}

const shared = async (): Promise<void> => Promise.resolve();

describe("one app's sound", () => {
  it("is armed with the host, then captured, keeping only the sound", async () => {
    const log: string[] = [];
    const stream = fakeStream();
    const video = stream.tracks[0];
    const getDisplayMedia = vi.fn(
      async (options: DisplayMediaStreamOptions) => {
        log.push("capture");
        expect(options).toEqual(appAudioCaptureOptions());
        return Promise.resolve(stream);
      },
    );
    const opened = await openAppAudio(fakeHost(undefined, log), "tunebox.exe", {
      whenShared: shared,
      getDisplayMedia,
    });
    expect(log).toEqual(["arm tunebox.exe", "capture"]);
    expect(video.stop).toHaveBeenCalled();
    expect(opened.getVideoTracks()).toEqual([]);
    expect(opened.getAudioTracks()).toHaveLength(1);
  });

  it("asks for a small, rare picture and an unprocessed sound", () => {
    const options = appAudioCaptureOptions() as Record<string, unknown>;
    expect(options.video).toEqual({
      width: { max: 320 },
      height: { max: 320 },
      frameRate: { max: 1 },
    });
    expect(options.audio).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  it("is refused, with the host's reason, without a capture", async () => {
    const getDisplayMedia = vi.fn();
    const refused = openAppAudio(
      fakeHost(() => ({ armed: false, reason: "no-window" })),
      "*",
      { whenShared: shared, getDisplayMedia },
    );
    await expect(refused).rejects.toBeInstanceOf(AppAudioRefused);
    await expect(refused).rejects.toMatchObject({ reason: "no-window" });
    expect(getDisplayMedia).not.toHaveBeenCalled();
  });

  it("is refused by a host that cannot, or does not know how", async () => {
    await expect(
      openAppAudio(undefined, "tunebox.exe", { whenShared: shared }),
    ).rejects.toMatchObject({ reason: "unsupported" });
    const old = { ...fakeHost(), prepareAppAudio: undefined };
    await expect(
      openAppAudio(old, "tunebox.exe", { whenShared: shared }),
    ).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("fails where the capture brings no sound, and lets go of its picture", async () => {
    const stream = fakeStream(false);
    const video = stream.tracks[0];
    await expect(
      openAppAudio(fakeHost(), "tunebox.exe", {
        whenShared: shared,
        getDisplayMedia: async () => Promise.resolve(stream),
      }),
    ).rejects.toThrow("The capture brought no sound");
    expect(video.stop).toHaveBeenCalled();
  });

  it("waits for the share, and is never armed when it ends first", async () => {
    const sharing$ = new BehaviorSubject(false);
    const host = fakeHost();
    const ending = new AbortController();
    const opening = openAppAudio(host, "tunebox.exe", {
      whenShared: async (signal) => whenTrue(sharing$, signal),
      signal: ending.signal,
      getDisplayMedia: async () => Promise.resolve(fakeStream()),
    });
    await Promise.resolve();
    expect(host.prepareAppAudio).not.toHaveBeenCalled();
    ending.abort(new DOMException("over", "AbortError"));
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    sharing$.next(true);
    await Promise.resolve();
    expect(host.prepareAppAudio).not.toHaveBeenCalled();
  });

  it("is opened once the share is on", async () => {
    const sharing$ = new BehaviorSubject(false);
    const host = fakeHost();
    const opening = openAppAudio(host, "tunebox.exe", {
      whenShared: async (signal) => whenTrue(sharing$, signal),
      signal: new AbortController().signal,
      getDisplayMedia: async () => Promise.resolve(fakeStream()),
    });
    sharing$.next(true);
    await expect(opening).resolves.toBeDefined();
    expect(host.prepareAppAudio).toHaveBeenCalledWith("tunebox.exe");
  });

  it("takes its turn: the host's one armed grant is the next capture's", async () => {
    const log: string[] = [];
    const host = fakeHost(undefined, log);
    const getDisplayMedia = async (): Promise<MediaStream> => {
      log.push("capture");
      await new Promise((resolve) => setTimeout(resolve, 5));
      return fakeStream();
    };
    const system = inCaptureTurn(async () => {
      log.push("arm system");
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push("capture");
    });
    await Promise.all([
      openAppAudio(host, "a.exe", { whenShared: shared, getDisplayMedia }),
      openAppAudio(host, "b.exe", { whenShared: shared, getDisplayMedia }),
      system,
    ]);
    expect(log).toEqual([
      "arm system",
      "capture",
      "arm a.exe",
      "capture",
      "arm b.exe",
      "capture",
    ]);
  });

  it("goes on after a step that failed", async () => {
    await expect(
      inCaptureTurn(async () => Promise.reject(new Error("no"))),
    ).rejects.toThrow("no");
    await expect(inCaptureTurn(async () => Promise.resolve(7))).resolves.toBe(
      7,
    );
  });
});
