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
  /**
   * Whether single apps can be shared on their own: what plays into one
   * output on Linux, one app's process tree on Windows.
   */
  appAudio: boolean;
  /** Why they cannot, where it is the system's version (Windows before 10 2004). */
  appAudioReason?: "os-version";
  /**
   * Whether the host keeps each of several shares' grants apart: told of a
   * share's picker with `beginCapture`, it answers `sharedSource`,
   * `prepareSystemAudio` and `prepareAppAudio` for the share named. A host
   * from before treats every request as about the share granted last.
   */
  shares?: boolean;
  /**
   * Whether the host can answer a second capture of what a share shows
   * without its picker, for the picture alone (`prepareRecapture`): where a
   * change of the share's quality needs a new capture.
   */
  recapture?: boolean;
}

/** An app with windows whose sound the host can capture on its own (Windows). */
export interface ShareApp {
  /** What it is named by to the host: its program file, in lower case. */
  key: string;
  name: string;
  /** The titles of its windows. */
  windows: string[];
  /** A small PNG of its icon, as a data URL. */
  icon?: string;
}

/** Why the host would not capture an app's sound. */
export type AppAudioRefusal =
  | "unsupported"
  | "no-share"
  /** The shared window's app was asked for, and a screen is shared. */
  | "no-window"
  | "not-running";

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
   * Tells the host that the picker about to open is for this share (its
   * number), so that it remembers the grant under it. Only where the host
   * says it keeps `shares` apart; resolves either way.
   */
  beginCapture?(share: number): Promise<void>;
  /**
   * Has the host answer the next capture with the source shared now (by
   * this share, 1 where not given) and the system's sound, without its
   * picker. Resolves false where it cannot.
   */
  prepareSystemAudio(share?: number): Promise<boolean>;
  /**
   * What the share that is on shows (this share, 1 where not given);
   * undefined where the host cannot say.
   */
  sharedSource(share?: number): Promise<SharedSource | undefined>;
  /**
   * The apps whose sound can be shared on their own (Windows); not
   * supported where the host cannot. Absent on hosts from before it.
   */
  listApps?(): Promise<{ supported: boolean; apps: ShareApp[] }>;
  /**
   * Has the host answer the next capture with the source shared now and one
   * app's sound, without its picker: the app named by its key, or
   * {@link SHARED_WINDOW_APP} for the shared window's. The host looks its
   * process up itself.
   */
  prepareAppAudio?(
    app: string,
    share?: number,
  ): Promise<{ armed: boolean; reason?: AppAudioRefusal }>;
  /**
   * Has the host answer the next capture with the source shared now (by
   * this share, 1 where not given), the picture alone, without its picker:
   * a new capture of it with other settings. Resolves false where it cannot.
   * Absent on hosts from before it.
   */
  prepareRecapture?(share?: number): Promise<boolean>;
  /**
   * Tells the host that this share (1 where not given) is on: its capture
   * runs and is sent. The host arms a capture without its picker only for a
   * share that is on. Resolves either way; absent on hosts from before it.
   */
  shareStarted?(share?: number): Promise<void>;
  /**
   * Tells the host that this share is off: stopped, its capture ended, or it
   * failed to start. The host forgets the source picked for it, so that
   * nothing captures it again without the picker. Resolves either way.
   */
  shareEnded?(share?: number): Promise<void>;
}

/** What the host is asked for to have the app of the shared window. */
export const SHARED_WINDOW_APP = "*";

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
    ...(v.appAudioReason === "os-version" && {
      appAudioReason: "os-version" as const,
    }),
    ...(v.shares === true && { shares: true }),
    ...(v.recapture === true && { recapture: true }),
  };
}

/** A program file's name, as the host names an app by. */
// oxlint-disable-next-line no-control-regex
const APP_KEY = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}\.exe$/i;
const REFUSALS = new Set<unknown>([
  "unsupported",
  "no-share",
  "no-window",
  "not-running",
]);
/** The most of an icon taken: a 32 px PNG is a few kilobytes. */
const MAX_ICON_LENGTH = 64 * 1024;

/** The host's apps as they can be trusted: known shapes, each once, icons only as PNG data. */
export function parseShareApps(value: unknown): ShareApp[] {
  if (!Array.isArray(value)) return [];
  const apps = new Map<string, ShareApp>();
  for (const entry of value.slice(0, 200)) {
    if (typeof entry !== "object" || entry === null) continue;
    const v = entry as Record<string, unknown>;
    if (typeof v.key !== "string" || !APP_KEY.test(v.key) || apps.has(v.key))
      continue;
    const name =
      typeof v.name === "string" && v.name.trim()
        ? v.name.trim().slice(0, 100)
        : v.key.replace(/\.exe$/i, "");
    const windows = Array.isArray(v.windows)
      ? v.windows
          .filter((w): w is string => typeof w === "string" && w !== "")
          .slice(0, 8)
          .map((w) => w.slice(0, 200))
      : [];
    const icon =
      typeof v.icon === "string" &&
      v.icon.startsWith("data:image/png;base64,") &&
      v.icon.length <= MAX_ICON_LENGTH
        ? v.icon
        : undefined;
    apps.set(v.key, {
      key: v.key,
      name,
      windows,
      ...(icon !== undefined && { icon }),
    });
  }
  return [...apps.values()];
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

/**
 * What names a share in a request: nothing for the first, so that a request
 * about one share is exactly what it was before there were several.
 */
function shareField(share: number | undefined): { share?: number } {
  return share !== undefined && share > 1 ? { share } : {};
}

/** Share capture over the widget API, for a host that answers the action. */
export function createWidgetShareCapture(
  send: (data: IWidgetApiRequestData) => Promise<unknown>,
): ShareCaptureHost {
  return {
    beginCapture: async (share) => {
      try {
        await send({ op: "begin_capture", share });
      } catch {
        // A host from before several shares: it remembers the last grant
      }
    },
    capabilities: async () => {
      try {
        return parseCapabilities(await send({ op: "caps" }));
      } catch {
        // A host that does not know the action says so with an error
        return undefined;
      }
    },
    prepareSystemAudio: async (share) => {
      try {
        const reply = (await send({
          op: "arm_system_audio",
          ...shareField(share),
        })) as {
          armed?: unknown;
        } | null;
        return reply?.armed === true;
      } catch {
        return false;
      }
    },
    shareStarted: async (share) => {
      try {
        await send({ op: "share_started", ...shareField(share) });
      } catch {
        // A host from before it arms for any share it granted
      }
    },
    shareEnded: async (share) => {
      try {
        await send({ op: "share_ended", ...shareField(share) });
      } catch {
        // A host from before it arms for any share it granted
      }
    },
    prepareRecapture: async (share) => {
      try {
        const reply = (await send({
          op: "arm_recapture",
          ...shareField(share),
        })) as {
          armed?: unknown;
        } | null;
        return reply?.armed === true;
      } catch {
        // A host from before it does not know the request
        return false;
      }
    },
    sharedSource: async (share) => {
      try {
        return parseSharedSource(
          await send({ op: "source", ...shareField(share) }),
        );
      } catch {
        return undefined;
      }
    },
    listApps: async () => {
      try {
        const reply = (await send({ op: "list_apps" })) as {
          supported?: unknown;
          apps?: unknown;
        } | null;
        return reply?.supported === true
          ? { supported: true, apps: parseShareApps(reply.apps) }
          : { supported: false, apps: [] };
      } catch {
        // A host from before single apps does not know the request
        return { supported: false, apps: [] };
      }
    },
    prepareAppAudio: async (app, share) => {
      try {
        const reply = (await send({
          op: "arm_app_audio",
          app,
          ...shareField(share),
        })) as {
          armed?: unknown;
          reason?: unknown;
        } | null;
        if (reply?.armed === true) return { armed: true };
        return {
          armed: false,
          reason: REFUSALS.has(reply?.reason)
            ? (reply!.reason as AppAudioRefusal)
            : "unsupported",
        };
      } catch {
        return { armed: false, reason: "unsupported" };
      }
    },
  };
}
