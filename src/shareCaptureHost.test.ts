/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import {
  createWidgetShareCapture,
  parseCapabilities,
  parseShareApps,
  parseSharedSource,
} from "./shareCaptureHost";

describe("the host's share capture", () => {
  it("reads what the host can do, and nothing it does not know", () => {
    expect(
      parseCapabilities({
        platform: "windows",
        systemAudio: "live",
        appAudio: false,
      }),
    ).toEqual({ platform: "windows", systemAudio: "live", appAudio: false });
    expect(
      parseCapabilities({ platform: "amiga", systemAudio: "live" }),
    ).toBeUndefined();
    expect(
      parseCapabilities({ platform: "linux", systemAudio: "always" }),
    ).toBeUndefined();
    expect(parseCapabilities(null)).toBeUndefined();
  });

  it("reads what is shared, keeping only displays at right angles", () => {
    expect(
      parseSharedSource({
        kind: "screen",
        name: "Screen 2",
        display: {
          id: "7",
          label: "Side",
          rotation: 90,
          width: 1200,
          height: 1920,
        },
        displays: [
          { id: "1", label: "Main", rotation: 0, width: 2560, height: 1440 },
          { id: "9", label: "Odd", rotation: 45, width: 100, height: 100 },
          "nonsense",
        ],
        monitor: { name: "DP-2", correction: 270 },
      }),
    ).toEqual({
      kind: "screen",
      name: "Screen 2",
      display: {
        id: "7",
        label: "Side",
        rotation: 90,
        width: 1200,
        height: 1920,
      },
      displays: [
        { id: "1", label: "Main", rotation: 0, width: 2560, height: 1440 },
      ],
      monitor: { name: "DP-2", correction: 270 },
    });
    expect(
      parseSharedSource({
        kind: "unknown",
        monitor: { name: "DP-2", correction: 33 },
      }),
    ).toEqual({ kind: "unknown", name: "", displays: [] });
    expect(parseSharedSource({ kind: "tab" })).toBeUndefined();
  });

  it("asks over the widget API, and takes a host that does not answer as none", async () => {
    const send = vi.fn(async (data: { op?: unknown }) => {
      if (data.op === "caps")
        return Promise.resolve({
          platform: "windows",
          systemAudio: "live",
          appAudio: false,
        });
      if (data.op === "arm_system_audio")
        return Promise.resolve({ armed: true });
      return Promise.reject(new Error("unknown action"));
    });
    const host = createWidgetShareCapture(send);
    await expect(host.capabilities()).resolves.toMatchObject({
      systemAudio: "live",
    });
    await expect(host.prepareSystemAudio()).resolves.toBe(true);
    await expect(host.sharedSource()).resolves.toBeUndefined();

    const silent = createWidgetShareCapture(async () =>
      Promise.reject(new Error("no such action")),
    );
    await expect(silent.capabilities()).resolves.toBeUndefined();
    await expect(silent.prepareSystemAudio()).resolves.toBe(false);
  });
});

describe("several shares", () => {
  it("reads whether the host keeps shares apart", () => {
    const caps = { platform: "linux", systemAudio: "start", appAudio: false };
    expect(parseCapabilities({ ...caps, shares: true })).toMatchObject({
      shares: true,
    });
    expect(parseCapabilities(caps)).not.toHaveProperty("shares");
    expect(parseCapabilities({ ...caps, shares: "yes" })).not.toHaveProperty(
      "shares",
    );
  });

  it("names a further share in its requests, and the first as before", async () => {
    const send = vi.fn(async (data: { op?: unknown }) =>
      Promise.resolve(
        data.op === "source"
          ? { kind: "window", name: "Notes" }
          : { armed: true },
      ),
    );
    const host = createWidgetShareCapture(send);
    await host.beginCapture!(2);
    await host.prepareSystemAudio(2);
    await host.sharedSource(3);
    await host.prepareAppAudio!("*", 2);
    // The first share's requests are what they were before several shares
    await host.prepareSystemAudio(1);
    await host.sharedSource();
    expect(send.mock.calls.map(([data]) => data)).toEqual([
      { op: "begin_capture", share: 2 },
      { op: "arm_system_audio", share: 2 },
      { op: "source", share: 3 },
      { op: "arm_app_audio", app: "*", share: 2 },
      { op: "arm_system_audio" },
      { op: "source" },
    ]);
  });

  it("goes on with a host from before several shares", async () => {
    const host = createWidgetShareCapture(async () =>
      Promise.reject(new Error("unknown op")),
    );
    await expect(host.beginCapture!(2)).resolves.toBeUndefined();
    await expect(host.shareStarted!(2)).resolves.toBeUndefined();
    await expect(host.shareEnded!()).resolves.toBeUndefined();
  });

  it("says when a share is on and when it is off, the first as before", async () => {
    const send = vi.fn<(data: object) => Promise<unknown>>(async () =>
      Promise.resolve({}),
    );
    const host = createWidgetShareCapture(send);
    await host.shareStarted!(1);
    await host.shareStarted!(3);
    await host.shareEnded!(3);
    await host.shareEnded!();
    expect(send.mock.calls.map(([data]) => data)).toEqual([
      { op: "share_started" },
      { op: "share_started", share: 3 },
      { op: "share_ended", share: 3 },
      { op: "share_ended" },
    ]);
  });
});

describe("the host's apps (Windows)", () => {
  it("reads why single apps cannot be picked, where it is the system's version", () => {
    expect(
      parseCapabilities({
        platform: "windows",
        systemAudio: "live",
        appAudio: false,
        appAudioReason: "os-version",
      }),
    ).toEqual({
      platform: "windows",
      systemAudio: "live",
      appAudio: false,
      appAudioReason: "os-version",
    });
    expect(
      parseCapabilities({
        platform: "windows",
        systemAudio: "live",
        appAudio: true,
        appAudioReason: "because",
      }),
    ).toEqual({ platform: "windows", systemAudio: "live", appAudio: true });
  });

  it("trusts the list only as far as its shape goes: program files, each once, icons as PNG data", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(
      parseShareApps([
        {
          key: "tunebox.exe",
          name: "Tunebox",
          windows: ["Song", 7],
          icon: png,
        },
        { key: "tunebox.exe", name: "Twice" },
        { key: "C:\\Apps\\evil.exe", name: "Path" },
        { key: "*", name: "Pattern" },
        {
          key: "notes.exe",
          windows: "Notes",
          icon: "https://example.org/x.png",
        },
        { key: "big.exe", name: "Big", icon: png + "A".repeat(70_000) },
        null,
        "starcourier.exe",
      ]),
    ).toEqual([
      { key: "tunebox.exe", name: "Tunebox", windows: ["Song"], icon: png },
      { key: "notes.exe", name: "notes", windows: [] },
      { key: "big.exe", name: "Big", windows: [] },
    ]);
    expect(parseShareApps({ apps: [] })).toEqual([]);
  });

  it("lists and arms over the widget API, naming the app and nothing else", async () => {
    const send = vi.fn(async (data: { op?: unknown; app?: unknown }) => {
      if (data.op === "list_apps")
        return Promise.resolve({
          supported: true,
          apps: [{ key: "tunebox.exe", name: "Tunebox", windows: [] }],
        });
      if (data.op === "arm_app_audio")
        return Promise.resolve(
          data.app === "tunebox.exe"
            ? { armed: true }
            : data.app === "*"
              ? { armed: false, reason: "no-window" }
              : { armed: false, reason: "made-up" },
        );
      return Promise.reject(new Error("unknown action"));
    });
    const host = createWidgetShareCapture(send);
    await expect(host.listApps!()).resolves.toEqual({
      supported: true,
      apps: [{ key: "tunebox.exe", name: "Tunebox", windows: [] }],
    });
    await expect(host.prepareAppAudio!("tunebox.exe")).resolves.toEqual({
      armed: true,
    });
    expect(send).toHaveBeenLastCalledWith({
      op: "arm_app_audio",
      app: "tunebox.exe",
    });
    await expect(host.prepareAppAudio!("*")).resolves.toEqual({
      armed: false,
      reason: "no-window",
    });
    await expect(host.prepareAppAudio!("other.exe")).resolves.toEqual({
      armed: false,
      reason: "unsupported",
    });
  });

  it("takes a host from before single apps as having none", async () => {
    const old = createWidgetShareCapture(async () =>
      Promise.reject(new Error("no such action")),
    );
    await expect(old.listApps!()).resolves.toEqual({
      supported: false,
      apps: [],
    });
    await expect(old.prepareAppAudio!("tunebox.exe")).resolves.toEqual({
      armed: false,
      reason: "unsupported",
    });
    const unsupported = createWidgetShareCapture(async () =>
      Promise.resolve({ supported: false, apps: [{ key: "a.exe" }] }),
    );
    await expect(unsupported.listApps!()).resolves.toEqual({
      supported: false,
      apps: [],
    });
  });
});
