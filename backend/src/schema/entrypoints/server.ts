import type { ServerResponse } from "node:http";
import type { Schema } from "../application/schema.js";

/** Why the server can not start on this database, or null when it can. */
export async function startRefusal(schema: Schema): Promise<string | null> {
  const state = await schema.state();
  if (state === "down") return "The database does not answer, so the server can not check its schema and does not start.";
  if (state === "behind") {
    return "The database does not have the schema this code needs. Run `npm run db:migrate` first: the server does not create tables.";
  }
  return null;
}

/** GET /ready: 200 when the database answers and has the schema this code expects, else 503. No body. */
export async function ready(schema: Schema, res: ServerResponse): Promise<void> {
  res.writeHead((await schema.state()) === "ready" ? 200 : 503).end();
}
