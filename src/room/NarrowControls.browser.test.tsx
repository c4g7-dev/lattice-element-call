/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject, of } from "rxjs";
import { type CallMembership } from "matrix-js-sdk/lib/matrixrtc";

import { InCallView } from "./InCallView";
import {
  mockAudioTrack,
  mockMatrixRoomMember,
  mockMediaDevices,
  mockMuteStates,
  mockRtcMembership,
  mockVideoTrack,
  type MockTracks,
} from "../utils/test";
import { getBasicCallViewModelEnvironment } from "../utils/test-viewmodel";
import { localRtcMember } from "../utils/test-fixtures";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import { E2eeType } from "../e2ee/e2eeType";
import { type CallViewModel } from "../state/CallViewModel/CallViewModel";
import { type MediaDevices } from "../state/MediaDevices";

/**
 * The call's controls on a phone, held either way, as we share our screen
 * with microphones and cameras to choose from (every control there is): the
 * row fits the window, smaller where it must, and so does the share floating
 * over the grid.
 */

const phones = [
  { phone: "320 px", width: 320, height: 568 },
  { phone: "360 px", width: 360, height: 780 },
  { phone: "390 px", width: 390, height: 844 },
  { phone: "430 px", width: 430, height: 932 },
].flatMap(({ phone, width, height }) => [
  { phone: `${phone}, upright`, width, height },
  { phone: `${phone}, on its side`, width: height, height: width },
]);

beforeEach(() => {
  document.body.setAttribute("data-element-call-root", "");
  document.body.classList.add("cpd-theme-dark");
});

afterEach(() => {
  document.body.removeAttribute("data-element-call-root");
  document.getElementById("root")?.remove();
});

describe.each(phones)("On a phone of $phone", ({ width, height }) => {
  it("every control is within the window, and the share floating over the grid too", async () => {
    await page.viewport(width, height);
    const vm = renderCall();
    await expect.element(page.getByTestId("incall_leave")).toBeVisible();
    vm.layoutSwitchVm$.value?.setLayout("grid");
    // The controls shown, as they are where the pointer is over the call
    await userEvent.hover(page.getByTestId("incall_leave"));
    await settled();

    const footer = document.querySelector<HTMLElement>(
      "[data-testid='footer-container']",
    )!;
    expect(footer.scrollWidth).toBeLessThanOrEqual(footer.clientWidth + 1);
    const controls = shown(footer.querySelectorAll("button"));
    const outside = (e: HTMLElement): boolean => {
      const r = e.getBoundingClientRect();
      return r.left < -0.5 || r.right > innerWidth + 0.5;
    };
    expect(controls.filter(outside).map(name)).toEqual([]);
    // Nor into the footer's own margin at the sides
    const box = footer.getBoundingClientRect();
    const style = getComputedStyle(footer);
    const inside = (e: HTMLElement): boolean => {
      const r = e.getBoundingClientRect();
      return (
        r.left >= box.left + parseFloat(style.paddingLeft) - 1 &&
        r.right <= box.right - parseFloat(style.paddingRight) + 1
      );
    };
    expect(controls.filter((c) => !inside(c)).map(name)).toEqual([]);
    // What a call cannot be without
    const has = (id: string): boolean =>
      controls.some((c) => c.dataset.testid === id);
    expect(
      ["incall_mute", "incall_videomute", "incall_leave"].filter(
        (id) => !has(id),
      ),
    ).toEqual([]);
    // The share button stays from 370 px on, as upstream keeps it; below, it
    // stays where it fits (upstream's rule hiding it never reached our split
    // share button) and gives way last
    if (width > 370) expect(has("incall_screenshare")).toBe(true);
    // No two controls on top of each other
    const overlapping: string[] = [];
    for (const [i, a] of controls.entries())
      for (const b of controls.slice(i + 1))
        if (!a.contains(b) && !b.contains(a) && overlap(a, b))
          overlapping.push(`${name(a)} and ${name(b)}`);
    expect(overlapping).toEqual([]);

    // Every tile in the window from side to side, the floating share as well
    const tiles = shown(document.querySelectorAll("[data-testid='videoTile']"));
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.filter(outside).map((t) => t.dataset.id ?? "a tile")).toEqual(
      [],
    );
  });
});

describe("In a window as wide as a desktop's", () => {
  it("the controls are as designed", async () => {
    await page.viewport(1280, 800);
    renderCall();
    await expect.element(page.getByTestId("incall_leave")).toBeVisible();
    await settled();
    const footer = document.querySelector<HTMLElement>(
      "[data-testid='footer-container']",
    )!;
    expect(footer.dataset.density).toBe("0");
    expect(
      page.getByTestId("incall_leave").element().getBoundingClientRect().width,
    ).toBe(48);
  });

  it("they give way as the window narrows, and come back as it widens", async () => {
    await page.viewport(1280, 800);
    renderCall();
    await expect.element(page.getByTestId("incall_leave")).toBeVisible();
    const footer = (): HTMLElement =>
      document.querySelector<HTMLElement>("[data-testid='footer-container']")!;
    await page.viewport(390, 844);
    await expect
      .poll(() => Number(footer().dataset.density))
      .toBeGreaterThan(0);
    expect(footer().scrollWidth).toBeLessThanOrEqual(footer().clientWidth + 1);
    await page.viewport(1280, 800);
    await expect.poll(() => footer().dataset.density).toBe("0");
  });
});

function shown<E extends Element>(elements: Iterable<E>): HTMLElement[] {
  return [...elements].filter((e): e is E & HTMLElement => {
    if (!(e instanceof HTMLElement)) return false;
    const r = e.getBoundingClientRect();
    return (
      r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"
    );
  });
}

function name(control: HTMLElement): string {
  return (
    control.getAttribute("aria-label") ??
    control.dataset.testid ??
    control.textContent ??
    "?"
  );
}

function overlap(a: Element, b: Element): boolean {
  const r = a.getBoundingClientRect();
  const s = b.getBoundingClientRect();
  return (
    Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 &&
    Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5
  );
}

const ada = mockRtcMembership("@ada:example.org", "ADAPHONE");
const ben = mockRtcMembership("@ben:example.org", "BENLAPTOP");
const roomMembers = [
  mockMatrixRoomMember(localRtcMember, { rawDisplayName: "Cleo" }),
  mockMatrixRoomMember(ada, { rawDisplayName: "Ada" }),
  mockMatrixRoomMember(ben, { rawDisplayName: "Ben" }),
];

/** Devices to choose from: each of the microphone and camera is a split button. */
function devices(): MediaDevices {
  const choice = <T,>(id: string, name: string): T =>
    ({
      available$: of(new Map([[id, { type: "name", name }]])),
      selected$: of({ id }),
      select: (): void => {},
    }) as T;
  return mockMediaDevices({
    audioInput: choice("mic", "Built-in microphone"),
    audioOutput: choice("speaker", "Built-in speaker"),
    videoInput: choice("camera", "Front camera"),
  });
}

/** A call of three, in which we share our screen. */
function renderCall(): CallViewModel {
  const mediaDevices = devices();
  const { vm, footerVm, developerSettingsVm, rtcSession } =
    getBasicCallViewModelEnvironment(
      roomMembers,
      [localRtcMember, ada, ben],
      mediaDevices,
      {},
      undefined,
      (membership: CallMembership) =>
        new BehaviorSubject<MockTracks>(
          membership === localRtcMember
            ? [
                mockAudioTrack(),
                mockVideoTrack({ source: "camera" }),
                mockVideoTrack({ source: "screenShare" }),
              ]
            : [mockAudioTrack(), mockVideoTrack({ source: "camera" })],
        ),
    );
  rtcSession.joined = true;
  const root = document.createElement("div");
  root.id = "root";
  root.style.height = "100vh";
  document.body.append(root);
  render(
    <BrowserRouter>
      <MediaDevicesContext value={mediaDevices}>
        <ReactionsSenderProvider
          vm={vm}
          rtcSession={rtcSession.asMockedSession()}
        >
          <TooltipProvider>
            <InCallView
              client={rtcSession.room.client}
              rtcSession={rtcSession.asMockedSession()}
              muteStates={mockMuteStates()}
              vm={vm}
              footerVm={footerVm}
              developerSettingsVm={developerSettingsVm}
              matrixInfo={{
                userId: localRtcMember.userId,
                displayName: "Cleo",
                avatarUrl: "",
                roomId: rtcSession.room.roomId,
                roomName: "Weekly review",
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
  return vm;
}

/** Waits for the tiles and the controls to have moved where they are going. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1200));
}
