#!/usr/bin/env node
// The executable: it always runs the command. main.ts only exports, so tests
// can import it, and nothing compares this file's path with how it was
// started, which a bin link or a folder name with spaces would defeat.
import { run } from "./main.js";

run();
