/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  createContext,
  type FC,
  type ReactNode,
  use,
  useLayoutEffect,
  useState,
} from "react";
import { PortalRoot } from "@vector-im/compound-web";

import { useRootElement } from "./RootElementContext";

/** The attribute the stylesheet finds the layer by (see `intercom.css`). */
export const POPUP_LAYER_ATTRIBUTE = "data-intercom-popups";

const InPopupLayer = createContext(false);

interface Props {
  children: ReactNode;
}

/**
 * Floats the menus and tooltips of the call in a layer of their own over the
 * page rather than in its body: a layer the stylesheet holds where it holds
 * the call view while a dialog has the host's window (`intercom.css`).
 *
 * A menu is placed against its button in the frame's coordinates. The host
 * gives the frame its whole window a moment after the menu opens (see
 * useHostOverlay): the frame's corner moves to the window's, and the
 * stylesheet keeps the call view where it was from the first picture of the
 * larger frame. A menu in the body kept its place in the frame for that
 * picture, as far left and up of its button as the call is from the window's
 * corner, until the resize of the next one placed it again. In the layer it
 * is placed against the layer, which moves with the call view in the same
 * picture.
 */
export const PopupLayer: FC<Props> = ({ children }): ReactNode => {
  const rootElement = useRootElement();
  const [layer] = useState(() => {
    const element = rootElement.ownerDocument.createElement("div");
    element.setAttribute(POPUP_LAYER_ATTRIBUTE, "");
    return element;
  });
  useLayoutEffect(() => {
    // After the call view, so that what floats is drawn over it
    rootElement.append(layer);
    return (): void => layer.remove();
  }, [rootElement, layer]);
  return (
    <PortalRoot root={layer}>
      <InPopupLayer value={true}>{children}</InPopupLayer>
    </PortalRoot>
  );
};

/**
 * Inside a dialog: its menus and tooltips float in the body with the dialog,
 * over it. The dialog is not held in place: it has the whole frame.
 */
export const DialogPopups: FC<Props> = ({ children }): ReactNode => {
  const rootElement = useRootElement();
  return use(InPopupLayer) ? (
    <PortalRoot root={rootElement}>
      <InPopupLayer value={false}>{children}</InPopupLayer>
    </PortalRoot>
  ) : (
    children
  );
};
