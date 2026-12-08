/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { type ReactNode } from "react";

import { EditStreamDialog, ScreenShareDialog } from "./ScreenShareDialog";
import {
  HostBridgeProvider,
  nullHostBridge,
  type ShareAudioHost,
} from "../HostBridge";
import {
  screenShareAudioMix,
  screenShareAudioSource,
  screenShareConfigured,
  screenShareCustomBitrate,
  screenShareCustomFramerate,
  screenSharePreset,
} from "../settings/settings";
import { shareAudioMixStatus$ } from "../state/shareAudioMixer";
import {
  liveShareAudio$,
  shareCaptureCapabilities$,
} from "../state/shareAudioLive";
import { type LiveShareControls, liveShare$ } from "../state/liveShare";
import { setServerShareBudget } from "../state/egressBudget";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { type ShareApp, type ShareCaptureHost } from "../shareCaptureHost";
import { mockMediaDevices } from "../utils/test";
import { constant } from "../state/Behavior";

const devices = mockMediaDevices({
  audioInput: {
    available$: constant(
      new Map([["mic", { type: "name", name: "Microphone" }]]),
    ),
    selected$: constant(undefined),
    select(): void {},
  } as never,
  // What the microphone list leaves out
  shareAudioSources$: constant(
    new Map([
      ["d-music", { type: "name", name: "InterCom-Share-Music" }],
      ["d-phone", { type: "name", name: "InterCom-Share-Phone" }],
    ]),
  ) as never,
});

const sinks = [
  {
    name: "virtual-music",
    description: "Virtual Music",
    apps: ["Spotify", "mpv"],
    ownPlayback: false,
    // The user's own remap already carries this output
    source: "InterCom-Share-Music",
  },
  {
    name: "virtual-discord",
    description: "Virtual Discord",
    apps: ["InterCom"],
    ownPlayback: true,
  },
];

function host(supported = true): ShareAudioHost {
  return {
    listSinks: vi
      .fn()
      .mockResolvedValue({ supported, sinks: supported ? sinks : [] }),
    prepareShareSource: vi
      .fn()
      .mockImplementation(async (sink: string) =>
        Promise.resolve({ description: `Lattice share: ${sink}` }),
      ),
    releaseShareSource: vi.fn().mockResolvedValue(undefined),
  };
}

function renderDialog(
  shareAudio: ShareAudioHost | undefined,
  props: { onDismiss?: () => void; onShare?: () => void; live?: boolean } = {},
): void {
  const wrap = (children: ReactNode): ReactNode => (
    <TooltipProvider>
      <MediaDevicesContext value={devices}>
        <HostBridgeProvider value={{ ...nullHostBridge, shareAudio }}>
          {children}
        </HostBridgeProvider>
      </MediaDevicesContext>
    </TooltipProvider>
  );
  if (props.live) {
    render(wrap(<EditStreamDialog open={true} onDismiss={vi.fn()} />));
    return;
  }
  render(
    wrap(
      <ScreenShareDialog
        open={true}
        onDismiss={props.onDismiss ?? vi.fn()}
        onShare={props.onShare ?? vi.fn()}
      />,
    ),
  );
}

describe("the share dialog's audio sources", () => {
  beforeEach(() => {
    screenShareAudioSource.setValue("system");
    screenShareAudioMix.setValue([]);
    shareAudioMixStatus$.next({});
  });
  afterEach(() => {
    screenShareAudioSource.setValue("system");
    screenShareAudioMix.setValue([]);
    shareAudioMixStatus$.next({});
  });

  const pickMix = async (
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<void> => {
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    await screen.findByTestId("screenshare_audio_group_outputs");
  };

  it("lists the host's outputs with what plays into them, the share sources and the inputs", async () => {
    const user = userEvent.setup();
    renderDialog(host());
    await pickMix(user);
    const group = screen.getByTestId("screenshare_audio_group_outputs");
    expect(group).toHaveTextContent("Apps and outputs");
    expect(
      screen.getByRole("checkbox", { name: /^Virtual Music/ }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", {
        name: /^Virtual Discord \(this call plays here\)/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Microphone" })).toBeVisible();
    // The input that carries a listed output is that output, listed once;
    // one that carries something else is a source of its own
    expect(
      screen.queryByRole("checkbox", { name: "InterCom-Share-Music" }),
    ).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "InterCom-Share-Phone" }),
    ).toBeInTheDocument();
  });

  it.each([
    ["the host has no way to share an output", host(false)],
    ["there is no host", undefined],
  ])(
    "has no outputs to offer when %s, only devices",
    async (_why, shareAudio) => {
      const user = userEvent.setup();
      renderDialog(shareAudio);
      await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
      if (shareAudio)
        await waitFor(() => expect(shareAudio.listSinks).toHaveBeenCalled());
      expect(
        screen.queryByTestId("screenshare_audio_group_outputs"),
      ).toBeNull();
      expect(
        screen.getByRole("checkbox", { name: "InterCom-Share-Music" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("checkbox", { name: "Microphone" }),
      ).toBeVisible();
    },
  );

  it("mixes several ticked sources, each with a gain and a mute, and keeps them", async () => {
    const user = userEvent.setup();
    renderDialog(host());
    await waitFor(() =>
      expect(screen.queryByTestId("screenshare_audio_sources")).toBeNull(),
    );
    await pickMix(user);
    await user.click(screen.getByRole("checkbox", { name: /^Virtual Music/ }));
    await user.click(
      screen.getByRole("checkbox", { name: "InterCom-Share-Phone" }),
    );
    expect(screenShareAudioSource.getValue()).toBe("mix");
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "sink:virtual-music", gain: 1, muted: false },
      { id: "d-phone", gain: 1, muted: false },
    ]);

    const slider = screen.getByRole("slider", {
      name: "Volume of InterCom-Share-Phone",
    });
    expect(slider).toHaveAttribute("max", "200");
    fireEvent.change(slider, { target: { value: "150" } });
    await user.click(
      screen.getByRole("button", {
        name: "Mute Virtual Music",
      }),
    );
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "sink:virtual-music", gain: 1, muted: true },
      { id: "d-phone", gain: 1.5, muted: false },
    ]);

    await user.click(screen.getByRole("checkbox", { name: /^Virtual Music/ }));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "d-phone", gain: 1.5, muted: false },
    ]);
  });

  it("ticking a source chooses the mix", async () => {
    const user = userEvent.setup();
    // What an older version left behind: a source picked under another mode
    screenShareAudioSource.setValue("none");
    renderDialog(host());
    expect(screen.queryByTestId("screenshare_audio_sources")).toBeNull();
    await pickMix(user);
    await user.click(screen.getByRole("checkbox", { name: "Microphone" }));
    expect(screenShareAudioSource.getValue()).toBe("mix");
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "mic", gain: 1, muted: false },
    ]);
  });

  it("keeps the mix while the mode is another, to come back to", async () => {
    const user = userEvent.setup();
    screenShareAudioSource.setValue("mix");
    screenShareAudioMix.setValue([{ id: "mic", gain: 1.4, muted: false }]);
    renderDialog(host());
    await user.click(screen.getByRole("radio", { name: "No audio" }));
    // The list is only there for the mix
    expect(screen.queryByTestId("screenshare_audio_sources")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "System audio" }));
    expect(screen.getByRole("radio", { name: "System audio" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "mic", gain: 1.4, muted: false },
    ]);
    expect(screen.getByRole("checkbox", { name: "Microphone" })).toBeChecked();
  });

  it("finds sources by their name or by an app playing into them", async () => {
    const user = userEvent.setup();
    renderDialog(host());
    await pickMix(user);
    await user.type(
      screen.getByRole("searchbox", { name: "Search sources and apps" }),
      "spotify",
    );
    expect(
      screen.getByRole("checkbox", { name: /^Virtual Music/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Microphone" })).toBeNull();
    // "All" takes what the search shows, and nothing else
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "sink:virtual-music", gain: 1, muted: false },
    ]);
    await user.clear(
      screen.getByRole("searchbox", { name: "Search sources and apps" }),
    );
    expect(screen.getByTestId("screenshare_audio_count")).toHaveTextContent(
      "1 of 4",
    );
    await user.click(screen.getByRole("button", { name: "None" }));
    expect(screenShareAudioMix.getValue()).toEqual([]);
  });

  it("offers what to optimise for as cards, and says what the share will be", async () => {
    const user = userEvent.setup();
    screenSharePreset.setValue("sharp");
    screenShareCustomFramerate.setValue(0);
    renderDialog(host());
    expect(screen.getByRole("radio", { name: /Text \/ sharp/ })).toBeChecked();
    expect(screen.getByTestId("screenshare_summary")).toHaveTextContent(
      "Text / sharp · Auto (max 1440p) · 30 fps · System audio",
    );
    await user.click(screen.getByRole("radio", { name: /Motion \/ smooth/ }));
    expect(screenSharePreset.getValue()).toBe("motion");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Frame rate" }),
      "120",
    );
    expect(screenShareCustomFramerate.getValue()).toBe(120);
    await pickMix(user);
    await user.click(screen.getByRole("checkbox", { name: "Microphone" }));
    expect(screen.getByTestId("screenshare_summary")).toHaveTextContent(
      "Motion / smooth · Auto (max 1440p) · 120 fps · 1 audio source",
    );
    screenSharePreset.setValue("sharp");
    screenShareCustomFramerate.setValue(0);
  });

  it("reads the one source an older version stored as a mix of one", async () => {
    screenShareAudioSource.setValue("sink:virtual-music");
    renderDialog(host());
    await waitFor(() => expect(screenShareAudioSource.getValue()).toBe("mix"));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "sink:virtual-music", gain: 1, muted: false },
    ]);
    expect(
      await screen.findByRole("checkbox", {
        name: /^Virtual Music/,
      }),
    ).toBeChecked();
  });

  it("keeps listing a picked source that is not there, so it can be dropped", async () => {
    const user = userEvent.setup();
    screenShareAudioSource.setValue("mix");
    screenShareAudioMix.setValue([{ id: "sink:gone", gain: 1, muted: false }]);
    renderDialog(host());
    const gone = await screen.findByRole("checkbox", { name: "gone" });
    expect(gone).toBeChecked();
    await user.click(gone);
    expect(screenShareAudioMix.getValue()).toEqual([]);
  });

  it("warns of an echo for the output the call itself plays into", async () => {
    const user = userEvent.setup();
    renderDialog(host());
    await pickMix(user);
    expect(screen.getByTestId("screenshare_audio_hint")).toHaveAttribute(
      "data-warning",
      "false",
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: /^Virtual Discord \(this call plays here\)/,
      }),
    );
    const warning = await screen.findByText(/would hear themselves back/);
    expect(warning).toHaveAttribute("data-warning", "true");
  });

  it("starts the share with the choices as they are", async () => {
    const user = userEvent.setup();
    const onShare = vi.fn();
    renderDialog(host(), { onShare });
    screenShareConfigured.setValue(false);
    await user.click(screen.getByTestId("screenshare_start"));
    expect(onShare).toHaveBeenCalled();
    // From here on the share button needs no dialog
    expect(screenShareConfigured.getValue()).toBe(true);
    screenShareConfigured.setValue(false);
  });
});

describe("the sources of the share that is on", () => {
  beforeEach(() => {
    screenShareAudioSource.setValue("mix");
    screenShareAudioMix.setValue([{ id: "mic", gain: 1, muted: false }]);
  });
  afterEach(() => {
    screenShareAudioSource.setValue("system");
    screenShareAudioMix.setValue([]);
    shareAudioMixStatus$.next({});
    liveShareAudio$.next(null);
    shareCaptureCapabilities$.next(undefined);
  });

  it("can be added to, taken from and balanced", async () => {
    liveShareAudio$.next("mix");
    const user = userEvent.setup();
    renderDialog(host(), { live: true });
    await screen.findByTestId("screenshare_audio_group_outputs");
    await user.click(screen.getByRole("checkbox", { name: /^Virtual Music/ }));
    await user.click(screen.getByRole("checkbox", { name: "Microphone" }));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "sink:virtual-music", gain: 1, muted: false },
    ]);
  });

  it("says in one sentence why the system's sound needs a new share where the host cannot capture it again", () => {
    liveShareAudio$.next("mix");
    renderDialog(host(), { live: true });
    const system = screen.getByRole("radio", { name: "System audio" });
    expect(system).toBeDisabled();
    const note = screen.getByTestId("screenshare_audio_new_share");
    expect(note).toHaveTextContent(/stop sharing and share again/);
    expect(system).toHaveAttribute("aria-describedby", note.id);
  });

  it("switches to the system's sound on Windows, where the host captures it again", async () => {
    liveShareAudio$.next("none");
    shareCaptureCapabilities$.next({
      platform: "windows",
      systemAudio: "live",
      appAudio: false,
    });
    screenShareAudioSource.setValue("none");
    const user = userEvent.setup();
    renderDialog(undefined, { live: true });
    const system = screen.getByRole("radio", { name: "System audio" });
    expect(system).toBeEnabled();
    expect(screen.queryByTestId("screenshare_audio_new_share")).toBeNull();
    await user.click(system);
    expect(screenShareAudioSource.getValue()).toBe("system");
    expect(screen.getByTestId("screenshare_audio_hint")).toHaveTextContent(
      /turned off and on again while you share/,
    );
  });

  it("says that only input devices can be chosen on Windows", async () => {
    liveShareAudio$.next("picker");
    shareCaptureCapabilities$.next({
      platform: "windows",
      systemAudio: "live",
      appAudio: false,
    });
    screenShareAudioSource.setValue("system");
    const user = userEvent.setup();
    renderDialog(undefined, { live: true });
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    expect(screen.getByTestId("screenshare_audio_hint")).toHaveTextContent(
      /Single apps cannot be picked on this system/,
    );
    expect(screen.queryByTestId("screenshare_audio_group_outputs")).toBeNull();
  });

  it("does not offer the system's sound on the Linux desktop, whose picker gives none", () => {
    liveShareAudio$.next("mix");
    shareCaptureCapabilities$.next({
      platform: "linux",
      systemAudio: "none",
      appAudio: true,
    });
    renderDialog(host(), { live: true });
    expect(screen.queryByRole("radio", { name: "System audio" })).toBeNull();
    expect(screen.queryByTestId("screenshare_audio_new_share")).toBeNull();
  });

  it("can take the picker's sound away from a share that has it", async () => {
    liveShareAudio$.next("picker");
    screenShareAudioSource.setValue("system");
    const user = userEvent.setup();
    renderDialog(host(), { live: true });
    expect(
      screen.getByText(/takes it away until you share again/),
    ).toBeVisible();
    expect(screen.queryByTestId("screenshare_audio_sources")).toBeNull();
    const none = screen.getByRole("radio", { name: "No audio" });
    expect(none).toBeEnabled();
    await user.click(none);
    expect(screenShareAudioSource.getValue()).toBe("none");
  });
});

describe("the Edit stream dialog", () => {
  const controls = (
    state: Partial<LiveShareControls> = {},
  ): LiveShareControls => ({
    source: {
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
    },
    canRotate: true,
    rotation: 270,
    detected: { rotation: 270, via: "display" },
    chosen: false,
    changing: false,
    quality: { preset: "sharp", resolution: "auto", framerate: 0 },
    qualityBusy: false,
    error: null,
    changeSource: vi.fn(),
    setRotation: vi.fn(),
    setQuality: vi.fn(),
    ...state,
  });
  beforeEach(() => liveShareAudio$.next("mix"));
  afterEach(() => {
    liveShare$.next(null);
    liveShareAudio$.next(null);
  });

  it("says what is shared and offers another window or screen in its place", async () => {
    const live = controls();
    liveShare$.next(live);
    const user = userEvent.setup();
    renderDialog(host(), { live: true });
    expect(screen.getByRole("heading", { name: "Edit stream" })).toBeVisible();
    expect(screen.getByTestId("share_source")).toHaveTextContent(
      "Screen: Side",
    );
    await user.click(
      screen.getByRole("button", { name: "Change window or screen" }),
    );
    expect(live.changeSource).toHaveBeenCalledTimes(1);
  });

  it("waits while the picker is open, and says so where the new source failed", () => {
    liveShare$.next(controls({ changing: true, error: "change" }));
    renderDialog(host(), { live: true });
    expect(screen.getByRole("button", { name: "Choosing…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByText(/stream goes on as it was/)).toHaveAttribute(
      "data-warning",
      "true",
    );
  });

  it("offers to turn a screen, with what was found out as auto", async () => {
    const live = controls();
    liveShare$.next(live);
    const user = userEvent.setup();
    renderDialog(host(), { live: true });
    expect(screen.getByRole("radio", { name: "Auto (270°)" })).toBeChecked();
    expect(screen.getByText(/turned 270° for the viewers/)).toBeVisible();
    await user.click(screen.getByRole("radio", { name: "90°" }));
    expect(live.setRotation).toHaveBeenCalledWith(90);
  });

  it("shows the user's own turn as chosen", () => {
    liveShare$.next(controls({ chosen: true, rotation: 90 }));
    renderDialog(host(), { live: true });
    expect(screen.getByRole("radio", { name: "90°" })).toBeChecked();
    expect(screen.getByText(/remembered for this screen/)).toBeVisible();
  });

  it("changes the quality of the share while it runs, as the share dialog has it", async () => {
    const live = controls();
    liveShare$.next(live);
    screenSharePreset.setValue("low");
    const user = userEvent.setup();
    renderDialog(host(), { live: true });
    const quality = screen.getByTestId("share_quality");
    expect(quality).toHaveTextContent("Quality");
    // The share's own, not the share dialog's for the next share
    expect(screen.getByRole("radio", { name: "Text / sharp" })).toBeChecked();
    expect(quality).toHaveTextContent(/viewers keep watching/);
    await user.click(screen.getByRole("radio", { name: "Motion / smooth" }));
    expect(live.setQuality).toHaveBeenCalledWith({ preset: "motion" });
    await user.selectOptions(screen.getByLabelText("Resolution"), "1080p");
    expect(live.setQuality).toHaveBeenCalledWith({ resolution: "1080p" });
    await user.selectOptions(screen.getByLabelText("Frame rate"), "60");
    expect(live.setQuality).toHaveBeenCalledWith({ framerate: 60 });
    // The share dialog's choices stay as they were
    expect(screenSharePreset.getValue()).toBe("low");
    screenSharePreset.setValue("sharp");
  });

  it("sends Low bandwidth at 720p, and says what the capture gives or that the change failed", () => {
    liveShare$.next(
      controls({
        quality: { preset: "low", resolution: "auto", framerate: 0 },
        qualityLimit: 30,
      }),
    );
    renderDialog(host(), { live: true });
    expect(screen.getByLabelText("Resolution")).toBeDisabled();
    expect(screen.getByLabelText("Resolution")).toHaveDisplayValue("720p");
    expect(screen.getByLabelText("Frame rate")).toHaveDisplayValue(
      "Auto (15 fps)",
    );
    expect(screen.getByTestId("share_quality_note")).toHaveTextContent(
      "at most 30 fps",
    );
    // Said, not alarmed: the stream runs, only lower than asked
    expect(screen.getByTestId("share_quality_note")).toHaveAttribute(
      "data-warning",
      "false",
    );
    act(() => liveShare$.next(controls({ error: "quality" })));
    expect(screen.getByTestId("share_quality_note")).toHaveTextContent(
      "could not be changed",
    );
    expect(screen.getByTestId("share_quality_note")).toHaveAttribute(
      "data-warning",
      "true",
    );
  });

  it("offers no turn for a window", () => {
    liveShare$.next(
      controls({
        source: { kind: "window", name: "Notes", displays: [] },
        canRotate: false,
        rotation: 0,
        detected: { rotation: 0, via: "display" },
      }),
    );
    renderDialog(host(), { live: true });
    expect(screen.getByTestId("share_source")).toHaveTextContent(
      "Window: Notes",
    );
    expect(screen.queryByTestId("share_rotation")).toBeNull();
  });
});

describe("single apps on Windows", () => {
  const icon = "data:image/png;base64,iVBORw0KGgo=";
  const apps: ShareApp[] = [
    { key: "tunebox.exe", name: "Tunebox", windows: ["Song - Tunebox"], icon },
    { key: "starcourier.exe", name: "StarCourier", windows: ["Star Courier"] },
  ];
  function capture(listed: ShareApp[] | null = apps): ShareCaptureHost {
    return {
      capabilities: vi.fn(),
      prepareSystemAudio: vi.fn(),
      sharedSource: vi.fn(),
      ...(listed !== null && {
        listApps: vi.fn().mockResolvedValue({ supported: true, apps: listed }),
        prepareAppAudio: vi.fn(),
      }),
    };
  }
  function renderWindows(shareCapture: ShareCaptureHost, live = false): void {
    const wrap = (children: ReactNode): ReactNode => (
      <TooltipProvider>
        <MediaDevicesContext value={devices}>
          <HostBridgeProvider value={{ ...nullHostBridge, shareCapture }}>
            {children}
          </HostBridgeProvider>
        </MediaDevicesContext>
      </TooltipProvider>
    );
    render(
      wrap(
        live ? (
          <EditStreamDialog open={true} onDismiss={vi.fn()} />
        ) : (
          <ScreenShareDialog
            open={true}
            onDismiss={vi.fn()}
            onShare={vi.fn()}
          />
        ),
      ),
    );
  }
  beforeEach(() => {
    screenShareAudioSource.setValue("system");
    screenShareAudioMix.setValue([]);
    shareCaptureCapabilities$.next({
      platform: "windows",
      systemAudio: "live",
      appAudio: true,
    });
  });
  afterEach(() => {
    screenShareAudioSource.setValue("system");
    screenShareAudioMix.setValue([]);
    shareAudioMixStatus$.next({});
    shareCaptureCapabilities$.next(undefined);
    liveShareAudio$.next(null);
    liveShare$.next(null);
  });

  it("lists the apps with their icons and windows, the shared window's app first and ticked", async () => {
    const user = userEvent.setup();
    renderWindows(capture());
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    const group = await screen.findByTestId("screenshare_audio_group_apps");
    expect(group).toHaveTextContent("Apps");
    await waitFor(() => expect(group).toHaveTextContent("Tunebox"));
    const boxes = Array.from(
      group.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
    );
    expect(boxes.map((b) => b.closest("label")?.textContent)).toEqual([
      expect.stringMatching(/^App of the shared window/),
      "TuneboxSong - Tunebox",
      "StarCourierStar Courier",
    ]);
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
    expect(group.querySelector("img")).toHaveAttribute("src", icon);
    expect(screen.getByTestId("screenshare_audio_hint")).toHaveTextContent(
      /Each app is heard with the programs it starts/,
    );
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "app:*", gain: 1, muted: false },
    ]);

    await user.click(screen.getByRole("checkbox", { name: /^Tunebox/ }));
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "app:*", gain: 1, muted: false },
      { id: "app:tunebox.exe", gain: 1, muted: false },
    ]);
    expect(screenShareAudioSource.getValue()).toBe("mix");
  });

  it("keeps a mix that was chosen before, without adding the shared window's app", async () => {
    screenShareAudioMix.setValue([
      { id: "app:starcourier.exe", gain: 0.5, muted: false },
    ]);
    const user = userEvent.setup();
    renderWindows(capture());
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    await screen.findByTestId("screenshare_audio_group_apps");
    expect(screenShareAudioMix.getValue()).toEqual([
      { id: "app:starcourier.exe", gain: 0.5, muted: false },
    ]);
  });

  it("says that single apps need a newer Windows, and offers the inputs", async () => {
    shareCaptureCapabilities$.next({
      platform: "windows",
      systemAudio: "live",
      appAudio: false,
      appAudioReason: "os-version",
    });
    const user = userEvent.setup();
    renderWindows(capture());
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    expect(screen.getByTestId("screenshare_audio_hint")).toHaveTextContent(
      /Single apps need Windows 10 version 2004 or later/,
    );
    expect(screen.queryByTestId("screenshare_audio_group_apps")).toBeNull();
    expect(screenShareAudioMix.getValue()).toEqual([]);
  });

  it("says what the shared window's app is while a window is shared, and that a screen has none", async () => {
    screenShareAudioSource.setValue("mix");
    screenShareAudioMix.setValue([{ id: "app:*", gain: 1, muted: false }]);
    liveShareAudio$.next("mix");
    const share = {
      canRotate: false,
      rotation: 0,
      detected: { rotation: 0, via: "display" },
      chosen: false,
      changing: false,
      error: null,
      changeSource: vi.fn(),
      setRotation: vi.fn(),
    } as unknown as LiveShareControls;
    liveShare$.next({
      ...share,
      source: { kind: "window", name: "Notes", displays: [] },
    });
    renderWindows(capture(), true);
    const group = await screen.findByTestId("screenshare_audio_group_apps");
    expect(group).toHaveTextContent("Now: Notes");

    liveShare$.next({
      ...share,
      source: { kind: "screen", name: "Screen 1", displays: [] },
    } as LiveShareControls);
    shareAudioMixStatus$.next({ "app:*": "inactive" });
    await waitFor(() =>
      expect(group).toHaveTextContent(
        "Nothing to hear while a screen is shared",
      ),
    );
    expect(
      screen
        .getByRole("checkbox", { name: /^App of the shared window/ })
        .closest("[data-status]"),
    ).toHaveAttribute("data-status", "inactive");
    // Nothing failed: no hint to retry
    expect(screen.getByTestId("screenshare_audio_hint")).not.toHaveTextContent(
      /could not be opened/,
    );
  });

  it("offers no apps where the desktop app is from before them", async () => {
    const user = userEvent.setup();
    renderWindows(capture(null));
    await user.click(screen.getByRole("radio", { name: "Chosen sources" }));
    expect(screen.queryByTestId("screenshare_audio_group_apps")).toBeNull();
    expect(screenShareAudioMix.getValue()).toEqual([]);
  });
});

describe("the server's budget in the share dialog", () => {
  beforeEach(() => {
    screenSharePreset.setValue("sharp");
    screenShareCustomBitrate.setValue(20);
  });
  afterEach(() => {
    setServerShareBudget(null);
    screenShareCustomBitrate.setValue(0);
  });

  it("says what the server limits the share to with the viewers there are", () => {
    // 20 Mbit/s for 4 viewers: 5 each, below the 20 asked for, less the
    // 0.192 of the share's sound
    setServerShareBudget({ mbps: 20, viewers: 4 });
    renderDialog(host());
    expect(screen.getByTestId("screenshare_server_limit")).toHaveTextContent(
      "Limited by the server to 4.8 Mbps",
    );
    // The configuration's warning is not the server's to give
    expect(screen.queryByText(/ignores the server's budget/)).toBeNull();
  });

  it("counts the camera that is on beside the share", () => {
    // 5 Mbit/s a viewer less the sound: 4.808. In proportion to the 20
    // asked for, a 1.7 Mbit/s 720p camera would get 0.38, below its 0.67
    // floor: it keeps the floor and the share gets the rest
    setServerShareBudget({
      mbps: 20,
      viewers: 4,
      camera: { chosen: 1_700_000, pixels: 1280 * 720 },
    });
    renderDialog(host());
    expect(screen.getByTestId("screenshare_server_limit")).toHaveTextContent(
      "Limited by the server to 4.1 Mbps",
    );
  });

  it("says nothing where the server's budget leaves the share alone", () => {
    setServerShareBudget({ mbps: 300, viewers: 2 });
    renderDialog(host());
    expect(screen.queryByTestId("screenshare_server_limit")).toBeNull();
  });

  it("says nothing without the server's budget", () => {
    renderDialog(host());
    expect(screen.queryByTestId("screenshare_server_limit")).toBeNull();
  });
});
