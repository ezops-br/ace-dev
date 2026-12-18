import { daemonOnHc } from "./daemon/wiring.js";

process.exit(await daemonOnHc());
