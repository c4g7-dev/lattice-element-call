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
import { type FC, type ReactNode } from "react";
import { NEVER } from "rxjs";

import { ShareSplitButton } from "./ShareSplitButton";
import {
  type HostBridge,
  HostBridgeProvider,
  nullHostBridge,
} from "../HostBridge";
import { type HostOverlayChannel } from "../state/hostOverlay";
import { useHostOverlayPin } from "../useHostOverlay";
import { PopupLayer } from "../PopupLayer";

/**
 * The menu of the share button, opened in a real browser: it is drawn in its
 * place from its first visible picture on, and fades in there. Alone, and in
 * a host that gives the call's frame its whole window while the menu is open,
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

const Call: FC<{ bridge: HostBridge }> = ({ bridge }): ReactNode => (
  <HostBridgeProvider value={bridge}>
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
          <ShareSplitButton
            sharing
            size="lg"
            onShare={() => {}}
            onSettings={() => {}}
            shares={[1, 2]}
            onEdit={() => {}}
            onShareAnother={() => {}}
          />
        </div>
      </TooltipProvider>
    </PopupLayer>
  </HostBridgeProvider>
);

describe.each([
  { where: "alone", bridge: nullHostBridge, grows: false },
  {
    where: "in a host that gives the call its window",
    bridge: { ...nullHostBridge, overlay: host },
    grows: true,
  },
])("The share menu $where", ({ bridge, grows }) => {
  beforeEach(async () => {
    await page.viewport(WIDTH, HEIGHT);
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
  });

  afterEach(async () => {
    document.body.removeAttribute("data-element-call-root");
    await page.viewport(WIDTH, HEIGHT);
  });

  it("is drawn where it belongs from its first visible picture on", async () => {
    // The call view, which the stylesheet holds in place by this id
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    onTestFinished(() => root.remove());
    render(<Call bridge={bridge} />, { container: root });

    const chevron = document.querySelector(
      "[data-testid='incall_screenshare_settings']",
    )!;
    const pictures: Picture[] = [];
    const stop = everyPicture(() => {
      const menu = document.querySelector("[role='menu']");
      if (menu === null || opacity(menu) === 0) return;
      const m = menu.getBoundingClientRect();
      const c = chevron.getBoundingClientRect();
      pictures.push({
        time: performance.now(),
        frame: innerWidth,
        place: `${(m.left - c.left).toFixed(1)},${(m.top - c.top).toFixed(1)}`,
      });
    });
    onTestFinished(stop);

    await userEvent.click(chevron);
    // 300 ms from the first visible picture
    await expect
      .poll(() => (pictures.at(-1)?.time ?? 0) - (pictures[0]?.time ?? 0), {
        timeout: 3000,
      })
      .toBeGreaterThan(300);
    stop();

    // Over the call's own frame, and over the window where the host gives it
    expect(pictures.some((p) => p.frame > WIDTH)).toBe(grows);
    // Above the chevron, and in the same place in every picture
    const [left, top] = pictures[0].place.split(",").map(Number);
    expect(top).toBeLessThan(0);
    expect(left).toBeLessThan(0);
    expect(new Set(pictures.map((p) => p.place))).toEqual(
      new Set([pictures[0].place]),
    );
    await userEvent.keyboard("{Escape}");
  });
});

interface Picture {
  time: number;
  /** The frame's width. */
  frame: number;
  /** Where the menu is from its chevron. */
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
