import { identityOnPostgres } from "./identity/wiring.js";
import { logOnStdout } from "./log/wiring.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");

const { seed, close } = identityOnPostgres(databaseUrl, logOnStdout().log);
console.log(await seed());
await close();
