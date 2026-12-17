// Entry point of the downloadable bundle. Source checkouts use daemon.ts.
import { installHerdr } from "./daemon/adapters/install-herdr.js";
import { settings, USAGE } from "./daemon/entrypoints/cli.js";
import { daemonOnHc } from "./daemon/wiring.js";

const computer = settings(process.env);
delete process.env.ACE_TOKEN;
if (!computer) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  try {
    const core = await installHerdr();
    if (core !== "hc") console.log("Herdr Core for this computer: " + core);
    process.exitCode = await daemonOnHc(computer, core);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not connect the computer.");
    process.exitCode = 1;
  }
}
