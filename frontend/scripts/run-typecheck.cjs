#!/usr/bin/env node
"use strict";

// Keep package checks protected even before the bridge image preload rolls out.
require("./heavy-check-guard.cjs").check();
require("typescript/lib/tsc.js");
