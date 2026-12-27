// SPDX-FileCopyrightText: 2026 SAKAIDA Atsushi
// SPDX-License-Identifier: AGPL-3.0-only

/** Runs before each unit test file (`setupFiles` of `vitest.config.ts`) */

import { stopClock } from './clock.js';

stopClock();
