/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ReactNode } from "react";
import { act, render } from "@testing-library/react";
import { BehaviorSubject } from "rxjs";
import { expect, test, vi } from "vitest";

import { type CallLayout } from "./CallLayout";
import { makeGridLayout } from "./GridLayout";
import { makeSpotlightLandscapeLayout } from "./SpotlightLandscapeLayout";
import { makeSpotlightPortraitLayout } from "./SpotlightPortraitLayout";
import { type LayoutProps } from "./Grid";
import { constant } from "../state/Behavior";
import { type Alignment } from "../state/layout-types";
import { type UserMediaViewModel } from "../state/media/UserMediaViewModel";
import {
  GridTileViewModel,
  SpotlightTileViewModel,
  type TileViewModel,
} from "../state/TileViewModel";
import { makeOneOnOneMobileLayout } from "./OneOnOneMobileLayout";
import { makeSpotlightExpandedLayout } from "./SpotlightExpandedLayout";
import { makeOneOnOneDesktopLayout } from "./OneOnOneDesktopLayout";

// Grid supplies these hooks to the layouts it renders; on their own the
// layouts have no grid to report to
vi.mock("./Grid", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useUpdateLayout: (): void => {},
  useVisibleTiles: (): void => {},
}));

const minBounds$ = constant({ width: 800, height: 800 });

const spotlight = {
  vm: new SpotlightTileViewModel(
    constant([]),
    constant(false),
    constant("solid"),
  ),
  alignment$: constant<Alignment>({ inline: "end", block: "end" }),
  onDrag: () => {},
};
const grid = Array.from(
  { length: 3 },
  () => new GridTileViewModel(constant({} as UserMediaViewModel)),
);
const pip = {
  alignment$: constant<Alignment>({ inline: "end", block: "end" }),
  onDrag: () => {},
  vm: { id: "pip" } as GridTileViewModel,
  size$: constant("sm" as const),
};

const Slot: LayoutProps<unknown, TileViewModel, HTMLDivElement>["Slot"] = ({
  id,
  model,
  onDrag,
  children,
  ...props
}) => (
  <div data-testid={`slot-${id}`} {...props}>
    {children}
  </div>
);

function snapshotLayout<Model>(layout: CallLayout<Model>, model: Model): void {
  const {
    foreground,
    scrolling: Scrolling,
    fixed: Fixed,
  } = layout({ minBounds$ });
  const scrollingLayer = <Scrolling model={model} Slot={Slot} />;
  const fixedLayer = <Fixed model={model} Slot={Slot} />;
  const { container } = render(
    foreground === "fixed" ? (
      <>
        {scrollingLayer}
        {fixedLayer}
      </>
    ) : (
      <>
        {fixedLayer}
        {scrollingLayer}
      </>
    ),
  );
  expect(container).toMatchSnapshot();
}

test("grid layout", () =>
  snapshotLayout(makeGridLayout, {
    type: "grid",
    spotlight,
    grid,
    setVisibleTiles: () => {},
  }));

test("spotlight landscape layout", () =>
  snapshotLayout(makeSpotlightLandscapeLayout, {
    type: "spotlight-landscape",
    spotlight,
    shares: [],
    grid,
    setVisibleTiles: () => {},
  }));

test("spotlight landscape layout keeps the strip beside the spotlight and clear of the controls", () => {
  const layers = makeSpotlightLandscapeLayout({
    minBounds$: constant({ width: 2560, height: 420 }),
    controlsClearance$: constant({ top: 0, bottom: 88 }),
  });
  const model = {
    type: "spotlight-landscape" as const,
    spotlight,
    shares: [],
    grid,
    setVisibleTiles: (): void => {},
  };
  for (const Layer of [layers.fixed, layers.scrolling]) {
    const { container, unmount } = render(<Layer model={model} Slot={Slot} />);
    const layer = container.firstElementChild as HTMLElement;
    // The spotlight as wide as it can use at this height, not the rest of
    // the width; the strip's three tiles in two columns, ending above the
    // controls
    expect(
      parseFloat(layer.style.getPropertyValue("--spotlight-width")),
    ).toBeCloseTo((420 * 17) / 9);
    expect(layer.style.getPropertyValue("--strip-width")).toBe("380px");
    expect(layer.style.getPropertyValue("--strip-padding-end")).toBe("46px");
    unmount();
  }
});

test.each(["spotlight expanded", "one-on-one mobile"] as const)(
  "%s layout moves its PiP as the controls' place changes",
  (layout) => {
    const controlsClearance$ = new BehaviorSubject({ top: 0, bottom: 0 });
    const inputs = { minBounds$, controlsClearance$ };
    let Scrolling: () => ReactNode;
    if (layout === "spotlight expanded") {
      const { scrolling: Layer } = makeSpotlightExpandedLayout(inputs);
      const model = {
        type: "spotlight-expanded" as const,
        spotlight: spotlight.vm,
        pip,
      };
      Scrolling = (): ReactNode => <Layer model={model} Slot={Slot} />;
    } else {
      const { scrolling: Layer } = makeOneOnOneMobileLayout(inputs);
      const model = {
        type: "one-on-one-mobile" as const,
        spotlight: spotlight.vm,
        pip,
      };
      Scrolling = (): ReactNode => <Layer model={model} Slot={Slot} />;
    }
    const { container } = render(<Scrolling />);
    const layer = container.firstElementChild as HTMLElement;
    expect(
      layer.style.getPropertyValue("--call-view-controls-clearance-bottom"),
    ).toBe("0px");
    // Rendered again (for Grid to measure the PiP's slot again), not only
    // restyled
    act(() => controlsClearance$.next({ top: 0, bottom: 88 }));
    expect(
      layer.style.getPropertyValue("--call-view-controls-clearance-bottom"),
    ).toBe("88px");
  },
);

test("spotlight portrait layout", () =>
  snapshotLayout(makeSpotlightPortraitLayout, {
    type: "spotlight-portrait",
    spotlight,
    shares: [],
    grid,
    setVisibleTiles: () => {},
  }));

test("spotlight expanded layout", () =>
  snapshotLayout(makeSpotlightExpandedLayout, {
    type: "spotlight-expanded",
    spotlight: spotlight.vm,
    pip,
  }));

test("one-on-one desktop layout", () =>
  snapshotLayout(makeOneOnOneDesktopLayout, {
    type: "one-on-one-desktop",
    spotlight: { id: "spotlight" } as GridTileViewModel,
    pip,
  }));

test("one-on-one mobile layout", () =>
  snapshotLayout(makeOneOnOneMobileLayout, {
    type: "one-on-one-mobile",
    spotlight: spotlight.vm,
    pip,
  }));
