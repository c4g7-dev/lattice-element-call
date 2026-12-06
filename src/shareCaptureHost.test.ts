/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import {
  createWidgetShareCapture,
  parseCapabilities,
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
