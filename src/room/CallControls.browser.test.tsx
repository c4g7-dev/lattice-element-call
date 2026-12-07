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
} from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "@testing-library/react";
import { BrowserRouter } from "react-router-dom";
import { TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject, map } from "rxjs";
import { type CallMembership } from "matrix-js-sdk/lib/matrixrtc";

import { InCallView } from "./InCallView";
import { observeElementSize$ } from "../utils/elementSize";
import {
  mockAudioTrack,
  mockMatrixRoomMember,
  mockMediaDevices,
  mockMuteStates,
  mockRtcMembership,
  mockVideoTrack,
  type MockTracks,
  testScope,
} from "../utils/test";
import { getBasicCallViewModelEnvironment } from "../utils/test-viewmodel";
import { localRtcMember } from "../utils/test-fixtures";
import { MediaDevicesContext } from "../MediaDevicesContext";
import { ReactionsSenderProvider } from "../reactions/useReactionsSender";
import { E2eeType } from "../e2ee/e2eeType";
import { type CallViewModel } from "../state/CallViewModel/CallViewModel";
import { type Behavior } from "../state/Behavior";
import { getUrlParams, HeaderStyle, UrlParamsProvider } from "../UrlParams";

/**
 * The controls drawn over the call where it is short (or for a call of two),
 * shown while the pointer is over it, in a real browser and as Lattice
 * embeds the call (no header of its own): no tile moves when they come and
 * go, and they cover no small tile, and no tile's name or buttons.
 */

const cases = [
  {
    call: "a flat call with a screen share",
    width: 1100,
    height: 560,
    remote: ["Alice", "Bob", "Carol"],
    sharing: ["Alice"],
    layout: "spotlight-landscape",
  },
  {
    call: "a very wide and short call with a screen share",
    width: 2560,
    height: 420,
    remote: ["Alice", "Bob", "Carol"],
    sharing: ["Alice"],
    layout: "spotlight-landscape",
  },
  {
    call: "a very wide and short call of two, one sharing",
    width: 2575,
    height: 410,
    remote: ["Alice"],
    sharing: ["Alice"],
    layout: "spotlight-landscape",
  },
  {
    call: "a flat call with the spotlight expanded",
    width: 1100,
    height: 560,
    remote: ["Alice", "Bob", "Carol"],
    sharing: ["Alice"],
    layout: "spotlight-expanded",
    expand: true,
  },
  {
    call: "a narrow call of two",
    width: 500,
    height: 900,
    remote: ["Alice"],
    sharing: [],
    layout: "one-on-one-mobile",
  },
];

describe.each(cases)(
  "In $call",
  ({ width, height, remote, sharing, layout, expand }) => {
    beforeEach(async () => {
      await page.viewport(width, height);
      document.body.setAttribute("data-element-call-root", "");
      document.body.classList.add("cpd-theme-dark");
    });

    afterEach(() => {
      document.body.removeAttribute("data-element-call-root");
    });

    it("no tile moves when the controls come and go, and they cover no name, button or small tile", async () => {
      const vm = renderCall(remote, sharing);
      await settled();
      if (expand) vm.layoutSwitchVm$.value!.setLayout("spotlight");
      await expect.poll(() => vm.layout$.value.type).toBe(layout);
      // The pointer over the call and away from it, long enough for the
      // controls to have gone
      await userEvent.hover(largest(), { position: { x: 40, y: 40 } });
      await userEvent.hover(page.getByTestId("outside"));
      await expect.poll(footerOpacity, { timeout: 6000 }).toBe(0);
      await settled();
      const idle = tileBoxes();

      // Every picture drawn while the controls come and go
      const drawn = new Set<string>();
      let sampling = true;
      const sample = (): void => {
        if (!sampling) return;
        drawn.add(JSON.stringify(tileBoxes()));
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);

      await userEvent.hover(largest(), { position: { x: 40, y: 40 } });
      await expect.poll(footerOpacity).toBe(1);
      await settled();
      const shown = tileBoxes();
      expect(covered()).toEqual([]);

      await userEvent.hover(page.getByTestId("outside"));
      await expect.poll(footerOpacity).toBe(0);
      await settled();
      sampling = false;

      expect(shown).toEqual(idle);
      expect(tileBoxes()).toEqual(idle);
      expect([...drawn]).toEqual([JSON.stringify(idle)]);

      // A strip longer than the call scrolls: at its end, the tiles cut off
      // before are clear of the controls as well
      const scrolling = scroller();
      if (scrolling !== null) {
        scrolling.scrollTop = scrolling.scrollHeight;
        await settled();
        await userEvent.hover(largest(), { position: { x: 40, y: 40 } });
        await expect.poll(footerOpacity).toBe(1);
        expect(covered()).toEqual([]);
      }
    });
  },
);

describe("In a very wide and short call with a screen share", () => {
  beforeEach(async () => {
    await page.viewport(2560, 420);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
  });

  afterEach(() => {
    document.body.removeAttribute("data-element-call-root");
  });

  it("the share and the strip are side by side in the middle, with the strip's tiles all in view", async () => {
    renderCall(["Alice", "Bob", "Carol"], ["Alice"]);
    await settled();
    const large = placed(largest());
    const strip = smallTiles().map(placed);
    expect(strip).toHaveLength(4);
    const stripLeft = Math.min(...strip.map((r) => r.left));
    const stripRight = Math.max(...strip.map((r) => r.right));
    // The usual gap, and the same space either side of the two (to the pixel
    // that the grid rounds them to)
    expect(Math.abs(stripLeft - large.right - 20)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(large.left - (innerWidth - stripRight)),
    ).toBeLessThanOrEqual(1);
    // In two columns, none of them cut off by the call's foot
    expect(new Set(strip.map((r) => Math.round(r.left))).size).toBe(2);
    for (const r of strip) expect(r.bottom).toBeLessThanOrEqual(420);
  });
});

/** Where each tile is drawn. */
function tileBoxes(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-testid='videoTile']"),
  ]
    .filter((t) => opacity(t) > 0)
    .map((t) => {
      const r = t.getBoundingClientRect();
      return `${label(t)}: ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    })
    .sort();
}

/** What the shown controls cover that they must not. */
function covered(): string[] {
  const footer = document.querySelector("[data-testid='footer-container']")!;
  const controls = [
    ...footer.querySelectorAll("button, [data-testid='layout_switch']"),
  ].filter((c) => c.getBoundingClientRect().width > 0);
  const big = largest();
  const parts: [string, Element][] = [];
  // A tile cut off by the edge of the call is one to scroll to
  const inView = (t: HTMLElement): boolean => {
    const r = t.getBoundingClientRect();
    return r.top >= -0.5 && r.bottom <= innerHeight + 0.5;
  };
  for (const tile of visibleTiles().filter(inView)) {
    const name = label(tile);
    // A small tile is covered nowhere; the large one not on its name and
    // buttons
    if (tile !== big) parts.push([`${name}'s tile`, tile]);
    const tag = tile.querySelector("[data-testid='name_tag']");
    if (tag) parts.push([`${name}'s name`, tag]);
    for (const button of tileRoot(tile).querySelectorAll(
      "[data-testid='tile_actions'], button",
    ))
      if (!footer.contains(button)) parts.push([`${name}'s buttons`, button]);
  }
  const result: string[] = [];
  for (const control of controls)
    for (const [what, part] of parts)
      if (overlap(control, part))
        result.push(
          `${control.getAttribute("aria-label") ?? control.getAttribute("data-testid")} over ${what}`,
        );
  return result;
}

/**
 * Where the grid places a tile: a small tile is drawn a margin in from its
 * place, room for its hover border.
 */
function placed(tile: HTMLElement): DOMRect {
  const r = tile.getBoundingClientRect();
  const style = getComputedStyle(tile);
  return new DOMRect(
    r.left - parseFloat(style.marginLeft),
    r.top - parseFloat(style.marginTop),
    r.width,
    r.height,
  );
}

/** What scrolls the call, if its tiles are more than it can show. */
function scroller(): HTMLElement | null {
  for (
    let e: HTMLElement | null = largest().parentElement;
    e !== null;
    e = e.parentElement
  )
    if (
      e.scrollHeight > e.clientHeight + 1 &&
      getComputedStyle(e).overflowY === "auto"
    )
      return e;
  return null;
}

/** The tile as the grid places it, with its buttons. */
function tileRoot(tile: HTMLElement): HTMLElement {
  let e: HTMLElement = tile;
  while (e.parentElement !== null && !e.style.transform) e = e.parentElement;
  return e;
}

function overlap(a: Element, b: Element): boolean {
  const r = a.getBoundingClientRect();
  const s = b.getBoundingClientRect();
  return (
    Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 &&
    Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5
  );
}

function footerOpacity(): number {
  return opacity(document.querySelector("[data-testid='footer-container']")!);
}

function opacity(e: Element): number {
  let result = 1;
  for (let p: Element | null = e; p !== null; p = p.parentElement)
    result *= Number(getComputedStyle(p).opacity);
  return result;
}

function label(tile: HTMLElement): string {
  const name =
    tile.querySelector("[data-testid='name_tag']")?.textContent ?? "?";
  return tile.dataset.id?.endsWith(":screen-share") ? `${name}'s screen` : name;
}

function visibleTiles(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-testid='videoTile']"),
  ].filter((t) => {
    const r = t.getBoundingClientRect();
    const clip = t.parentElement!.getBoundingClientRect();
    const w = Math.min(r.right, clip.right) - Math.max(r.left, clip.left);
    const h = Math.min(r.bottom, clip.bottom) - Math.max(r.top, clip.top);
    return w > 0 && h > 0 && opacity(t) > 0.5;
  });
}

const area = (t: HTMLElement): number =>
  t.getBoundingClientRect().width * t.getBoundingClientRect().height;

function largest(): HTMLElement {
  return visibleTiles().sort((a, b) => area(b) - area(a))[0];
}

function smallTiles(): HTMLElement[] {
  const big = largest();
  return visibleTiles().filter((t) => t !== big);
}

const people = ["Alice", "Bob", "Carol"].map((name) => {
  const membership = mockRtcMembership(
    `@${name.toLowerCase()}:example.org`,
    `${name.toUpperCase()}DEVICE`,
  );
  return {
    name,
    membership,
    roomMember: mockMatrixRoomMember(membership, { rawDisplayName: name }),
  };
});
const me = mockMatrixRoomMember(localRtcMember, { rawDisplayName: "Me" });

function renderCall(remote: string[], sharing: string[]): CallViewModel {
  const scope = testScope();
  const inCall = people.filter((p) => remote.includes(p.name));
  // Everyone has a camera on; some share their screen
  const tracksOf = (membership: CallMembership): Behavior<MockTracks> => {
    const name = people.find((p) => p.membership === membership)?.name ?? "Me";
    const microphone = mockAudioTrack();
    const camera = mockVideoTrack({ source: "camera" });
    const screen = mockVideoTrack({ source: "screenShare" });
    return scope.behavior(
      new BehaviorSubject(sharing.includes(name)).pipe(
        map((s) => (s ? [microphone, camera, screen] : [microphone, camera])),
      ),
    );
  };
  const mediaDevices = mockMediaDevices({});
  const { vm, footerVm, developerSettingsVm, rtcSession } =
    getBasicCallViewModelEnvironment(
      [me, ...inCall.map((p) => p.roomMember)],
      [localRtcMember, ...inCall.map((p) => p.membership)],
      mediaDevices,
      { header: HeaderStyle.None },
      scope.behavior(observeElementSize$(document.body)),
      tracksOf,
    );
  rtcSession.joined = true;
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  // Somewhere for the pointer to go that is not the call
  const outside = document.createElement("div");
  outside.dataset.testid = "outside";
  Object.assign(outside.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "3px",
    height: "3px",
    zIndex: "10",
  });
  document.body.append(outside);
  onTestFinished(() => {
    root.remove();
    outside.remove();
  });

  render(
    <UrlParamsProvider value={{ ...getUrlParams(), header: HeaderStyle.None }}>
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
                  userId: me.userId,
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
        </MediaDevicesContext>
      </BrowserRouter>
    </UrlParamsProvider>,
    { container: root },
  );
  return vm;
}

/** Waits for the tiles to have moved where they are going. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1200));
}
