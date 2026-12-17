import { githubMigrations } from "./github/wiring.js";
import { identityMigrations } from "./identity/wiring.js";
import { kanbanMigrations } from "./kanban/wiring.js";
import { logOnStdout } from "./log/wiring.js";
import { schemaOnPostgres } from "./schema/wiring.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");

const { migrate, close } = await schemaOnPostgres(databaseUrl, [identityMigrations, kanbanMigrations, githubMigrations], logOnStdout().log);
const { text, ok } = await migrate();
console.log(text);
if (!ok) process.exitCode = 1;
await close();
