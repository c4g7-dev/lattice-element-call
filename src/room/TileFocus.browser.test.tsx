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
import { watchStreamsAutomatically } from "../settings/settings";

/**
 * Clicking a tile to see it large, in the call as it is drawn: the tiles, the
 * strip, the spotlight and its pager, in a real browser, which snaps the
 * spotlight's pager as Lattice's does.
 */

// The shares here are watched, as they are drawn whatever is focused: what
// is clicked is the tile, not a share's Watch stream
beforeEach(() => watchStreamsAutomatically.setValue(true));
afterEach(() => watchStreamsAutomatically.setValue(false));

const windows = [
  {
    window: "a normal window",
    width: 1200,
    height: 800,
    layout: "spotlight-landscape",
    expandButtons: 1,
  },
  {
    window: "a flat window",
    width: 1100,
    height: 560,
    layout: "spotlight-landscape",
    expandButtons: 0,
  },
  {
    window: "a narrow window",
    width: 500,
    height: 900,
    layout: "spotlight-portrait",
    expandButtons: 0,
  },
];

describe.each(windows)(
  "Focusing a tile in $window",
  ({ width, height, layout, expandButtons }) => {
    beforeEach(async () => {
      await page.viewport(width, height);
      document.body.setAttribute("data-element-call-root", "");
      document.body.classList.add("cpd-theme-dark");
    });

    afterEach(() => {
      document.body.removeAttribute("data-element-call-root");
    });

    it("makes a camera clicked in the strip the large one, with the share a tile in the strip to click back to", async () => {
      const { vm } = renderCall(["Alice"]);
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
      await settled();
      expect(vm.layout$.value.type).toBe(layout);

      await click("Bob", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Bob");
      await settled();
      expect(large()).toBe("Bob");
      expect(small()).toContain("Alice's screen");
      expect(small()).not.toContain("Bob");
      // Only the spotlight's, none on the share's own tile
      expect(
        document.querySelectorAll("button[aria-label='Expand']"),
      ).toHaveLength(expandButtons);

      await click("Alice's screen", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
      await settled();
      expect(small()).toContain("Bob");
      expect(small()).not.toContain("Alice's screen");

      await click("Alice's screen", "large");
      await expect.poll(() => vm.focusedMedia$.value).toBe(null);
      await settled();
      expect(large()).toBe("Alice's screen");
      expect(vm.layout$.value.type).toBe(layout);
    });

    it("makes our own camera clicked in the strip the large one", async () => {
      const { vm } = renderCall(["Alice"]);
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
      await settled();

      await click("Me", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Me");
      await settled();
      expect(large()).toBe("Me");
      expect(small()).toContain("Alice's screen");

      await userEvent.keyboard("{Escape}");
      await expect.poll(() => vm.focusedMedia$.value).toBe(null);
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
    });

    it("makes a camera the large one while a share is the focused one", async () => {
      const { vm } = renderCall(["Alice"]);
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
      await settled();

      await click("Alice's screen", "large");
      await expect.poll(() => vm.focusedMedia$.value).not.toBe(null);
      await settled();
      expect(large()).toBe("Alice's screen");

      await click("Carol", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Carol");
      await settled();
      expect(large()).toBe("Carol");
      expect(small()).toContain("Alice's screen");
    });

    it("puts both shares in the strip when a camera is clicked, and either share back", async () => {
      const { vm, share } = renderCall(["Alice"]);
      await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
      share("Bob", true);
      await settled();

      await click("Carol", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Carol");
      await settled();
      expect(small()).toEqual(
        expect.arrayContaining(["Alice's screen", "Bob's screen"]),
      );

      await click("Bob's screen", "small");
      await expect.poll(large, { timeout: 5000 }).toBe("Bob's screen");
      await settled();
      expect(small()).toContain("Alice's screen");
      // In a flat window the strip is longer than the window
      expect(strip()).toContain("Carol");

      await userEvent.keyboard("{Escape}");
      await expect.poll(() => vm.focusedMedia$.value).toBe(null);
    });
  },
);

describe("Focusing a tile in the expanded spotlight", () => {
  beforeEach(async () => {
    await page.viewport(1200, 800);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
  });

  afterEach(() => {
    document.body.removeAttribute("data-element-call-root");
  });

  it("brings the strip back with the camera in the PiP large and the share in the strip", async () => {
    const { vm } = renderCall(["Alice"]);
    await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
    await settled();

    await userEvent.click(page.getByRole("button", { name: "Expand" }));
    await expect.poll(() => vm.layout$.value.type).toBe("spotlight-expanded");
    await settled();
    const [pip] = small();
    expect(small()).toHaveLength(1);

    await click(pip, "small");
    await expect.poll(large, { timeout: 5000 }).toBe(pip);
    await settled();
    expect(vm.layout$.value.type).toBe("spotlight-landscape");
    expect(large()).toBe(pip);
    expect(small()).toContain("Alice's screen");

    await click("Carol", "small");
    await expect.poll(large, { timeout: 5000 }).toBe("Carol");

    await click("Carol", "large");
    await expect.poll(() => vm.focusedMedia$.value).toBe(null);
    await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
  });

  it("brings the strip back with our own camera large when its PiP is clicked", async () => {
    const { vm } = renderCall([]);
    await settled();
    // Without a share the spotlight shows someone and our camera is the PiP
    vm.layoutSwitchVm$.value!.setLayout("spotlight");
    await expect.poll(() => vm.layout$.value.type).toBe("spotlight-landscape");
    await userEvent.click(page.getByRole("button", { name: "Expand" }));
    await expect.poll(() => vm.layout$.value.type).toBe("spotlight-expanded");
    await settled();
    expect(small()).toEqual(["Me"]);

    await click("Me", "small");
    await expect.poll(large, { timeout: 5000 }).toBe("Me");
    await settled();
    expect(vm.layout$.value.type).toBe("spotlight-landscape");

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => vm.focusedMedia$.value).toBe(null);
  });
});

describe("Zooming into a share shown large", () => {
  beforeEach(async () => {
    await page.viewport(1200, 800);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
  });

  afterEach(() => {
    document.body.removeAttribute("data-element-call-root");
  });

  /** The large tile showing that, and the zoom on its picture. */
  const shownLarge = (
    what: string,
  ): { tile: HTMLElement; zoom: () => string; indicator: () => string } => {
    const tile = tiles()
      .filter((t) => label(t) === what)
      .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    expect(tile, `a large tile showing ${what}`).toBeDefined();
    return {
      tile,
      zoom: (): string => tile.querySelector("video")?.style.transform ?? "",
      indicator: (): string =>
        tile.querySelector("[data-testid='share_zoom']")?.textContent ?? "",
    };
  };

  it("zooms a focused share around the pointer, moves it with a drag, and goes back with a double click, 0 or Reset, keeping the focus", async () => {
    const { vm } = renderCall(["Alice"]);
    await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
    await settled();
    // Not while it is only shown large: the wheel is the page's
    let share = shownLarge("Alice's screen");
    await userEvent.wheel(share.tile, { direction: "up", times: 3 });
    expect(share.zoom()).toBe("");

    await click("Alice's screen", "large");
    await expect.poll(() => vm.focusedMedia$.value).not.toBe(null);
    await settled();
    share = shownLarge("Alice's screen");
    await userEvent.wheel(share.tile, { direction: "up", times: 4 });
    await expect.poll(share.zoom).toMatch(/scale\(/);
    expect(share.indicator()).toMatch(/^\d(\.\d)?×Reset zoom$/);
    const scale = Number(/scale\(([\d.]+)\)/.exec(share.zoom())![1]);
    expect(scale).toBeGreaterThan(1.5);
    expect(scale).toBeLessThanOrEqual(4);

    // A drag moves the picture, and the click it ends with is the zoom's
    const before = share.zoom();
    const box = share.tile.getBoundingClientRect();
    await userEvent.dragAndDrop(share.tile, share.tile, {
      sourcePosition: { x: box.width / 2, y: box.height / 2 },
      targetPosition: { x: box.width / 2 - 120, y: box.height / 2 - 60 },
    });
    await expect.poll(share.zoom).not.toBe(before);
    expect(share.zoom()).toContain(`scale(${scale})`);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(vm.focusedMedia$.value).not.toBe(null);

    // A double click: the whole picture, not full screen, and still focused
    await userEvent.dblClick(share.tile);
    await expect.poll(share.zoom).toBe("");
    expect(document.fullscreenElement).toBe(null);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(vm.focusedMedia$.value).not.toBe(null);

    // The keys, while it is focused
    await userEvent.keyboard("+");
    await expect.poll(share.zoom).toContain("scale(1.25)");
    await userEvent.keyboard("+");
    await expect.poll(share.indicator).toMatch(/^1\.6×/);
    await userEvent.keyboard("-");
    await expect.poll(share.zoom).toContain("scale(1.25)");
    await userEvent.keyboard("0");
    await expect.poll(share.zoom).toBe("");

    // And Reset beside the zoom
    await userEvent.wheel(share.tile, { direction: "up", times: 4 });
    await expect.poll(share.zoom).toMatch(/scale\(/);
    await userEvent.click(
      share.tile.querySelector("[data-testid='share_zoom_reset']")!,
    );
    await expect.poll(share.zoom).toBe("");
    expect(vm.focusedMedia$.value).not.toBe(null);

    // Let go of the focus: back to the whole picture, and the wheel the page's
    await userEvent.wheel(share.tile, { direction: "up", times: 4 });
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => vm.focusedMedia$.value).toBe(null);
    await expect.poll(() => shownLarge("Alice's screen").zoom()).toBe("");
  });

  it("leaves a camera as it is", async () => {
    const { vm } = renderCall(["Alice"]);
    await expect.poll(large, { timeout: 5000 }).toBe("Alice's screen");
    await settled();
    await click("Bob", "small");
    await expect.poll(large, { timeout: 5000 }).toBe("Bob");
    await settled();
    expect(vm.focusedMedia$.value).not.toBe(null);
    const camera = shownLarge("Bob");
    await userEvent.wheel(camera.tile, { direction: "up", times: 4 });
    await userEvent.keyboard("+");
    expect(camera.zoom()).toBe("");
    expect(camera.indicator()).toBe("");
  });
});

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

interface Call {
  vm: CallViewModel;
  /** Starts or stops someone's screen share. */
  share: (name: string, sharing: boolean) => void;
}

function renderCall(sharing: string[]): Call {
  const scope = testScope();
  const sharing$ = new Map(
    [...people.map((p) => p.name), "Me"].map((name) => [
      name,
      new BehaviorSubject(sharing.includes(name)),
    ]),
  );
  // Everyone has a camera on; some share their screen
  const tracksOf = (membership: CallMembership): Behavior<MockTracks> => {
    const name = people.find((p) => p.membership === membership)?.name ?? "Me";
    const microphone = mockAudioTrack();
    const camera = mockVideoTrack({ source: "camera" });
    const screen = mockVideoTrack({ source: "screenShare" });
    return scope.behavior(
      sharing$
        .get(name)!
        .pipe(
          map((s) => (s ? [microphone, camera, screen] : [microphone, camera])),
        ),
    );
  };
  const mediaDevices = mockMediaDevices({});
  const { vm, footerVm, developerSettingsVm, rtcSession } =
    getBasicCallViewModelEnvironment(
      [me, ...people.map((p) => p.roomMember)],
      [localRtcMember, ...people.map((p) => p.membership)],
      mediaDevices,
      {},
      scope.behavior(observeElementSize$(document.body)),
      tracksOf,
    );
  rtcSession.joined = true;
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  onTestFinished(() => root.remove());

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
    </BrowserRouter>,
    { container: root },
  );
  return {
    vm,
    share: (name, sharing): void => sharing$.get(name)!.next(sharing),
  };
}

/** What a tile shows: someone's camera by their name, or their screen. */
function label(tile: HTMLElement): string {
  const name =
    tile.querySelector("[data-testid='name_tag']")?.textContent ?? "?";
  return tile.dataset.id?.endsWith(":screen-share") ? `${name}'s screen` : name;
}

/**
 * How much of a tile can be seen: an item of the spotlight's pager is cut by
 * the pager, every tile by the window, and a tile on its way in or out is
 * faded.
 */
function visibleArea(tile: HTMLElement): number {
  const r = tile.getBoundingClientRect();
  const clip = tile.parentElement!.getBoundingClientRect();
  const width =
    Math.min(r.right, clip.right, window.innerWidth) -
    Math.max(r.left, clip.left, 0);
  const height =
    Math.min(r.bottom, clip.bottom, window.innerHeight) -
    Math.max(r.top, clip.top, 0);
  return Math.max(0, width) * Math.max(0, height) * opacity(tile);
}

function opacity(tile: HTMLElement): number {
  let result = 1;
  for (let e: Element | null = tile; e !== null; e = e.parentElement)
    result *= Number(getComputedStyle(e).opacity);
  return result;
}

function tiles(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-testid='videoTile']"),
  ].filter((t) => visibleArea(t) > 0);
}

/** What the call shows large: the tile of which the most is seen. */
function large(): string | undefined {
  let best: { label: string; area: number } | undefined;
  for (const tile of tiles()) {
    const area = visibleArea(tile);
    if (area > (best?.area ?? 0)) best = { label: label(tile), area };
  }
  return best?.label;
}

/** What the call shows small: the strip, or the PiP of the expanded spotlight. */
function small(): string[] {
  const largest = Math.max(...tiles().map(visibleArea));
  return tiles()
    .filter((t) => visibleArea(t) < largest / 2)
    .map(label)
    .sort();
}

/** Every small tile, whether the strip is scrolled to it or not. */
function strip(): string[] {
  const big = large();
  return [
    ...document.querySelectorAll<HTMLElement>("[data-testid='videoTile']"),
  ]
    .filter((t) => t.getBoundingClientRect().width > 0 && opacity(t) > 0)
    .map(label)
    .filter((l) => l !== big)
    .sort();
}

/** Clicks the small tile (in the strip or the PiP) or the large one showing that. */
async function click(what: string, size: "small" | "large"): Promise<void> {
  const candidates = tiles().filter((t) => label(t) === what);
  candidates.sort((a, b) => visibleArea(a) - visibleArea(b));
  const tile = size === "small" ? candidates[0] : candidates.at(-1);
  expect(tile, `a ${size} tile showing ${what}`).toBeDefined();
  await userEvent.click(tile!);
}

/** Waits for the tiles to have moved where they are going. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1200));
}
