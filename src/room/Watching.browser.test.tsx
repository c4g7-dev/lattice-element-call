/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject } from "rxjs";
import { ClientEvent, EventType, MatrixEvent } from "matrix-js-sdk";
import { type CallMembership } from "matrix-js-sdk/lib/matrixrtc";

import { InCallView } from "./InCallView";
import {
  mockAudioTrack,
  mockMatrixRoomMember,
  mockMediaDevices,
  mockMuteStates,
  mockRtcMembership,
  type MockTracks,
  mockVideoTrack,
} from "../utils/test";
import { getBasicCallViewModelEnvironment } from "../utils/test-viewmodel";
import { localRtcMember } from "../utils/test-fixtures";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import { E2eeType } from "../e2ee/e2eeType";
import {
  encodeWatching,
  WATCHING_EVENT_TYPE,
} from "../state/watching/watchProtocol";
import { watchStreamsAutomatically } from "../settings/settings";

/**
 * Four people in a call, made up: Jordan shares a screen. The share is not
 * received here until Watch stream is pressed, and the count of those who
 * watch follows what the others say.
 */
const jordan = mockRtcMembership("@jordan:example.org", "JORDANPC");
const sam = mockRtcMembership("@sam:example.org", "SAMPHONE");
const avery = mockRtcMembership("@avery:example.org", "AVERYPC");

const roomMembers = [
  mockMatrixRoomMember(localRtcMember, { rawDisplayName: "Riley Quinn" }),
  mockMatrixRoomMember(jordan, { rawDisplayName: "Jordan Lake" }),
  mockMatrixRoomMember(sam, { rawDisplayName: "Sam Rivers" }),
  mockMatrixRoomMember(avery, { rawDisplayName: "Avery Stone" }),
];

/** A screen of a few coloured blocks, redrawn so that frames keep coming. */
function fakeScreen(): MediaStream {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext("2d")!;
  const draw = (): void => {
    context.fillStyle = "#1e1e24";
    context.fillRect(0, 0, 1280, 720);
    context.fillStyle = "#3d6fd9";
    context.fillRect(80, 80, 500, 300);
    context.fillStyle = "#e0a030";
    context.fillRect(640, 160, 520, 420);
    context.fillStyle = `rgb(${Date.now() % 255},0,0)`;
    context.fillRect(0, 0, 2, 2);
  };
  draw();
  const timer = setInterval(draw, 66);
  const stream = canvas.captureStream(15);
  onTestFinished(() => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
  });
  return stream;
}

describe("a screen share in a call of four", () => {
  let root: HTMLElement;

  beforeEach(async () => {
    await page.viewport(1100, 700);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    watchStreamsAutomatically.setValue(false);
  });

  afterEach(() => {
    root.remove();
    document.body.removeAttribute("data-element-call-root");
  });

  it("is received only once watched, and shows who watches", async () => {
    const screen = fakeScreen();
    const shareSubscribed = vi.fn();
    const shareAudioSubscribed = vi.fn();
    const shareVideo = mockVideoTrack({
      id: "jordan-screen",
      source: "screenShare",
      setSubscribed: shareSubscribed,
      attach: (el: HTMLMediaElement) => {
        el.srcObject = screen;
      },
    });
    const jordanTracks$ = new BehaviorSubject<MockTracks>([
      mockAudioTrack({ id: "jordan-mic" }),
      shareVideo,
      mockAudioTrack({
        id: "jordan-screen-audio",
        source: "screenShareAudio",
        setSubscribed: shareAudioSubscribed,
      }),
    ]);
    const mediaDevices = mockMediaDevices({});
    const { vm, footerVm, developerSettingsVm, rtcSession } =
      getBasicCallViewModelEnvironment(
        roomMembers,
        [localRtcMember, jordan, sam, avery],
        mediaDevices,
        {},
        undefined,
        (membership: CallMembership) =>
          membership.userId === jordan.userId
            ? jordanTracks$
            : new BehaviorSubject<MockTracks>([
                mockAudioTrack({ id: `${membership.userId}-mic` }),
              ]),
      );
    rtcSession.joined = true;
    const client = rtcSession.room.client;

    /** Someone in the call says what they watch, as an encrypted to-device message. */
    const says = (
      from: CallMembership,
      ...watching: CallMembership[]
    ): void => {
      const event = new MatrixEvent({
        type: WATCHING_EVENT_TYPE,
        sender: from.userId,
        content: encodeWatching(
          rtcSession.room.roomId,
          { userId: from.userId, deviceId: from.deviceId },
          watching.map((m) => ({
            userId: m.userId,
            deviceId: m.deviceId,
            share: 1,
          })),
        ),
      });
      event.makeEncrypted(EventType.RoomMessageEncrypted, {}, "", "");
      client.emit(ClientEvent.ToDeviceEvent, event);
    };

    render(
      <BrowserRouter>
        <MediaDevicesContext value={mediaDevices}>
          <ReactionsSenderProvider
            vm={vm}
            rtcSession={rtcSession.asMockedSession()}
          >
            <TooltipProvider>
              <InCallView
                client={client}
                rtcSession={rtcSession.asMockedSession()}
                muteStates={mockMuteStates()}
                vm={vm}
                footerVm={footerVm}
                developerSettingsVm={developerSettingsVm}
                matrixInfo={{
                  userId: localRtcMember.userId,
                  displayName: "Riley Quinn",
                  avatarUrl: "",
                  roomId: rtcSession.room.roomId,
                  roomName: "Design review",
                  roomAlias: null,
                  roomAvatar: null,
                  e2eeSystem: { kind: E2eeType.NONE },
                }}
                matrixRoom={rtcSession.room}
                onShareClick={null}
              />
            </TooltipProvider>
          </ReactionsSenderProvider>
        </MediaDevicesContext>
      </BrowserRouter>,
      { container: root },
    );

    // Not watched: nothing of it is asked for, and no picture of it is drawn
    await expect
      .element(page.getByText("Jordan Lake is streaming"))
      .toBeVisible();
    expect(shareSubscribed).toHaveBeenLastCalledWith(false);
    expect(shareAudioSubscribed).toHaveBeenLastCalledWith(false);
    expect(shareSubscribed).not.toHaveBeenCalledWith(true);
    // The share's tile shows its picture: the element is there either way
    const showsScreen = (): boolean =>
      [...document.querySelectorAll("video")].some(
        (v) => v.srcObject === screen && getComputedStyle(v).display !== "none",
      );
    expect(showsScreen()).toBe(false);
    expect(document.querySelector("[data-testid='share_viewers']")).toBeNull();

    // Sam watches: the count appears, with Sam's name
    says(sam, jordan);
    says(avery);
    await expect
      .element(page.getByTestId("share_viewers_count"))
      .toHaveTextContent("1");
    expect(
      document.querySelector("[data-testid='share_viewers'] [role='tooltip']")
        ?.textContent,
    ).toContain("Sam Rivers");

    // Watch stream: received and drawn, and we are counted too
    await userEvent.click(page.getByRole("button", { name: "Watch stream" }));
    expect(shareSubscribed).toHaveBeenLastCalledWith(true);
    expect(shareAudioSubscribed).toHaveBeenLastCalledWith(true);
    await expect.poll(showsScreen).toBe(true);
    await expect
      .element(page.getByTestId("share_viewers_count"))
      .toHaveTextContent("2");

    // Sam stops: the count follows
    says(sam);
    await expect
      .element(page.getByTestId("share_viewers_count"))
      .toHaveTextContent("1");

    // Stop watching: let go of again
    await userEvent.hover(page.getByText("Jordan Lake").first());
    await userEvent.click(page.getByRole("button", { name: "Stop watching" }), {
      force: true,
    });
    expect(shareSubscribed).toHaveBeenLastCalledWith(false);
    await expect
      .element(page.getByText("Jordan Lake is streaming"))
      .toBeVisible();
    expect(document.querySelector("[data-testid='share_viewers']")).toBeNull();
  });
});
