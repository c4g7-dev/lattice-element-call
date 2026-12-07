/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The call in the greys of the host's dark theme (intercom.css), in a real
 * browser with the app's style sheets: Lattice Midnight's by default, Lattice
 * Dark's when the host names that theme (data-host-theme, see useTheme.ts),
 * also for an element further in that takes the dark theme again.
 */

const MIDNIGHT = { canvas: "#070708", tile: "#131316", chosen: "#222227" };
const DARK = { canvas: "#0a0a0c", tile: "#121215", chosen: "#232328" };

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

/** The colours an element is given by Compound's tokens. */
function greys(element: HTMLElement): Record<string, string> {
  const probe = document.createElement("div");
  element.append(probe);
  const read = (token: string): string => {
    probe.style.backgroundColor = `var(${token})`;
    return getComputedStyle(probe).backgroundColor;
  };
  const result = {
    canvas: read("--cpd-color-bg-canvas-default"),
    tile: read("--video-tile-background"),
    chosen: read("--cpd-color-bg-subtle-primary"),
  };
  probe.remove();
  return result;
}

const expected = (palette: typeof MIDNIGHT): Record<string, string> => ({
  canvas: rgb(palette.canvas),
  tile: rgb(palette.tile),
  chosen: rgb(palette.chosen),
});

describe("The call's dark greys", () => {
  let nested: HTMLElement;

  beforeEach(() => {
    document.body.setAttribute("data-element-call-root", "");
    document.body.classList.add("cpd-theme-dark");
    nested = document.createElement("div");
    nested.className = "cpd-theme-dark";
    document.body.append(nested);
  });

  afterEach(() => {
    nested.remove();
    document.body.removeAttribute("data-element-call-root");
    document.body.removeAttribute("data-host-theme");
    document.body.classList.remove("cpd-theme-dark");
  });

  it("are Lattice Midnight's when the host names no theme, or its default", () => {
    expect(greys(document.body)).toEqual(expected(MIDNIGHT));
    document.body.setAttribute("data-host-theme", "custom-InterCom Dark");
    expect(greys(document.body)).toEqual(expected(MIDNIGHT));
    expect(greys(nested)).toEqual(expected(MIDNIGHT));
  });

  it("are Lattice Dark's when the host shows that theme, further in too", () => {
    document.body.setAttribute("data-host-theme", "custom-Lattice Dark");
    expect(greys(document.body)).toEqual(expected(DARK));
    expect(greys(nested)).toEqual(expected(DARK));
  });
});
