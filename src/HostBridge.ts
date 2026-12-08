/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { createContext, use } from "react";
import { filter, fromEvent, map, NEVER, type Observable, share } from "rxjs";
import {
  type IWidgetApiRequest,
  type IWidgetApiRequestData,
  WidgetApiToWidgetAction,
} from "matrix-widget-api";

import {
  ElementWidgetActions,
  type JoinCallData,
  type WidgetHelpers,
} from "./widget";
import {
  type CallActionState,
  type HostVoiceState,
  parseHostVoiceState,
} from "./state/callActions";
import { type HostCallState } from "./state/hostCallState";
import {
  createWidgetShareCapture,
  SHARE_CAPTURE_ACTION,
  type ShareCaptureHost,
} from "./shareCaptureHost";
import { type HostConnStats } from "./diagnostics/connStats";
import { type HostSounds, parseHostSounds } from "./state/callEventSounds";
import {
  type HostOverlayChannel,
  type OverlayEvent,
  parseOverlayEvent,
  parseOverlayPlacement,
} from "./state/hostOverlay";

// Note: these are type aliases rather than interfaces so that they satisfy the
// widget API's index-signature payload types.

/** The mute state Element Call and its host exchange. */
export type DeviceMuteState = {
  audio_enabled: boolean;
  video_enabled: boolean;
};

/**
 * A mute state change requested by the host. An absent field means "leave this
 * one as it is".
 */
export type DeviceMuteRequest = {
  audio_enabled?: boolean;
  video_enabled?: boolean;
};

/**
 * Something the host has asked of Element Call, which it is expected to
 * acknowledge.
 */
export interface HostRequest<Data, Reply = void> {
  data: Data;
  /** Acknowledges the request. Should be called exactly once. */
  reply(reply: Reply): void;
}

/**
 * Element Call's view of the application hosting it.
 *
 * Element Call can run as its own page, as a widget inside a Matrix client, or
 * as a component inside one. Only the last two give it a host, and each of
 * them reaches it by a different route — so everything Element Call needs from
 * whatever is hosting it goes through this interface, rather than being
 * expressed in terms of the widget API.
 *
 * This covers the interactions Element Call has with its host while running.
 * The Matrix client it talks to is supplied separately, at startup.
 */
export interface HostBridge {
  // What Element Call tells the host.

  /**
   * Asks the host to keep Element Call on screen (or stop doing so), so that a
   * call in progress is not torn down when the user navigates elsewhere.
   */
  setAlwaysOnScreen(alwaysOnScreen: boolean): Promise<void>;
  /** Tells the host that Element Call has finished loading. */
  contentLoaded(): Promise<void>;
  /** Tells the host that the user has joined the call. */
  notifyJoined(): Promise<void>;
  /** Tells the host that the user has hung up. */
  notifyHungUp(): Promise<void>;
  /** Tells the host the user's current audio and video mute state. */
  notifyDeviceMute(state: DeviceMuteState): Promise<void>;
  /**
   * Tells the host how the call stands: the user's own controls and who of
   * the members is speaking, muted or sharing. A host that does not know the
   * message rejects it, which is nothing to act on.
   */
  notifyCallState(state: HostCallState): Promise<void>;
  /**
   * Tells the host how the connection is, for its signal bars and, while it
   * asked for them, the details. Absent where there is no host; a host that
   * does not know the message rejects it, which is nothing to act on.
   */
  notifyConnStats?(stats: HostConnStats): Promise<void>;
  /**
   * Asks the host for the user's mute and deafen, which a host that keeps
   * them (InterCom) has also outside a call: the call is joined with them.
   * Resolves to undefined where there is no such host.
   */
  requestVoiceState(): Promise<HostVoiceState | undefined>;
  /**
   * Asks the host about the call's sounds: whether it plays the user's own
   * join and leave sounds itself, and for sound files of the user's to play
   * instead of the built-in ones (InterCom). Resolves to undefined where
   * there is no such host.
   */
  requestSounds(): Promise<HostSounds | undefined>;
  /**
   * Tells the host that the call played the sound of somebody else leaving,
   * so that a host that plays the user's own leave (InterCom) does not play
   * the same sound again when the user's own leave follows at once. A host
   * that does not know the message rejects it, which is nothing to act on.
   */
  notifyLeaveSoundPlayed(): Promise<void>;
  /**
   * Asks the host to close Element Call, and stops communicating with it. No
   * further calls should be made on this bridge afterwards.
   *
   * Absent when the host has no way to dismiss Element Call — standalone, the
   * user navigates away instead — so its presence is what tells the interface
   * whether to offer a close affordance.
   */
  close?(): Promise<void>;

  // What the host asks of Element Call.

  /** The host has changed the theme Element Call should use. */
  themeChange$: Observable<HostRequest<{ name?: string }>>;
  /** The host wants a preloaded Element Call to join the call now. */
  join$: Observable<HostRequest<JoinCallData>>;
  /** The host wants Element Call to leave the call. */
  hangUp$: Observable<HostRequest<Record<string, never>>>;
  /** The host wants to change, or read back, the device mute state. */
  deviceMute$: Observable<HostRequest<DeviceMuteRequest, DeviceMuteState>>;
  /**
   * The host passes on a call action from a shortcut of its own, which may
   * have been pressed outside its window: mute, deafen, camera.
   */
  callAction$: Observable<HostRequest<{ action?: unknown }, CallActionState>>;
  /**
   * The host's mute and deafen changed (its own buttons and shortcuts, which
   * also work without a call): the call takes them.
   */
  voiceState$: Observable<HostRequest<unknown, CallActionState>>;

  // What the host is, and is capable of.

  /**
   * Whether Element Call may offer to change the user's profile — their
   * display name and avatar. Only when the account is Element Call's own,
   * which is to say standalone: a widget's host and an application hosting
   * the component both signed the user in themselves, so the profile is theirs
   * to manage and Element Call must not offer to edit it.
   */
  readonly supportsProfileChanges: boolean;
  /** Whether the host permits Element Call to send and receive reactions. */
  readonly supportsReactions: boolean;
  /**
   * Whether the user may be put into a call unmuted on the strength of the
   * intent alone, when the lobby is skipped and so they get no chance to check
   * their devices first. A host that asked for the call on the user's behalf
   * has that much of their trust; standalone Element Call does not, and starts
   * them muted instead.
   */
  readonly allowJoinUnmutedViaIntent: boolean;
  /**
   * Fetches media on Element Call's behalf, for hosts that do not give it
   * direct access to the homeserver. Absent when Element Call should fetch
   * media itself using its own client.
   */
  downloadMedia?(mxcUri: string): Promise<Blob>;
  /**
   * Screen share audio from what plays into an output (a PipeWire/PulseAudio
   * sink), on hosts that can make a capture device of one: the InterCom
   * desktop app on Linux. Absent where there is no host to ask; a host that
   * does not know the request answers `listSinks` with `supported: false`.
   */
  shareAudio?: ShareAudioHost;
  /**
   * What the host's capture can do beyond the browser's picker: the system's
   * sound for a share that is on, and which screen is shared (Lattice's
   * desktop app). Absent where there is no host to ask.
   */
  shareCapture?: ShareCaptureHost;
  /**
   * The host's whole window for the call's dialogs, on hosts that keep the
   * call in a part of it (InterCom). Absent where there is no host to ask; a
   * host that does not know the request leaves the dialogs where they are.
   */
  overlay?: HostOverlayChannel;
  /**
   * The windows the call's tiles pop out into, where the host makes them
   * real windows of its own (Lattice's desktop app): kept above the others.
   * Absent where there is no host to ask.
   */
  popout?: PopoutHost;
}

/** What a host can do for the windows a tile pops out into. */
export interface PopoutHost {
  /** Whether it can keep a pop-out above other windows; false where it cannot say. */
  canStayOnTop(): Promise<boolean>;
  /**
   * Keeps the pop-out window of that name (see `popoutWindowName`) above
   * other windows, or lets it go back among them. Resolves with whether it
   * is above them now; false where the host has no such window of the call's.
   */
  setOnTop(windowName: string, onTop: boolean): Promise<boolean>;
}

/** The widget action of the pop-out requests, a contract with the host. */
export const POPOUT_ACTION = "io.intercom.popout";

/** The pop-out windows over the widget API, for a host that answers the action. */
export function createWidgetPopout(
  send: (data: IWidgetApiRequestData) => Promise<unknown>,
): PopoutHost {
  return {
    canStayOnTop: async () => {
      try {
        const reply = (await send({ op: "caps" })) as {
          onTop?: unknown;
        } | null;
        return reply?.onTop === true;
      } catch {
        // A host that does not know the action says so with an error
        return false;
      }
    },
    setOnTop: async (windowName, onTop) => {
      try {
        const reply = (await send({
          op: "on_top",
          name: windowName,
          on: onTop,
        })) as { onTop?: unknown } | null;
        return reply?.onTop === true;
      } catch {
        return false;
      }
    },
  };
}

/** An output whose sound could be shared. */
export interface ShareSink {
  name: string;
  description: string;
  /** The applications playing into it right now. */
  apps: string[];
  /** Whether the call itself plays into it: sharing it sends the call back. */
  ownPlayback: boolean;
  /**
   * What the capture device that already carries this output's sound is
   * called in the browser's device list, where there is one.
   */
  source?: string;
}

export interface ShareAudioHost {
  listSinks(): Promise<{ supported: boolean; sinks: ShareSink[] }>;
  /**
   * Makes a capture device of what plays into a sink.
   * @returns what the device is called in the browser's device list
   */
  prepareShareSource(sinkName: string): Promise<{ description: string }>;
  /**
   * Lets go of the device made for a sink, or of all that were made. Never
   * rejects.
   */
  releaseShareSource(sinkName?: string): Promise<void>;
}

/** The widget action of the share audio requests, a contract with the host. */
export const SHARE_AUDIO_ACTION = "io.intercom.share_audio";

function toShareSinks(value: unknown): ShareSink[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (sink): sink is Record<string, unknown> =>
        typeof sink === "object" &&
        sink !== null &&
        typeof (sink as ShareSink).name === "string",
    )
    .map((sink) => ({
      name: sink.name as string,
      description:
        typeof sink.description === "string" && sink.description
          ? sink.description
          : (sink.name as string),
      apps: Array.isArray(sink.apps)
        ? sink.apps.filter((app): app is string => typeof app === "string")
        : [],
      ownPlayback: sink.ownPlayback === true,
      ...(typeof sink.source === "string" &&
        sink.source && { source: sink.source }),
    }));
}

/** The widget action of the overlay requests, a contract with the host. */
export const OVERLAY_ACTION = "io.intercom.overlay";

/** The overlay over the widget API, for a host that answers the action. */
export function createWidgetOverlay(
  send: (data: IWidgetApiRequestData) => Promise<unknown>,
  requests$: Observable<HostRequest<unknown, Record<string, never>>>,
): HostOverlayChannel {
  return {
    open: async () => {
      try {
        return parseOverlayPlacement(await send({ op: "open" }));
      } catch {
        // A host that does not know the action says so with an error
        return undefined;
      }
    },
    close: async () => {
      try {
        await send({ op: "close" });
      } catch {
        // Nothing to be done about it from here
      }
    },
    events$: requests$.pipe(
      map((request) => {
        request.reply({});
        return parseOverlayEvent(request.data);
      }),
      filter((event): event is OverlayEvent => event !== undefined),
    ),
  };
}

/** Share audio over the widget API, for a host that answers the action. */
export function createWidgetShareAudio(
  send: (data: IWidgetApiRequestData) => Promise<unknown>,
): ShareAudioHost {
  return {
    listSinks: async () => {
      try {
        const reply = (await send({ op: "list" })) as {
          supported?: unknown;
          sinks?: unknown;
        } | null;
        return {
          supported: reply?.supported === true,
          sinks: toShareSinks(reply?.sinks),
        };
      } catch {
        // A host that does not know the action says so with an error
        return { supported: false, sinks: [] };
      }
    },
    prepareShareSource: async (sinkName) => {
      const reply = (await send({ op: "prepare", sink: sinkName })) as {
        description?: unknown;
      } | null;
      if (typeof reply?.description !== "string" || !reply.description)
        throw new Error("The host did not name the share's audio device");
      return { description: reply.description };
    },
    releaseShareSource: async (sinkName) => {
      try {
        await send({
          op: "release",
          ...(sinkName !== undefined && { sink: sinkName }),
        });
      } catch {
        // Nothing to be done about it from here
      }
    },
  };
}

/**
 * A bridge to nowhere, for when Element Call has no host — that is, when it is
 * running as its own page and talks to the homeserver directly.
 */
export const nullHostBridge: HostBridge = {
  setAlwaysOnScreen: async () => {},
  contentLoaded: async () => {},
  notifyJoined: async () => {},
  notifyHungUp: async () => {},
  notifyDeviceMute: async () => {},
  notifyCallState: async () => {},
  requestVoiceState: async () => await Promise.resolve(undefined),
  requestSounds: async () => await Promise.resolve(undefined),
  notifyLeaveSoundPlayed: async () => {},
  themeChange$: NEVER,
  join$: NEVER,
  hangUp$: NEVER,
  deviceMute$: NEVER,
  callAction$: NEVER,
  voiceState$: NEVER,
  // Standalone, the account is Element Call's own: it signed the user in, so
  // it may offer to change the profile.
  supportsProfileChanges: true,
  // Standalone Element Call reaches the homeserver itself, so nothing is
  // withholding these from it.
  supportsReactions: true,
  // Standalone, nobody vouched for the intent: it came from a URL, which is
  // not enough to switch the user's camera and microphone on unasked.
  allowJoinUnmutedViaIntent: false,
};

/** Bridges to a host that Element Call is a widget of. */
export function createWidgetHostBridge(widget: WidgetHelpers): HostBridge {
  const requests = <Data, Reply>(
    action: string,
  ): Observable<HostRequest<Data, Reply>> =>
    (
      fromEvent(widget.lazyActions, action) as Observable<
        CustomEvent<IWidgetApiRequest>
      >
    ).pipe(
      map((ev) => ({
        data: ev.detail.data as Data,
        // The widget API requires a reply for every request, and carries the
        // payload as a plain object, so an empty reply becomes {}.
        reply: (reply: Reply): void =>
          widget.api.transport.reply(ev.detail, reply ?? {}),
      })),
    );

  const send = async (
    action: ElementWidgetActions,
    data: IWidgetApiRequestData = {},
  ): Promise<void> => {
    await widget.api.transport.send(action, data);
  };

  return {
    setAlwaysOnScreen: async (alwaysOnScreen) => {
      await widget.api.setAlwaysOnScreen(alwaysOnScreen);
    },
    contentLoaded: async () => widget.api.sendContentLoaded(),
    notifyJoined: async () => send(ElementWidgetActions.JoinCall),
    notifyHungUp: async () => send(ElementWidgetActions.HangupCall),
    notifyDeviceMute: async (state) =>
      send(ElementWidgetActions.DeviceMute, state),
    notifyCallState: async (state) =>
      send(ElementWidgetActions.CallState, state),
    notifyConnStats: async (stats) =>
      send(ElementWidgetActions.ConnStats, stats),
    requestVoiceState: async () => {
      try {
        return parseHostVoiceState(
          await widget.api.transport.send(ElementWidgetActions.VoiceState, {}),
        );
      } catch {
        // A host that is not InterCom does not know the message
        return undefined;
      }
    },
    requestSounds: async () => {
      try {
        return parseHostSounds(
          await widget.api.transport.send(ElementWidgetActions.Sounds, {}),
        );
      } catch {
        // A host that is not InterCom does not know the message
        return undefined;
      }
    },
    notifyLeaveSoundPlayed: async () =>
      send(ElementWidgetActions.Sounds, { played: "leave" }),
    close: async () => {
      try {
        await send(ElementWidgetActions.Close);
      } finally {
        // Stop regardless of whether the host acknowledged the request. A host
        // that rejects or never answers would otherwise leave the messaging
        // live, and the close affordance doing nothing at all.
        widget.api.transport.stop();
      }
    },
    themeChange$: requests(WidgetApiToWidgetAction.ThemeChange),
    join$: requests(ElementWidgetActions.JoinCall),
    hangUp$: requests(ElementWidgetActions.HangupCall),
    deviceMute$: requests(ElementWidgetActions.DeviceMute),
    callAction$: requests(ElementWidgetActions.CallAction),
    voiceState$: requests(ElementWidgetActions.VoiceState),
    // The client we are a widget of signed the user in, so the profile is its
    // to manage
    supportsProfileChanges: false,
    // The client we are a widget of asked for this call on the user's behalf,
    // so its intent may be trusted to say whether they start unmuted
    allowJoinUnmutedViaIntent: true,
    // Element Call needs the host's permission to send reactions on its behalf.
    // Read on access rather than up front: the widget API negotiates its
    // capabilities asynchronously, and the bridge is built before that settles.
    get supportsReactions(): boolean {
      return (
        widget.api.hasCapability("org.matrix.msc2762.send.event:m.reaction") &&
        widget.api.hasCapability(
          "org.matrix.msc2762.send.event:m.room.redaction",
        ) &&
        widget.api.hasCapability(
          "org.matrix.msc2762.receive.event:m.reaction",
        ) &&
        widget.api.hasCapability(
          "org.matrix.msc2762.receive.event:m.room.redaction",
        )
      );
    },
    shareAudio: createWidgetShareAudio(async (data) =>
      widget.api.transport.send(SHARE_AUDIO_ACTION, data),
    ),
    shareCapture: createWidgetShareCapture(async (data) =>
      widget.api.transport.send(SHARE_CAPTURE_ACTION, data),
    ),
    popout: createWidgetPopout(async (data) =>
      widget.api.transport.send(POPOUT_ACTION, data),
    ),
    overlay: createWidgetOverlay(
      async (data) => widget.api.transport.send(OVERLAY_ACTION, data),
      requests<unknown, Record<string, never>>(
        ElementWidgetActions.Overlay,
      ).pipe(share()),
    ),
    downloadMedia: async (mxcUri) => {
      const { file } = await widget.api.downloadFile(mxcUri);
      if (file instanceof Blob) return file;
      if (typeof file === "string")
        // it is a base64 string
        return new Blob([Uint8Array.from(atob(file), (c) => c.charCodeAt(0))]);
      throw new Error(
        `Downloaded file format is not supported: ${typeof file}`,
      );
    },
  };
}

const HostBridgeContext = createContext<HostBridge | null>(null);

export const HostBridgeProvider = HostBridgeContext.Provider;

/**
 * The application hosting Element Call.
 *
 * Defaults to {@link nullHostBridge}, so that tests and stories, which have no
 * host, need no provider.
 */
export const useHostBridge = (): HostBridge =>
  use(HostBridgeContext) ?? nullHostBridge;
