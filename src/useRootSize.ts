/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useEffect, useMemo, useState } from "react";
import { distinctUntilChanged, map } from "rxjs";

import { useRootElement } from "./RootElementContext";
import { useHostBridge } from "./HostBridge";
import { holdWhileOverlay$, hostOverlayOf } from "./useHostOverlay";
import { overlayArm } from "./state/hostOverlay";
import { useLatest } from "./useLatest";
import { type ElementSize, observeElementSize$ } from "./utils/elementSize";

/**
 * Whether the space Element Call is drawn in satisfies a condition on its
 * size: the counterpart of {@link useMediaQuery} for the container rather than
 * the viewport, and of the `@container element-call` queries in the
 * stylesheets. The two are the same thing standalone, where the root is the
 * page; for a component in a corner of a host's page they are not, and it is
 * the corner that matters.
 *
 * Re-renders only when the answer changes, not on every pixel of resize.
 */
export function useRootSizeMatches(
  matches: (size: ElementSize) => boolean,
): boolean {
  const rootElement = useRootElement();
  const overlay = hostOverlayOf(useHostBridge());
  // The latest predicate, so that an inline arrow does not resubscribe on
  // every render
  const latestMatches = useLatest(matches);
  // Held while a dialog of the call has the host's whole window: the root is
  // the window's size then, the call is not
  const size$ = useMemo(
    () => holdWhileOverlay$(overlay, observeElementSize$(rootElement)),
    [overlay, rootElement],
  );
  const [result, setResult] = useState(() => {
    // What size$ starts with, without observing the root for it
    const own = overlayArm(overlay.state$.value);
    return matches(
      own === undefined
        ? { width: rootElement.clientWidth, height: rootElement.clientHeight }
        : { width: Math.round(own.width), height: Math.round(own.height) },
    );
  });

  useEffect(() => {
    const subscription = size$
      .pipe(
        map((size) => latestMatches.current(size)),
        distinctUntilChanged(),
      )
      .subscribe(setResult);
    return (): void => subscription.unsubscribe();
  }, [size$, latestMatches]);

  return result;
}
