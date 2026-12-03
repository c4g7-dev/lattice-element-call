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
import { type FC, type ReactNode } from "react";
import { BehaviorSubject, Subject } from "rxjs";

import { InCallView } from "./InCallView";
import {
  type HostBridge,
  HostBridgeProvider,
  nullHostBridge,
} from "../HostBridge";
import {
  type HostOverlayChannel,
  type OverlayEvent,
  type OverlayPlacement,
  type OverlaySize,
} from "../state/hostOverlay";
import {
  holdWhileOverlay$,
  hostOverlayOf,
  useHostOverlayPin,
} from "../useHostOverlay";
import { observeElementSize$ } from "../utils/elementSize";
import {
  mockMatrixRoomMember,
  mockMediaDevices,
  mockMuteStates,
  mockRtcMembership,
  testScope,
} from "../utils/test";
import { getBasicCallViewModelEnvironment } from "../utils/test-viewmodel";
import { local, localRtcMember } from "../utils/test-fixtures";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import { type MediaDevices } from "../state/MediaDevices";
import { E2eeType } from "../e2ee/e2eeType";

/**
 * The call above the chat in a host's window: the host draws the call's frame
 * in a part of its window, and gives the frame the whole window while a
 * dialog or menu of the call is open, as Lattice does (CallOverlay.ts and
 * PersistedElement.tsx in element-web). Here the test page is the frame and
 * the host is played by resizing it: answer first, grow two frames later;
 * shrink first, answer then.
 */
interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

const nextFrame = async (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

function host(callPlace: Place, hostWindow: OverlaySize): HostOverlayChannel {
  const placement: OverlayPlacement = {
    rect: callPlace,
    window: hostWindow,
  };
  return {
    open: async () => {
      // The frame grows after the widget has its answer
      void (async (): Promise<void> => {
        await nextFrame();
        await nextFrame();
        await page.viewport(hostWindow.width, hostWindow.height);
      })();
      return Promise.resolve(placement);
    },
    close: async () => {
      await page.viewport(callPlace.width, callPlace.height);
    },
    events$: new Subject<OverlayEvent>(),
  };
}

const PinnedPage: FC<{ children: ReactNode }> = ({ children }) => {
  useHostOverlayPin();
  return <>{children}</>;
};

/** Twelve people in the call, ourselves among them. */
function members(): {
  memberships: ReturnType<typeof mockRtcMembership>[];
  roomMembers: ReturnType<typeof mockMatrixRoomMember>[];
} {
  const memberships = [localRtcMember];
  const roomMembers = [local];
  for (let i = 1; i < 12; i++) {
    const membership = mockRtcMembership(
      `@person${i}:example.org`,
      `DEVICE${i}`,
    );
    memberships.push(membership);
    roomMembers.push(
      mockMatrixRoomMember(membership, { rawDisplayName: `Person ${i}` }),
    );
  }
  return { memberships, roomMembers };
}

function devices(): MediaDevices {
  const named = (...names: string[]): Map<string, unknown> =>
    new Map(names.map((name, i) => [`${i}`, { type: "name", name }]));
  return mockMediaDevices({
    audioInput: {
      available$: new BehaviorSubject(named("Headset", "Desk microphone")),
      selected$: new BehaviorSubject({ id: "0" }),
      select: () => {},
    },
    audioOutput: {
      available$: new BehaviorSubject(named("Headset", "Speakers")),
      selected$: new BehaviorSubject({ id: "0", virtualEarpiece: false }),
      select: () => {},
    },
    requestDeviceNames: () => {},
  } as unknown as Partial<MediaDevices>);
}

/**
 * Every tile's box in the host's window: where the people are seen. The frame
 * is at the call's place while it has the call's size, and covers the window
 * from its corner while it is larger.
 */
function tilesInHostWindow(callPlace: Place): string[] {
  const grown = window.innerWidth > callPlace.width + 1;
  const offset = grown ? { x: 0, y: 0 } : callPlace;
  return [...document.querySelectorAll("[data-testid='videoTile']")]
    .map((tile) => {
      const name = tile.querySelector("[data-testid='name_tag']")?.textContent;
      const r = tile.getBoundingClientRect();
      return `${name}: ${Math.round((r.left + offset.x) * 10) / 10},${Math.round((r.top + offset.y) * 10) / 10} ${Math.round(r.width * 10) / 10}x${Math.round(r.height * 10) / 10}`;
    })
    .sort();
}

describe.each([
  {
    // At most 600 high the call is "flat": a strip, its controls shown on
    // hover. A window that is lent is higher, which was another layout.
    mode: "a low call above the chat",
    callPlace: { x: 300, y: 48, width: 900, height: 420 },
    hostWindow: { width: 1280, height: 800 },
    opening: "keyboard",
  },
  {
    mode: "a call with the room to itself",
    callPlace: { x: 300, y: 48, width: 1000, height: 640 },
    hostWindow: { width: 1400, height: 900 },
    opening: "pointer",
  },
])(
  "$mode whose menu takes the host's whole window",
  ({ callPlace, hostWindow, opening }) => {
    beforeEach(async () => {
      await page.viewport(callPlace.width, callPlace.height);
      // What the app's theme does to its root
      document.body.setAttribute("data-element-call-root", "");
      document.body.classList.add("cpd-theme-dark");
    });

    afterEach(() => {
      document.body.removeAttribute("data-element-call-root");
    });

    it("moves no tile when the menu opens, while it is open, or when it closes", async () => {
      const bridge: HostBridge = {
        ...nullHostBridge,
        overlay: host(callPlace, hostWindow),
      };
      const scope = testScope();
      const viewSize$ = scope.behavior(
        holdWhileOverlay$(
          hostOverlayOf(bridge),
          observeElementSize$(document.body),
        ),
      );
      const mediaDevices = devices();
      const { memberships, roomMembers } = members();
      const { vm, footerVm, developerSettingsVm, rtcSession } =
        getBasicCallViewModelEnvironment(
          roomMembers,
          memberships,
          mediaDevices,
          {},
          viewSize$,
        );
      rtcSession.joined = true;
      const root = document.createElement("div");
      root.id = "root";
      document.body.append(root);

      render(
        <BrowserRouter>
          <MediaDevicesContext value={mediaDevices}>
            <HostBridgeProvider value={bridge}>
              <PinnedPage>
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
                        userId: local.userId,
                        displayName: "Me",
                        avatarUrl: "",
                        roomId: "!room:example.org",
                        roomName: "Standup",
                        roomAlias: null,
                        roomAvatar: null,
                        e2eeSystem: { kind: E2eeType.NONE },
                      }}
                      matrixRoom={rtcSession.room}
                      onShareClick={null}
                    />
                  </TooltipProvider>
                </ReactionsSenderProvider>
              </PinnedPage>
            </HostBridgeProvider>
          </MediaDevicesContext>
        </BrowserRouter>,
        { container: root },
      );

      await expect
        .poll(
          () => document.querySelectorAll("[data-testid='videoTile']").length,
        )
        .toBeGreaterThan(4);
      // Let the tiles settle where they are going
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const before = tilesInHostWindow(callPlace);
      const mode = vm.layout$.value.type;

      // Every picture drawn while the menu opens, is open and closes
      const drawn = new Set<string>();
      let sampling = true;
      const sample = (): void => {
        if (!sampling) return;
        drawn.add(JSON.stringify(tilesInHostWindow(callPlace)));
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);

      if (opening === "pointer") {
        await userEvent.click(page.getByRole("button", { name: "Microphone" }));
      } else {
        // The low call shows its controls only under the pointer, and showing
        // them moves tiles, as it always did: the menu is opened from the
        // keyboard here, so that only the menu happens.
        const button = document.querySelector<HTMLElement>(
          "button[aria-label='Microphone']",
        )!;
        button.focus({ preventScroll: true });
        await userEvent.keyboard("{Enter}");
      }
      await expect
        .poll(() => document.querySelector("[role='menu']") !== null)
        .toBe(true);
      await expect.poll(() => window.innerWidth).toBe(hostWindow.width);
      await new Promise((resolve) => setTimeout(resolve, 800));
      const open = tilesInHostWindow(callPlace);
      expect(vm.layout$.value.type).toBe(mode);

      await userEvent.keyboard("{Escape}");
      await expect.poll(() => window.innerWidth).toBe(callPlace.width);
      await new Promise((resolve) => setTimeout(resolve, 800));
      sampling = false;
      const after = tilesInHostWindow(callPlace);

      expect(open).toEqual(before);
      expect(after).toEqual(before);
      expect([...drawn]).toEqual([JSON.stringify(before)]);
      expect(vm.layout$.value.type).toBe(mode);
      root.remove();
    });
  },
);
