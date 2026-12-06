/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type IWidgetApiRequestData } from "matrix-widget-api";

import { type SharePlatform } from "./state/quickShare";

/** The widget action of the share capture requests, a contract with the host. */
export const SHARE_CAPTURE_ACTION = "io.intercom.share_capture";

/**
 * How the system's sound comes with a share: `live` where the host can add
 * it to a share that is on (a new capture of the same source, without the
 * picker), `start` where only the picker that starts a share gives it, and
 * `none` where it never comes.
 */
export type SystemAudioSupport = "live" | "start" | "none";

export interface ShareCaptureCapabilities {
  platform: SharePlatform;
  systemAudio: SystemAudioSupport;
  /** Whether what plays into one output (one app) can be shared on its own. */
  appAudio: boolean;
}

/** A display of the host's, as its screen API describes it. */
export interface HostDisplay {
  id: string;
  label: string;
  /** Clockwise, in degrees: 0, 90, 180 or 270. */
  rotation: number;
  /** In device pixels, as the display is turned. */
  width: number;
  height: number;
}

/** What the user picked for the share that is on, as far as the host knows. */
export interface SharedSource {
  kind: "screen" | "window" | "unknown";
  /** The picker's name for it; empty where the picker has none (Wayland). */
  name: string;
  /** The display that is shared, where the host can tell. */
  display?: HostDisplay;
  /** Every display, for where it cannot (see `detectShareRotation`). */
  displays: HostDisplay[];
  /**
   * The compositor's own account of the shared monitor, where it gives one
   * (Hyprland): its name, and the clockwise turn its frames need to be
   * upright (0 where they come upright already).
   */
  monitor?: { name: string; correction: number };
}

/**
 * What a host can do for a screen share's capture beyond the browser's
 * picker: Lattice's desktop app. Absent where there is no host to ask.
 */
export interface ShareCaptureHost {
  /** Undefined where the host does not know the request. */
  capabilities(): Promise<ShareCaptureCapabilities | undefined>;
  /**
   * Has the host answer the next capture with the source shared now and the
   * system's sound, without its picker. Resolves false where it cannot.
   */
  prepareSystemAudio(): Promise<boolean>;
  /** What the share that is on shows; undefined where the host cannot say. */
  sharedSource(): Promise<SharedSource | undefined>;
}

const PLATFORMS = new Set<unknown>(["linux", "windows", "macos", "other"]);
const SUPPORT = new Set<unknown>(["live", "start", "none"]);

export function parseCapabilities(
  value: unknown,
): ShareCaptureCapabilities | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!PLATFORMS.has(v.platform) || !SUPPORT.has(v.systemAudio))
    return undefined;
  return {
    platform: v.platform as SharePlatform,
    systemAudio: v.systemAudio as SystemAudioSupport,
    appAudio: v.appAudio === true,
  };
}

const RIGHT_ANGLES = new Set<unknown>([0, 90, 180, 270]);
const KINDS = new Set<unknown>(["screen", "window", "unknown"]);

function parseDisplay(value: unknown): HostDisplay | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const size = (n: unknown): number | undefined =>
    typeof n === "number" && Number.isFinite(n) && n > 0
      ? Math.round(n)
      : undefined;
  const width = size(v.width);
  const height = size(v.height);
  if (
    typeof v.id !== "string" ||
    width === undefined ||
    height === undefined ||
    !RIGHT_ANGLES.has(v.rotation)
  )
    return undefined;
  return {
    id: v.id,
    label: typeof v.label === "string" ? v.label.slice(0, 200) : "",
    rotation: v.rotation as number,
    width,
    height,
  };
}

export function parseSharedSource(value: unknown): SharedSource | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!KINDS.has(v.kind)) return undefined;
  const displays = Array.isArray(v.displays)
    ? v.displays
        .map(parseDisplay)
        .filter((d): d is HostDisplay => d !== undefined)
    : [];
  const monitor = v.monitor as Record<string, unknown> | undefined;
  return {
    kind: v.kind as SharedSource["kind"],
    name: typeof v.name === "string" ? v.name.slice(0, 300) : "",
    ...(parseDisplay(v.display) && { display: parseDisplay(v.display) }),
    displays,
    ...(typeof monitor?.name === "string" &&
      RIGHT_ANGLES.has(monitor.correction) && {
        monitor: {
          name: monitor.name.slice(0, 100),
          correction: monitor.correction as number,
        },
      }),
  };
}

/** Share capture over the widget API, for a host that answers the action. */
export function createWidgetShareCapture(
  send: (data: IWidgetApiRequestData) => Promise<unknown>,
): ShareCaptureHost {
  return {
    capabilities: async () => {
      try {
        return parseCapabilities(await send({ op: "caps" }));
      } catch {
        // A host that does not know the action says so with an error
        return undefined;
      }
    },
    prepareSystemAudio: async () => {
      try {
        const reply = (await send({ op: "arm_system_audio" })) as {
          armed?: unknown;
        } | null;
        return reply?.armed === true;
      } catch {
        return false;
      }
    },
    sharedSource: async () => {
      try {
        return parseSharedSource(await send({ op: "source" }));
      } catch {
        return undefined;
      }
    },
  };
}
