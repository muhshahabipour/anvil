#!/usr/bin/env node
// Entry for the hosts: the desktop app and the VS Code extension bundle this as server.mjs (`app-server`).
// No interactive UI here; the `anvil` command is cli.ts.
import { main, run } from "./commands.ts";

run(main());
