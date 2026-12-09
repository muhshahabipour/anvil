#!/usr/bin/env node
// The `anvil` command: the interactive session, plus everything main.ts does.
import { main, run } from "./commands.ts";
import { interactive } from "./tui.ts";

run(main(interactive));
