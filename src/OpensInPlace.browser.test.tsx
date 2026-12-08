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
import { TooltipProvider } from "@vector-im/compound-web";
import { type FC, type ReactNode, useState } from "react";
import { NEVER } from "rxjs";

import { ShareSplitButton } from "./components/ShareSplitButton";
import { MediaMuteAndSwitchButton } from "./components/MediaMuteAndSwitchButton";
import { ScreenShareDialog } from "./components/ScreenShareDialog";
import {
  type HostBridge,
  HostBridgeProvider,
  nullHostBridge,
} from "./HostBridge";
import { type HostOverlayChannel } from "./state/hostOverlay";
import { useHostOverlayPin } from "./useHostOverlay";
import { PopupLayer } from "./PopupLayer";
import { MediaDevicesContext } from "./MediaDevicesContext";
import { mockMediaDevices } from "./utils/test";
import { type MediaDevices } from "./state/MediaDevices";
import { constant } from "./state/Behavior";

/**
 * Menus and dialogs of the call, opened in a real browser: each is drawn in
 * its place from its first visible picture on, and fades in there. Alone, and
 * in a host that gives the call's frame its whole window while one is open,
 * the frame's corner moving from the call's place to the window's.
 */

const WIDTH = 1100;
const HEIGHT = 560;
/** Where the call is in the host's window. */
const PLACE = { x: 320, y: 48 };

/** The host's side of the overlay, as Lattice plays it (CallOverlay.ts). */
const host: HostOverlayChannel = {
  open: async () => {
    // The answer goes first, the frame grows two frames later
    requestAnimationFrame(() =>
      requestAnimationFrame(
        () => void page.viewport(WIDTH + PLACE.x, HEIGHT + PLACE.y),
      ),
    );
    return Promise.resolve({
      rect: { ...PLACE, width: WIDTH, height: HEIGHT },
      window: { width: WIDTH + PLACE.x, height: HEIGHT + PLACE.y },
    });
  },
  close: async () => page.viewport(WIDTH, HEIGHT),
  events$: NEVER,
};

const Pin: FC = () => {
  useHostOverlayPin();
  return null;
};

// No microphone: the browser has none to give
const noDevices = {
  available$: constant(new Map<never, never>()),
  selected$: constant(undefined),
  select: (): void => {},
};
const devices = {
  ...mockMediaDevices({ audioInput: noDevices }),
  requestDeviceNames: (): void => {},
} as MediaDevices;

const Call: FC<{ bridge: HostBridge; children: ReactNode }> = ({
  bridge,
  children,
}): ReactNode => (
  <HostBridgeProvider value={bridge}>
    <MediaDevicesContext value={devices}>
      <Pin />
      <PopupLayer>
        <TooltipProvider>
          <div
            style={{
              blockSize: "100%",
              display: "grid",
              placeItems: "end center",
              padding: 24,
              boxSizing: "border-box",
            }}
          >
            {children}
          </div>
        </TooltipProvider>
      </PopupLayer>
    </MediaDevicesContext>
  </HostBridgeProvider>
);

const ShareDialogButton: FC = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Share settings</button>
      <ScreenShareDialog
        open={open}
        onDismiss={() => setOpen(false)}
        onShare={() => setOpen(false)}
      />
    </>
  );
};

describe.each([
  { where: "alone", bridge: nullHostBridge, grows: false },
  {
    where: "in a host that gives the call its window",
    bridge: { ...nullHostBridge, overlay: host },
    grows: true,
  },
])("$where", ({ bridge, grows }) => {
  beforeEach(async () => {
    await page.viewport(WIDTH, HEIGHT);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
  });

  afterEach(async () => {
    document.body.removeAttribute("data-element-call-root");
    await page.viewport(WIDTH, HEIGHT);
  });

  /** Renders into the call view, which the stylesheet holds in place by this id. */
  function renderCall(children: ReactNode): void {
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    onTestFinished(() => root.remove());
    render(<Call bridge={bridge}>{children}</Call>, { container: root });
  }

  /** Records pictures until 300 ms after the first visible one. */
  async function untilShownFor300ms(pictures: Picture[]): Promise<void> {
    await expect
      .poll(() => (pictures.at(-1)?.time ?? 0) - (pictures[0]?.time ?? 0), {
        timeout: 3000,
      })
      .toBeGreaterThan(300);
  }

  /**
   * Opens a menu with its chevron and records where it is from the chevron,
   * and how high it is, in each picture from its first visible one on.
   */
  async function recordMenu(chevron: Element): Promise<Picture[]> {
    const pictures: Picture[] = [];
    const stop = everyPicture(() => {
      const menu = document.querySelector("[role='menu']");
      if (menu === null || opacity(menu) === 0) return;
      const m = menu.getBoundingClientRect();
      const c = chevron.getBoundingClientRect();
      pictures.push({
        time: performance.now(),
        frame: innerWidth,
        place: `${(m.left - c.left).toFixed(1)},${(m.top - c.top).toFixed(1)} ${m.height.toFixed(1)} high`,
      });
    });
    onTestFinished(stop);
    await userEvent.click(chevron);
    await untilShownFor300ms(pictures);
    stop();
    return pictures;
  }

  function expectMenuInPlace(pictures: Picture[]): void {
    // Over the call's own frame, and over the window where the host gives it
    expect(pictures.some((p) => p.frame > WIDTH)).toBe(grows);
    // Above the chevron, and in the same place in every picture
    const [left, top] = pictures[0].place.split(/[, ]/).map(Number);
    expect(top).toBeLessThan(0);
    expect(left).toBeLessThan(0);
    expect(new Set(pictures.map((p) => p.place))).toEqual(
      new Set([pictures[0].place]),
    );
  }

  it("the share menu is drawn where it belongs from its first visible picture on", async () => {
    renderCall(
      <ShareSplitButton
        sharing
        size="lg"
        onShare={() => {}}
        onSettings={() => {}}
        shares={[1, 2]}
        onEdit={() => {}}
        onShareAnother={() => {}}
      />,
    );
    expectMenuInPlace(
      await recordMenu(
        document.querySelector("[data-testid='incall_screenshare_settings']")!,
      ),
    );
    await userEvent.keyboard("{Escape}");
  });

  it("the microphone menu opens at the size it keeps, with no microphone", async () => {
    renderCall(
      <MediaMuteAndSwitchButton
        enabled
        onMuteClick={() => {}}
        iconsAndLabels="audio"
        options={[
          { id: "mic", label: { type: "name", name: "USB Headset Mono" } },
        ]}
        selectedOption="mic"
        onSelect={() => {}}
      />,
    );
    const pictures = await recordMenu(
      document
        .querySelector("[data-testid='incall_mute']")!
        .parentElement!.querySelector("[aria-haspopup='menu']")!,
    );
    // The meter has made way for the line that says why
    expect(document.querySelector("[role='meter']")).toBeNull();
    await expect
      .element(page.getByText(/No microphone found|Microphone access/))
      .toBeInTheDocument();
    expectMenuInPlace(pictures);
    await userEvent.keyboard("{Escape}");
  });

  it("the share dialog is drawn where it belongs from its first visible picture to its last", async () => {
    renderCall(<ShareDialogButton />);
    const pictures: Picture[] = [];
    const stop = everyPicture(() => {
      const dialog = document.querySelector("[role='dialog']");
      if (dialog === null || opacity(dialog) === 0) return;
      const d = dialog.getBoundingClientRect();
      // In the host's window: the small frame's corner is the call's
      const corner = grows && innerWidth === WIDTH ? PLACE : { x: 0, y: 0 };
      const x = corner.x + d.left + d.width / 2;
      const y = corner.y + d.top + d.height / 2;
      pictures.push({
        time: performance.now(),
        frame: innerWidth,
        place: `${x.toFixed(1)},${y.toFixed(1)}`,
      });
    });
    onTestFinished(stop);

    await userEvent.click(page.getByRole("button", { name: "Share settings" }));
    await untilShownFor300ms(pictures);
    // And on its way out
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.querySelector("[role='dialog']"), { timeout: 3000 })
      .toBeNull();
    stop();

    expect(pictures.some((p) => p.frame > WIDTH)).toBe(grows);
    // At the centre of the window where the host gives it, else of the call
    const centre = grows
      ? { x: (WIDTH + PLACE.x) / 2, y: (HEIGHT + PLACE.y) / 2 }
      : { x: WIDTH / 2, y: HEIGHT / 2 };
    expect(new Set(pictures.map((p) => p.place))).toEqual(
      new Set([`${centre.x.toFixed(1)},${centre.y.toFixed(1)}`]),
    );
  });
});

interface Picture {
  time: number;
  /** The frame's width. */
  frame: number;
  /** Where it is: a menu from its chevron, a dialog's centre in the window. */
  place: string;
}

/**
 * Calls `measure` after each picture is drawn: a task queued from a frame's
 * animation callbacks runs once that frame has been painted.
 * @returns what stops it
 */
function everyPicture(measure: () => void): () => void {
  let id = 0;
  const frame = (): void => {
    setTimeout(measure, 0);
    id = requestAnimationFrame(frame);
  };
  id = requestAnimationFrame(frame);
  return (): void => cancelAnimationFrame(id);
}

function opacity(element: Element): number {
  let result = 1;
  for (let e: Element | null = element; e !== null; e = e.parentElement)
    result *= Number(getComputedStyle(e).opacity);
  return result;
}
