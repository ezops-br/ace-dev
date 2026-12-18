import type { z } from "zod";

/**
 * One tool an agent can call. The handler gets the input and the caller the token resolved to.
 * It returns the text shown to the agent; a thrown Error becomes a tool error with its message.
 */
export type Tool<Caller, Shape extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  description: string;
  inputSchema: Shape;
  // Method syntax on purpose: lets a Tool with a specific input sit in a Tool[].
  handler(input: z.infer<z.ZodObject<Shape>>, caller: Caller): Promise<string>;
};

/** Resolves a bearer token to its caller. Null when the token is not valid. */
export type Authenticate<Caller> = (token: string) => Promise<Caller | null>;
