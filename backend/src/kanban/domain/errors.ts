// The three ways a rule says no. An entrypoint maps them: HTTP answers 400, 404 and 403.

/** The input breaks a rule. */
export class Invalid extends Error {}

/** The id is unknown, or behind the workspace wall. */
export class NotFound extends Error {}

/** The caller may not do this. The message says who may. */
export class Forbidden extends Error {}
