/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type CSSProperties } from "react";

import { constant, type Behavior } from "../state/Behavior";
import { useBehavior } from "../useBehavior";
import {
  type ControlsClearance,
  noClearance,
} from "./spotlightLandscapeArrangement";

declare module "react" {
  interface CSSProperties {
    "--call-view-controls-clearance-top"?: string;
    "--call-view-controls-clearance-bottom"?: string;
  }
}

const noControlsClearance$ = constant(noClearance);

/**
 * The style of a layout's layer whose slots keep clear of the controls drawn
 * over the call (a PiP). The layer has to be rendered again when the
 * clearance changes, for Grid to see its slots move: Grid measures them only
 * when it is resized or a layer is rendered.
 */
export function useControlsClearanceStyle(
  controlsClearance$: Behavior<ControlsClearance> | undefined,
): CSSProperties {
  const clearance = useBehavior(controlsClearance$ ?? noControlsClearance$);
  return {
    "--call-view-controls-clearance-top": `${clearance.top}px`,
    "--call-view-controls-clearance-bottom": `${clearance.bottom}px`,
  };
}
