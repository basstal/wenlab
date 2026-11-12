#!/usr/bin/env node
import { runGateCli } from "./cli/GateCli.mjs";

process.exitCode = await runGateCli("RemoteGate");
