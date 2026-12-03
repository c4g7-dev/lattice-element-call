/*
Copyright 2026 InterCom contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { initReactI18next } from "react-i18next";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { logger } from "matrix-js-sdk/lib/logger";

import EN from "../locales/en/app.json";
import { Config } from "./config/Config";
import { i18n } from "./utils/i18n";
import { diagOutput } from "./diagnostics/diag";
import "./index.css";

// What src/vitest.setup.ts does for jsdom, without what a browser has itself
i18n
  .use(initReactI18next)
  .init({
    lng: "en",
    fallbackLng: "en",
    supportedLngs: ["en"],
    resources: { en: { translation: EN } },
    interpolation: { escapeValue: false },
  })
  .catch((e) => logger.warn("Failed to init i18n for testing", e));

Config.initDefault();
diagOutput.write = (): void => {};

afterEach(cleanup);
