/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test, expect, vi } from "vitest";
import {
  act,
  fireEvent,
  isInaccessible,
  render,
  screen,
} from "@testing-library/react";
import { axe } from "vitest-axe";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@vector-im/compound-web";
import { BehaviorSubject } from "rxjs";
import { RTC_CALL_INTENT_AUDIO } from "matrix-js-sdk/lib/matrixrtc";

import { SpotlightTile } from "./SpotlightTile";
import {
  mockMediaDevices,
  mockRtcMembership,
  mockLocalMedia,
  mockRemoteMedia,
  mockRemoteScreenShare,
} from "../utils/test";
import {
  ShareTileViewModel,
  SpotlightTileViewModel,
} from "../state/TileViewModel";
import { FOCUS_CLICK_DELAY_MS, TileFocusContext } from "./TileFocus";
import { type MediaViewModel } from "../state/media/MediaViewModel";
import { constant } from "../state/Behavior";
import {
  createRingingMedia,
  type RingingMediaViewModel,
} from "../state/media/RingingMediaViewModel";

global.IntersectionObserver = class MockIntersectionObserver {
  public observe(): void {}
  public unobserve(): void {}
  public disconnect(): void {}
} as unknown as typeof IntersectionObserver;

test("SpotlightTile is accessible", async () => {
  const vm1 = mockRemoteMedia(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {
      rawDisplayName: "Alice",
      getMxcAvatarUrl: () => "mxc://adfsg",
    },
    [],
  );

  const vm2 = mockLocalMedia(
    mockRtcMembership("@bob:example.org", "BBBB"),
    {
      rawDisplayName: "Bob",
      getMxcAvatarUrl: () => "mxc://dlskf",
    },
    [],
    mockMediaDevices({}),
  );

  const user = userEvent.setup();
  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm1, vm2]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable={true}
    />,
  );

  expect(await axe(container)).toHaveNoViolations();
  // Alice should be in the spotlight, with her name and avatar on the
  // first page
  screen.getByText("Alice");
  const aliceAvatar = screen.getByRole("img");
  expect(screen.queryByRole("button", { name: "common.back" })).toBe(null);
  // Bob should be out of the spotlight, and therefore invisible
  expect(isInaccessible(screen.getByText("Bob"))).toBe(true);
  // Now navigate to Bob
  await user.click(screen.getByRole("button", { name: "Next" }));
  screen.getByText("Bob");
  expect(screen.getByRole("img")).not.toBe(aliceAvatar);
  expect(isInaccessible(screen.getByText("Alice"))).toBe(true);
  // Can toggle whether the tile is expanded
  await user.click(screen.getByRole("button", { name: "Expand" }));
  expect(toggleExpanded).toHaveBeenCalled();
});

test("Screen share volume UI is shown when screen share has audio", async () => {
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {},
    [],
  );

  vi.spyOn(vm, "audioEnabled$", "get").mockReturnValue(constant(true));

  const toggleExpanded = vi.fn();
  const { container } = render(
    <TooltipProvider>
      <SpotlightTile
        vm={
          new SpotlightTileViewModel(
            constant([vm]),
            constant(false),
            constant("solid"),
          )
        }
        targetWidth={300}
        targetHeight={200}
        expanded={false}
        onToggleExpanded={toggleExpanded}
        showIndicators
        showNameTags
        showRingingStatus
        focusable
      />
    </TooltipProvider>,
  );

  expect(await axe(container)).toHaveNoViolations();

  // Volume menu button should exist
  expect(screen.queryByRole("button", { name: /volume/i })).toBeInTheDocument();
});

test("Screen share volume UI is hidden when screen share has no audio", async () => {
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@alice:example.org", "AAAA"),
    {},
    [],
  );

  vi.spyOn(vm, "audioEnabled$", "get").mockReturnValue(constant(false));

  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable
    />,
  );

  expect(await axe(container)).toHaveNoViolations();

  // Volume menu button should not exist
  expect(
    screen.queryByRole("button", { name: /volume/i }),
  ).not.toBeInTheDocument();
});

test("SpotlightTile displays ringing media", async () => {
  const pickupState$ = new BehaviorSubject<
    RingingMediaViewModel["pickupState$"]["value"]
  >("ringing");
  const vm = createRingingMedia({
    pickupState$,
    id: "test",
    intent: RTC_CALL_INTENT_AUDIO,
    userId: "@alice:example.org",
    displayName$: constant("Alice"),
    mxcAvatarUrl$: constant(undefined),
  });

  const toggleExpanded = vi.fn();
  const { container } = render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(
          constant([vm]),
          constant(false),
          constant("solid"),
        )
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={toggleExpanded}
      showIndicators
      showNameTags
      showRingingStatus
      focusable={true}
    />,
  );

  expect(await axe(container)).toHaveNoViolations();
  // Alice should be in the spotlight with the right status
  screen.getByText("Alice");
  screen.getByText("Calling…");

  // Now we time out ringing to Alice
  act(() => pickupState$.next("timeout"));
  screen.getByText("Call ended");
});

test("SpotlightTile shows its new first page when the page it showed is gone", () => {
  // A share is shown, then the camera that was clicked takes its place
  const share = mockRemoteScreenShare(
    mockRtcMembership("@alice:example.org", "AAAA"),
    { rawDisplayName: "Alice" },
    [],
  );
  const bob = mockRemoteMedia(
    mockRtcMembership("@bob:example.org", "BBBB"),
    { rawDisplayName: "Bob" },
    [],
  );
  const media$ = new BehaviorSubject<MediaViewModel[]>([share]);
  render(
    <SpotlightTile
      vm={
        new SpotlightTileViewModel(media$, constant(false), constant("solid"))
      }
      targetWidth={300}
      targetHeight={200}
      expanded={false}
      onToggleExpanded={null}
      showIndicators
      showNameTags
      showRingingStatus
      focusable
    />,
  );
  expect(isInaccessible(screen.getByText("Alice"))).toBe(false);
  act(() => media$.next([bob]));
  // Not hidden as a page out of view while the pager has yet to report
  expect(isInaccessible(screen.getByText("Bob"))).toBe(false);
});

test("a share in a tile of its own is focused with a click", () => {
  vi.useFakeTimers();
  try {
    const share = mockRemoteScreenShare(
      mockRtcMembership("@alice:example.org", "AAAA"),
      { rawDisplayName: "Alice" },
      [],
    );
    const toggle = vi.fn();
    render(
      <TileFocusContext value={{ toggle }}>
        <SpotlightTile
          vm={new ShareTileViewModel(share)}
          targetWidth={180}
          targetHeight={135}
          expanded={false}
          onToggleExpanded={null}
          showIndicators
          showNameTags
          showRingingStatus
          focusable
        />
      </TileFocusContext>,
    );
    fireEvent.click(screen.getByTestId("videoTile"), { detail: 1 });
    act(() => void vi.advanceTimersByTime(FOCUS_CLICK_DELAY_MS));
    expect(toggle).toHaveBeenCalledExactlyOnceWith(`screen share:${share.id}`);
  } finally {
    vi.useRealTimers();
  }
});

function renderShare(vm: MediaViewModel): ReturnType<typeof render> {
  return render(
    <TooltipProvider>
      <SpotlightTile
        vm={
          new SpotlightTileViewModel(
            constant([vm]),
            constant(false),
            constant("solid"),
          )
        }
        targetWidth={600}
        targetHeight={400}
        expanded={false}
        onToggleExpanded={vi.fn()}
        showIndicators
        showNameTags
        showRingingStatus
        focusable
      />
    </TooltipProvider>,
  );
}

test("a share nobody here watches offers Watch stream, and nothing else", async () => {
  const user = userEvent.setup();
  const watched$ = new BehaviorSubject(false);
  const watch = vi.fn(() => watched$.next(true));
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@bob:example.org", "BBBB"),
    { rawDisplayName: "Bob Example" },
    [],
    { watched$, watch },
  );
  const { container } = renderShare(vm);
  expect(await axe(container)).toHaveNoViolations();

  screen.getByText("Bob Example is streaming");
  expect(screen.queryByTestId("tile_fullscreen")).not.toBeInTheDocument();
  expect(screen.queryByTestId("tile_pop_out")).not.toBeInTheDocument();
  expect(screen.queryByTestId("tile_stop_watching")).not.toBeInTheDocument();
  // Nobody watches: no count
  expect(screen.queryByTestId("share_viewers")).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Watch stream" }));
  expect(watch).toHaveBeenCalledOnce();
  expect(screen.queryByTestId("stream_prompt")).not.toBeInTheDocument();
});

test("a watched share offers Stop watching", () => {
  const stopWatching = vi.fn();
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@bob:example.org", "BBBB"),
    { rawDisplayName: "Bob Example" },
    [],
    { watched$: constant(true), stopWatching },
  );
  renderShare(vm);
  expect(screen.queryByTestId("stream_prompt")).not.toBeInTheDocument();
  // Among the actions shown while the tile is pointed at
  fireEvent.click(screen.getByRole("button", { name: "Stop watching" }));
  expect(stopWatching).toHaveBeenCalledOnce();
});

test("a share shows how many watch it, and who", () => {
  const vm = mockRemoteScreenShare(
    mockRtcMembership("@bob:example.org", "BBBB"),
    { rawDisplayName: "Bob Example" },
    [],
    {
      watched$: constant(false),
      viewers$: constant([
        {
          userId: "@carol:example.org",
          name: "Carol Sample",
          you: false,
          olderApp: false,
        },
        {
          userId: "@dave:example.org",
          name: "Dave Placeholder",
          you: false,
          olderApp: true,
        },
      ]),
    },
  );
  renderShare(vm);
  expect(screen.getByTestId("share_viewers_count")).toHaveTextContent("2");
  screen.getByRole("button", { name: "2 watching" });
  const list = screen.getByRole("tooltip", { hidden: true });
  expect(list).toHaveTextContent("Carol Sample");
  expect(list).toHaveTextContent("Dave Placeholder");
  expect(list).toHaveTextContent("Older app: sees every stream");
});
