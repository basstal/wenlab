#!/usr/bin/env node
import { runGateCli } from "./cli/gate-cli.mjs";

process.exitCode = await runGateCli("RemoteGate");
