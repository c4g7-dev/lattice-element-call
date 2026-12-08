/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import { Menu, MenuItem } from "@vector-im/compound-web";
import { type FC } from "react";

import { POPUP_LAYER_ATTRIBUTE, PopupLayer } from "./PopupLayer";
import { Modal } from "./Modal";

const OpenMenu: FC<{ title: string }> = ({ title }) => (
  <Menu
    title={title}
    open
    onOpenChange={() => {}}
    trigger={<button>{title}</button>}
  >
    <MenuItem label="Edit stream" onSelect={() => {}} />
  </Menu>
);

const layer = (): Element | null =>
  document.querySelector(`[${POPUP_LAYER_ATTRIBUTE}]`);

test("the call's menus float in the layer, after the call", () => {
  const { container } = render(
    <PopupLayer>
      <OpenMenu title="Stream options" />
    </PopupLayer>,
  );
  expect(layer()).not.toBeNull();
  expect(layer()!.parentElement).toBe(document.body);
  // Drawn over the call: later in the page
  expect(
    container.compareDocumentPosition(layer()!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(layer()!.contains(screen.getByRole("menu"))).toBe(true);
});

test("a dialog's menus float with the dialog, not in the layer", () => {
  render(
    <PopupLayer>
      <Modal title="Settings" open>
        <OpenMenu title="Devices" />
      </Modal>
    </PopupLayer>,
  );
  const menu = screen.getByRole("menu", { hidden: true });
  expect(layer()!.contains(menu)).toBe(false);
  expect(document.body.contains(menu)).toBe(true);
});

test("the layer goes with the call", () => {
  const { unmount } = render(
    <PopupLayer>
      <p>The call</p>
    </PopupLayer>,
  );
  expect(layer()).not.toBeNull();
  unmount();
  expect(layer()).toBeNull();
});

test("menus float in the page's body where there is no layer", () => {
  render(<OpenMenu title="Stream options" />);
  expect(layer()).toBeNull();
  expect(document.body.contains(screen.getByRole("menu"))).toBe(true);
});
