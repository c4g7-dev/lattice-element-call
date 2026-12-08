/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How far the call's controls give way to fit the width they have, step by
 * step: 0 as designed; 1 smaller buttons, closer together; 2 without who
 * watches our share (its own tile still says); 3 without raising a hand; 4
 * without the layout switch; 5 without the share button, as upstream has it
 * on its narrowest windows. Upstream's own narrow rules stay in the
 * stylesheet as they were.
 */
export const MAX_CONTROLS_DENSITY = 5;

/**
 * Whether anything of the row reaches past the box it is drawn in: out of it,
 * or into its padding, which a row centred in it spills into on both sides.
 */
function overflows(row: HTMLElement): boolean {
  if (row.scrollWidth > row.clientWidth + 1) return true;
  const box = row.getBoundingClientRect();
  if (box.width === 0) return false;
  const style = getComputedStyle(row);
  const left =
    box.left +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.paddingLeft);
  const right =
    box.right -
    parseFloat(style.borderRightWidth) -
    parseFloat(style.paddingRight);
  for (const part of [...row.children, ...row.querySelectorAll("button")]) {
    const r = part.getBoundingClientRect();
    if (r.width > 0 && (r.left < left - 1 || r.right > right + 1)) return true;
  }
  return false;
}

/**
 * The density at which the controls fit their row, measured: from the
 * densest that is needed at this width and with these controls, before
 * anything is painted. It is measured again from 0 whenever the width or
 * the set of controls changes, and climbs (never falls back, which could go
 * back and forth) while the row grows by itself, a device menu appearing.
 *
 * @param row - the box the controls are drawn in, which overflows where they do not fit
 * @param content - what the controls are now, as a key that changes with them
 */
export function useControlsFit(
  row: RefObject<HTMLElement | null>,
  content: string,
): number {
  const [width, setWidth] = useState(0);
  const key = `${width}:${content}`;
  const [fit, setFit] = useState({ key, density: 0 });
  const density = fit.key === key ? fit.density : 0;

  // The width it has, followed
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null || typeof ResizeObserver !== "function") return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return (): void => observer.disconnect();
  }, [row]);

  // A step denser for as long as the controls do not fit, each step drawn
  // and measured before the window paints
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return;
    if (density < MAX_CONTROLS_DENSITY && overflows(element))
      setFit({ key, density: density + 1 });
    else if (fit.key !== key) setFit({ key, density });
  }, [row, key, density, fit.key]);

  // The controls growing by themselves at this width (a device menu that
  // appears): denser, never looser
  useLayoutEffect(() => {
    const element = row.current;
    const inner = element?.firstElementChild;
    if (!element || !inner || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      if (overflows(element))
        setFit((now) =>
          now.key === key && now.density < MAX_CONTROLS_DENSITY
            ? { key, density: now.density + 1 }
            : now,
        );
    });
    for (const child of element.children) observer.observe(child);
    return (): void => observer.disconnect();
  }, [row, key]);

  return density;
}
