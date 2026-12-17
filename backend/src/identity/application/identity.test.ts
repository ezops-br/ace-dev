import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLog } from "../../log/domain/memory-log.js";
import { countingSecrets, memoryIdentityStore } from "../adapters/memory-identity-store.js";
import { NoSuchAgent, ONLY_ITS_OWNER } from "../domain/agent.js";
import type { Caller } from "../domain/caller.js";
import { CONNECTED_SECONDS, InvalidComputer, SANDBOX_COMPUTER } from "../domain/computer.js";
import {
  ACE_SERVER_NAME,
  BAD_SERVER_NAME,
  BAD_SERVER_TOKEN,
  BY_HAND_NO_SERVER,
  NO_SERVER_KEY,
  PLAIN_HTTP_ONLY_HERE,
  SECRET_IN_URL,
  nameTaken,
} from "../domain/mcp-server.js";
import { SESSION_DAYS } from "../domain/session.js";
import { AlreadyMember, NoSuchPerson, NotAllowed, ONLY_AN_OWNER } from "../domain/people.js";
import { InvalidUser } from "../domain/user.js";
import { type Identity, identity } from "./identity.js";
import type { Vault } from "./ports.js";

/** A vault the tests can read: the sealed value is not the text, and opens back to it. */
const plainVault: Vault = {
  seal: (text) => `sealed(${text})`,
  open: (sealed) => sealed.slice("sealed(".length, -1),
};

const input = { workspace: "ACE", human: { name: "Ana", email: "ana@example.com" }, agent: "Bot" };
const DAY = 24 * 60 * 60 * 1000;

const ana: Caller = { userId: 1, name: "Ana", kind: "human", workspaceId: 1, role: "owner", runId: null, computerName: null, computerId: null };

/** A seeded app with a clock the test can move. The seed makes secret-1 (password) and no token. */
async function seeded(managedAgent = false) {
  const memory = memoryIdentityStore(managedAgent);
  const clock = { now: new Date("2026-01-01T00:00:00Z") };
  const log = memoryLog();
  const app = identity(memory.store, countingSecrets(), () => clock.now, plainVault, log);
  const made = await app.seed(input);
  return { memory, clock, app, log, password: made!.password };
}

/** A token of Ana's agent (user 2), made by its own use case after the seed, for the tests about tokens. */
async function agentToken(app: Identity) {
  return (await app.addAgentToken(ana, 2)).token;
}

test("seed creates one workspace, its human owner and one agent of that human, and makes no token", async () => {
  const { memory, password } = await seeded();

  assert.equal(password, "secret-1");
  assert.deepEqual(memory.tokens, []);
  assert.deepEqual(memory.workspaces, ["ACE"]);
  assert.deepEqual(memory.users, [
    { id: 1, name: "Ana", kind: "human", email: "ana@example.com", passwordHash: "slow(secret-1)", ownerId: null, start: null },
    { id: 2, name: "Bot", kind: "agent", email: null, passwordHash: null, ownerId: 1, start: "computer" },
  ]);
  assert.deepEqual(memory.members, [
    { workspaceId: 1, userId: 1, role: "owner" },
    { workspaceId: 1, userId: 2, role: "member" },
  ]);
});

test("the agent of the seed is the owner's default agent; the seed makes no ACE agent, with or without a managed agent", async () => {
  for (const managedAgent of [false, true]) {
    const { memory, app } = await seeded(managedAgent);
    assert.equal(memory.users.some((u) => u.name === "ACE"), false);
    assert.deepEqual(await memory.store.defaultAgent(1, 1), { managedAgentId: managedAgent ? 3 : null, defaultAgentId: 2 });
    assert.deepEqual(await app.defaultAgent(ana), { managedAgentId: managedAgent ? 3 : null, defaultAgentId: 2 });
  }
});

test("without a managed agent nothing makes ACE: the read, the roster and the save; only an agent of one's own may be chosen", async () => {
  const { memory, app } = await seeded();
  await app.addPerson(ana, bobInput);
  assert.deepEqual(await app.defaultAgent(bob), { managedAgentId: null, defaultAgentId: null });
  await app.workspaceRoster(1);
  assert.equal(await memory.store.managedAgent(1), null);
  await assert.rejects(app.saveDefaultAgent(bob, 2), InvalidUser);
  const own = await app.createAgent(bob, { name: "Bob Claude" });
  assert.deepEqual(await app.saveDefaultAgent(bob, own.id), { managedAgentId: null, defaultAgentId: own.id });
  assert.equal(memory.users.some((u) => u.name === "ACE"), false);

  // A removed default agent leaves no default.
  await app.removeAgent(bob, own.id);
  assert.deepEqual(await app.defaultAgent(bob), { managedAgentId: null, defaultAgentId: null });
});

test("with a managed agent ACE is made on first use, is the default when none is chosen, and may be chosen", async () => {
  const { memory, app } = await seeded(true);
  await app.addPerson(ana, bobInput);
  const { managedAgentId: ace } = await app.defaultAgent(bob);
  assert.deepEqual(await app.defaultAgent(bob), { managedAgentId: ace, defaultAgentId: ace });
  assert.equal(memory.users.filter((u) => u.name === "ACE").length, 1);
  assert.deepEqual(await app.saveDefaultAgent(bob, ace!), { managedAgentId: ace, defaultAgentId: ace });
  await assert.rejects(app.saveDefaultAgent(bob, 2), InvalidUser);
  assert.deepEqual(await app.defaultAgent(ana), { managedAgentId: ace, defaultAgentId: 2 });
});

test("a second seed returns nothing and adds nothing", async () => {
  const { memory, app } = await seeded();

  assert.equal(await app.seed(input), null);
  assert.equal(memory.workspaces.length, 1);
  assert.equal(memory.users.length, 2);
  assert.equal(memory.members.length, 2);
  assert.equal(memory.tokens.length, 0);
});

test("a valid token resolves to the caller: user, kind, workspace and role", async () => {
  const { app } = await seeded();
  const token = await agentToken(app);
  assert.deepEqual(await app.authenticate(token, "mcp"), {
    userId: 2,
    name: "Bot",
    kind: "agent",
    workspaceId: 1,
    role: "member",
    runId: null,
    computerName: null,
    computerId: null,
  });
});

test("an unknown token resolves to no caller", async () => {
  const { app } = await seeded();
  assert.equal(await app.authenticate("secret-9", "mcp"), null);
  assert.equal(await app.authenticate("secret-9", "daemon"), null);
});

test("login with the right password starts a session stored only as a hash", async () => {
  const { memory, clock, app, password } = await seeded();
  const secret = await app.login("ana@example.com", password);

  assert.equal(secret, "secret-2");
  assert.deepEqual(memory.sessions, [
    {
      secretHash: "hash(secret-2)",
      userId: 1,
      expiresAt: new Date(clock.now.getTime() + SESSION_DAYS * DAY),
    },
  ]);
  assert.deepEqual(await app.me(secret!), {
    user: memory.users[0],
    workspaces: [{ id: 1, name: "ACE", slug: "ace", role: "owner" }],
  });
});

test("a wrong password and an unknown email give the same answer and no session", async () => {
  const { memory, app, password } = await seeded();
  assert.equal(await app.login("ana@example.com", "wrong-password"), null);
  assert.equal(await app.login("nobody@example.com", password), null);
  assert.equal(memory.sessions.length, 0);
});

test("an agent can not log in: it has no password", async () => {
  const { memory, app } = await seeded();
  memory.users[1]!.email = "bot@example.com";
  assert.equal(await app.login("bot@example.com", ""), null);
});

test("a session works until its expiry and not after", async () => {
  const { clock, app, password } = await seeded();
  const secret = (await app.login("ana@example.com", password))!;
  const start = clock.now.getTime();

  clock.now = new Date(start + SESSION_DAYS * DAY - 1);
  assert.notEqual(await app.me(secret), null);
  assert.notEqual(await app.callerIn(secret, 1), "signed_out");

  clock.now = new Date(start + SESSION_DAYS * DAY);
  assert.equal(await app.me(secret), null);
  assert.equal(await app.callerIn(secret, 1), "signed_out");
});

test("logout ends the session", async () => {
  const { memory, app, password } = await seeded();
  const secret = (await app.login("ana@example.com", password))!;
  await app.logout(secret);
  assert.equal(memory.sessions.length, 0);
  assert.equal(await app.me(secret), null);
  assert.equal(await app.callerIn(secret, 1), "signed_out");
});

test("a session in a workspace of the user gives the caller, with the role of that workspace", async () => {
  const { memory, app, password } = await seeded();
  memory.workspaces.push("Second");
  memory.members.push({ workspaceId: 2, userId: 1, role: "member" });
  const secret = (await app.login("ana@example.com", password))!;

  assert.deepEqual(await app.callerIn(secret, 1), {
    userId: 1,
    name: "Ana",
    kind: "human",
    workspaceId: 1,
    role: "owner",
    runId: null,
    computerName: null,
    computerId: null,
  });
  assert.deepEqual(await app.callerIn(secret, 2), {
    userId: 1,
    name: "Ana",
    kind: "human",
    workspaceId: 2,
    role: "member",
    runId: null,
    computerName: null,
    computerId: null,
  });
});

test("the membership check: another workspace and a missing one give the same answer", async () => {
  const { memory, app, password } = await seeded();
  memory.workspaces.push("Not mine");
  const secret = (await app.login("ana@example.com", password))!;

  assert.equal(await app.callerIn(secret, 2), "not_a_member");
  assert.equal(await app.callerIn(secret, 99), "not_a_member");
});

test("no session is signed out, also for a workspace that does not exist", async () => {
  const { app } = await seeded();
  assert.equal(await app.callerIn("", 1), "signed_out");
  assert.equal(await app.callerIn("secret-9", 99), "signed_out");
});

test("members lists the humans and agents of one workspace, with id, name and kind only", async () => {
  const { app } = await seeded();
  assert.deepEqual(await app.members(1), [
    { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
    { id: 2, name: "Bot", kind: "agent", ownerId: 1, start: "computer" },
  ]);
  assert.deepEqual(await app.members(2), []);
});

test("a new computer gives its token once: stored as a hash, never shown in the list", async () => {
  const { memory, clock, app } = await seeded();
  const made = await app.addComputer(ana, " My MacBook ");
  const computer = { id: 1, name: "My MacBook", createdAt: clock.now, lastSeenAt: null, connected: false, engines: null };

  assert.deepEqual(made, { computer, token: "secret-2" });
  assert.deepEqual(memory.tokens.at(-1), {
    userId: 1,
    workspaceId: 1,
    tokenHash: "hash(secret-2)",
    computer: { id: 1, name: "My MacBook", createdAt: clock.now, lastSeenAt: null, engines: null },
  });
  assert.deepEqual(await app.computers(ana), [computer]);
  assert.doesNotMatch(JSON.stringify(await app.computers(ana)), /secret-2/);
});

test("a computer with an empty name is refused and nothing is saved", async () => {
  const { memory, app } = await seeded();
  await assert.rejects(app.addComputer(ana, " "), InvalidComputer);
  assert.equal(memory.tokens.length, 0);
});

test("a computer token signs in as its human on the daemon routes, and is refused on the MCP tools", async () => {
  const { app } = await seeded();
  const { token } = await app.addComputer(ana, "My MacBook");
  assert.deepEqual(await app.authenticate(token, "daemon"), { ...ana, computerName: "My MacBook", computerId: 1 });
  assert.equal(await app.authenticate(token, "mcp"), null);
});

test("an agent token and a run token are refused on the daemon routes", async () => {
  const { app } = await seeded();
  const token = await agentToken(app);
  const runToken = await app.runToken(7, 2, 1);
  assert.equal(await app.authenticate(token, "daemon"), null);
  assert.equal(await app.authenticate(runToken, "daemon"), null);
  assert.equal((await app.authenticate(token, "mcp"))?.userId, 2);
  assert.equal((await app.authenticate(runToken, "mcp"))?.userId, 2);
});

test("a computer is seen each time it signs in on a daemon route, and connected for 30 seconds after", async () => {
  const { clock, app } = await seeded();
  const { token } = await app.addComputer(ana, "My MacBook");
  const start = clock.now.getTime();
  const state = async () => (await app.computers(ana)).map(({ lastSeenAt, connected }) => ({ lastSeenAt, connected }));

  // A refused sign in is not a visit.
  await app.authenticate(token, "mcp");
  assert.deepEqual(await state(), [{ lastSeenAt: null, connected: false }]);

  clock.now = new Date(start + 5000);
  await app.authenticate(token, "daemon");
  const seen = clock.now;
  assert.deepEqual(await state(), [{ lastSeenAt: seen, connected: true }]);

  clock.now = new Date(seen.getTime() + CONNECTED_SECONDS * 1000);
  assert.deepEqual(await state(), [{ lastSeenAt: seen, connected: true }]);
  clock.now = new Date(seen.getTime() + CONNECTED_SECONDS * 1000 + 1);
  assert.deepEqual(await state(), [{ lastSeenAt: seen, connected: false }]);
});

test("a computer shows the engine check its daemon reported, with the time on the server's clock", async () => {
  const { clock, app } = await seeded();
  const { token, computer } = await app.addComputer(ana, "My MacBook");
  const start = clock.now.getTime();
  const at = (seconds: number) => new Date(start + seconds * 1000);
  const shown = async () => (await app.computers(ana))[0]!.engines;
  const report = (claude: "ready" | "signed_out", checkedSecondsAgo: number) => ({ statuses: { claude, codex: "missing" as const }, checkedSecondsAgo });

  clock.now = at(10);
  await app.authenticate(token, "daemon");
  await app.reportEngines(computer.id, report("ready", 4));
  assert.deepEqual(await shown(), { statuses: { claude: "ready", codex: "missing" }, checkedAt: at(6), current: true });

  // The same cached check sent again is not stamped as new.
  clock.now = at(20);
  await app.authenticate(token, "daemon");
  await app.reportEngines(computer.id, report("ready", 14));
  assert.deepEqual((await shown())?.checkedAt, at(6));
  // A changed status is kept at once.
  await app.reportEngines(computer.id, report("signed_out", 0));
  assert.deepEqual(await shown(), { statuses: { claude: "signed_out", codex: "missing" }, checkedAt: at(20), current: true });
});

test("a busy computer stays connected while its check gets old; with both old it is offline", async () => {
  const { clock, app } = await seeded();
  const { token, computer } = await app.addComputer(ana, "My MacBook");
  const start = clock.now.getTime();
  await app.authenticate(token, "daemon");
  await app.reportEngines(computer.id, { statuses: { claude: "ready", codex: "unknown" }, checkedSecondsAgo: 0 });
  // The daemon reads its run every few seconds and takes nothing: seen 10 s ago, checked 45 s ago.
  clock.now = new Date(start + 35_000);
  await app.authenticate(token, "daemon");
  clock.now = new Date(start + 45_000);
  const busy = (await app.computers(ana))[0]!;
  assert.equal(busy.connected, true);
  assert.equal(busy.engines?.current, false);
  assert.deepEqual(busy.engines?.checkedAt, new Date(start));
  clock.now = new Date(start + 70_000);
  const gone = (await app.computers(ana))[0]!;
  assert.equal(gone.connected, false);
  assert.equal(gone.engines?.current, false);
});

test("a take of an older daemon drops the check kept before, even a fresh one", async () => {
  const { app } = await seeded();
  const { computer } = await app.addComputer(ana, "My MacBook");
  await app.reportEngines(computer.id, { statuses: { claude: "ready", codex: "ready" }, checkedSecondsAgo: 0 });
  await app.reportEngines(computer.id, null);
  assert.equal((await app.computers(ana))[0]!.engines, null);
});

test("a human sees and removes only their own computers, in the workspace asked", async () => {
  const { memory, app } = await seeded();
  memory.users.push({ id: 3, name: "Bea", kind: "human", email: "bea@example.com", passwordHash: "x", ownerId: null, start: null });
  memory.members.push({ workspaceId: 1, userId: 3, role: "member" });
  memory.workspaces.push("Second");
  memory.members.push({ workspaceId: 2, userId: 1, role: "owner" });
  const bea: Caller = { userId: 3, name: "Bea", kind: "human", workspaceId: 1, role: "member", runId: null, computerName: null, computerId: null };
  const anaInSecond: Caller = { ...ana, workspaceId: 2 };

  const { token } = await app.addComputer(ana, "Ana's laptop");
  await app.addComputer(bea, "Bea's laptop");

  assert.deepEqual((await app.computers(ana)).map((c) => c.name), ["Ana's laptop"]);
  assert.deepEqual((await app.computers(bea)).map((c) => c.name), ["Bea's laptop"]);
  assert.deepEqual(await app.computers(anaInSecond), []);

  assert.equal(await app.removeComputer(bea, 1), false);
  assert.equal(await app.removeComputer(anaInSecond, 1), false);
  assert.notEqual(await app.authenticate(token, "daemon"), null);
});

test("a removed computer is gone from the list and its token signs nobody in", async () => {
  const { app } = await seeded();
  const { computer, token } = await app.addComputer(ana, "My MacBook");
  assert.equal(await app.removeComputer(ana, computer.id), true);
  assert.deepEqual(await app.computers(ana), []);
  assert.equal(await app.authenticate(token, "daemon"), null);
  assert.equal(await app.removeComputer(ana, computer.id), false);
});

test("the command adds a computer for a human by email, in their workspace", async () => {
  const { app } = await seeded();
  assert.deepEqual(await app.computerToken("ana@example.com", "Build server"), { token: "secret-2" });
  assert.deepEqual(await app.authenticate("secret-2", "daemon"), { ...ana, computerName: "Build server", computerId: 1 });
  assert.deepEqual((await app.computers(ana)).map((c) => c.name), ["Build server"]);
});

test("no computer for an unknown email, or for a workspace the human is not in", async () => {
  const { memory, app } = await seeded();
  assert.equal(await app.computerToken("nobody@example.com", "Build server"), null);
  assert.deepEqual(await app.computerToken("ana@example.com", "Build server", 9), {
    workspaces: [{ id: 1, name: "ACE", slug: "ace", role: "owner" }],
  });
  assert.equal(memory.tokens.length, 0);
});

test("a human owns their agents in a workspace; an agent owns none", async () => {
  const { app } = await seeded();
  assert.deepEqual(await app.ownedAgents(1, 1), [{ id: 2, name: "Bot", kind: "agent", ownerId: 1, start: "computer" }]);
  assert.deepEqual(await app.ownedAgents(1, 2), []);
  assert.deepEqual(await app.ownedAgents(2, 1), []);
});

test("a run token signs in as the agent until the run ends, then it signs nobody in", async () => {
  const { memory, app } = await seeded();
  const token = await agentToken(app);
  const runToken = await app.runToken(7, 2, 1);
  assert.deepEqual(memory.tokens.at(-1), { userId: 2, workspaceId: 1, tokenHash: `hash(${runToken})`, runId: 7 });
  assert.equal((await app.authenticate(runToken, "mcp"))?.userId, 2);

  await app.endRunTokens([8]);
  assert.notEqual(await app.authenticate(runToken, "mcp"), null);
  await app.endRunTokens([7]);
  assert.equal(await app.authenticate(runToken, "mcp"), null);
  // The agent's own token is not a run token and stays.
  assert.notEqual(await app.authenticate(token, "mcp"), null);
});

// Step 13: people. Ana owns the seeded workspace 1. Bob is added as a member.
const bobInput = { name: "Bob", email: "bob@example.com", password: "first-password" };
const bob: Caller = { userId: 3, name: "Bob", kind: "human", workspaceId: 1, role: "member", runId: null, computerName: null, computerId: null };

test("an owner adds a person with a new email: a human is made, a member, who signs in with the first password", async () => {
  const { memory, app } = await seeded();
  assert.deepEqual(await app.addPerson(ana, { ...bobInput, email: " bob@example.com " }), {
    person: { id: 3, name: "Bob", email: "bob@example.com", role: "member" },
    created: true,
  });
  assert.deepEqual(memory.users[2], {
    id: 3,
    name: "Bob",
    kind: "human",
    email: "bob@example.com",
    passwordHash: "slow(first-password)",
    ownerId: null,
    start: null,
  });
  const secret = (await app.login("bob@example.com", "first-password"))!;
  assert.deepEqual(await app.callerIn(secret, 1), bob);
  assert.deepEqual(await app.people(1), [
    { id: 1, name: "Ana", email: "ana@example.com", role: "owner" },
    { id: 3, name: "Bob", email: "bob@example.com", role: "member" },
  ]);
});

test("an email that has a user already: that user joins, and their name and password are not changed", async () => {
  const { memory, app } = await seeded();
  memory.workspaces.push("Second");
  memory.members.push({ workspaceId: 2, userId: 1, role: "owner" });
  await app.addPerson(ana, bobInput);

  const added = await app.addPerson({ ...ana, workspaceId: 2 }, { name: "Robert", email: "bob@example.com", password: "other-password" });
  assert.deepEqual(added, { person: { id: 3, name: "Bob", email: "bob@example.com", role: "member" }, created: false });
  assert.equal(memory.users.length, 3);
  assert.equal(await app.login("bob@example.com", "other-password"), null);
  const secret = (await app.login("bob@example.com", "first-password"))!;
  assert.deepEqual((await app.me(secret))!.workspaces, [
    { id: 1, name: "ACE", slug: "ace", role: "member" },
    { id: 2, name: "Second", slug: "second", role: "member" },
    { id: 3, name: "Bob's workspace", slug: "bob-s-workspace", role: "owner" },
  ]);
});

test("a person who is a member already is refused and nothing changes", async () => {
  const { memory, app } = await seeded();
  await app.addPerson(ana, bobInput);
  await assert.rejects(app.addPerson(ana, bobInput), AlreadyMember);
  await assert.rejects(app.addPerson(ana, { ...bobInput, email: "ana@example.com" }), AlreadyMember);
  assert.equal(memory.members.length, 3);
});

test("a person needs a name, an email and a password of 8 characters", async () => {
  const { memory, app } = await seeded();
  await assert.rejects(app.addPerson(ana, { ...bobInput, name: " " }), InvalidUser);
  await assert.rejects(app.addPerson(ana, { ...bobInput, email: " " }), InvalidUser);
  await assert.rejects(app.addPerson(ana, { ...bobInput, password: "1234567" }), InvalidUser);
  assert.equal(memory.users.length, 2);
});

test("a member can not add or remove people; any member lists them", async () => {
  const { memory, app } = await seeded();
  await app.addPerson(ana, bobInput);
  const refused = new NotAllowed(ONLY_AN_OWNER);
  await assert.rejects(app.addPerson(bob, { name: "Cy", email: "cy@example.com", password: "first-password" }), refused);
  await assert.rejects(app.removePerson(bob, 1), refused);
  assert.equal(memory.users.length, 3);
  assert.equal(memory.members.length, 3);
  assert.equal((await app.people(bob.workspaceId)).length, 2);
});

/** Bob with an agent, an agent token, a run token and a computer in workspace 1, and a second workspace he is in. */
async function bobAtWork() {
  const s = await seeded();
  const { memory, app } = s;
  await app.addPerson(ana, bobInput);
  memory.users.push({ id: 4, name: "Bob Claude", kind: "agent", email: null, passwordHash: null, ownerId: 3, start: "computer" });
  memory.members.push({ workspaceId: 1, userId: 4, role: "member" });
  memory.tokens.push({ userId: 4, workspaceId: 1, tokenHash: "hash(bob-agent)" });
  const runToken = await app.runToken(7, 4, 1);
  const computer = (await app.addComputer(bob, "Bob's laptop")).token;
  memory.workspaces.push("Second");
  memory.members.push({ workspaceId: 2, userId: 3, role: "owner" }, { workspaceId: 2, userId: 4, role: "member" });
  const elsewhere = (await app.addComputer({ ...bob, workspaceId: 2, role: "owner" }, "Bob's laptop")).token;
  const session = (await app.login("bob@example.com", "first-password"))!;
  return { ...s, runToken, computer, elsewhere, session };
}

test("removing a person: they and their agents leave this workspace, and their tokens and computers of it stop", async () => {
  const { memory, app, runToken, computer } = await bobAtWork();
  const token = await agentToken(app);

  assert.deepEqual(await app.removePerson(ana, 3), [3, 4]);

  assert.deepEqual(await app.members(1), [
    { id: 1, name: "Ana", kind: "human", ownerId: null, start: null },
    { id: 2, name: "Bot", kind: "agent", ownerId: 1, start: "computer" },
  ]);
  assert.equal(await app.authenticate("bob-agent", "mcp"), null);
  assert.equal(await app.authenticate(runToken, "mcp"), null);
  assert.equal(await app.authenticate(computer, "daemon"), null);
  // The users stay: comments and other workspaces point to them. Ana's agent keeps its token.
  assert.deepEqual(memory.users.map((u) => u.id), [1, 2, 3, 4]);
  assert.notEqual(await app.authenticate(token, "mcp"), null);
});

test("removing a person: their session and their tokens keep working in their other workspaces only", async () => {
  const { app, elsewhere, session } = await bobAtWork();
  await app.removePerson(ana, 3);

  assert.equal(await app.callerIn(session, 1), "not_a_member");
  assert.deepEqual(await app.callerIn(session, 2), { ...bob, workspaceId: 2, role: "owner" });
  assert.deepEqual((await app.me(session))!.workspaces, [
    { id: 2, name: "Second", slug: "second", role: "owner" },
    { id: 3, name: "Bob's workspace", slug: "bob-s-workspace", role: "owner" },
  ]);
  assert.notEqual(await app.authenticate(elsewhere, "daemon"), null);
  assert.deepEqual(await app.ownedAgents(3, 2), [{ id: 4, name: "Bob Claude", kind: "agent", ownerId: 3, start: "computer" }]);
});

test("an owner can not remove themself, the last owner stays, and an agent is not a person", async () => {
  const { memory, app } = await seeded();
  await app.addPerson(ana, bobInput);
  await assert.rejects(app.removePerson(ana, 1), /Ana is the last owner/);
  memory.members[2]!.role = "owner";
  await assert.rejects(app.removePerson(ana, 1), /can not remove yourself/);
  await assert.rejects(app.removePerson(ana, 2), NoSuchPerson);
  await assert.rejects(app.removePerson(ana, 9), NoSuchPerson);
  assert.equal(memory.members.length, 3);
});

test("a removed person can be added again, with the password they have", async () => {
  const { app } = await seeded();
  await app.addPerson(ana, bobInput);
  await app.removePerson(ana, 3);
  assert.equal((await app.addPerson(ana, { ...bobInput, password: "other-password" })).created, false);
  assert.notEqual(await app.login("bob@example.com", "first-password"), null);
});

test("change password: the old one stops, the new one works, and the other sessions of the user end", async () => {
  const { memory, app, password } = await seeded();
  const here = (await app.login("ana@example.com", password))!;
  const other = (await app.login("ana@example.com", password))!;
  await app.addPerson(ana, bobInput);
  const bobSession = (await app.login("bob@example.com", "first-password"))!;

  assert.equal(await app.changePassword(here, password, "new-password"), true);

  assert.equal(await app.login("ana@example.com", password), null);
  assert.notEqual(await app.login("ana@example.com", "new-password"), null);
  assert.notEqual(await app.me(here), null);
  assert.equal(await app.me(other), null);
  assert.notEqual(await app.me(bobSession), null);
  assert.equal(memory.users[0]!.passwordHash, "slow(new-password)");
});

test("change password needs the current password, a new one of 8 characters, and a session", async () => {
  const { memory, app, password } = await seeded();
  const here = (await app.login("ana@example.com", password))!;
  await assert.rejects(app.changePassword(here, "wrong-password", "new-password"), /current password is wrong/);
  await assert.rejects(app.changePassword(here, password, "1234567"), InvalidUser);
  assert.equal(await app.changePassword("secret-9", password, "new-password"), false);
  assert.equal(memory.users[0]!.passwordHash, `slow(${password})`);
});

// Step 14: each developer makes and manages their own agents.

/** Ana (the owner of the workspace) and Bob, each with one agent by a computer and one by hand. */
async function company() {
  const s = await seeded();
  await s.app.addPerson(ana, bobInput);
  const anaHand = await s.app.createAgent(ana, { name: "Ana Codex", start: "hand" });
  const bobComputer = await s.app.createAgent(bob, { name: "Bob Claude Code" });
  const bobHand = await s.app.createAgent(bob, { name: "Bob Cursor", start: "hand" });
  return { ...s, anaHand, bobComputer, bobHand };
}

test("a human creates an agent: a member of the workspace, owned by them, started by a computer unless they say by hand", async () => {
  const { memory, app, bobComputer, bobHand } = await company();

  assert.deepEqual(bobComputer, { id: 5, name: "Bob Claude Code", start: "computer", engine: "claude", tokens: 0 });
  assert.deepEqual(bobHand, { id: 6, name: "Bob Cursor", start: "hand", engine: "claude", tokens: 0 });
  assert.deepEqual(memory.users[4], {
    id: 5,
    name: "Bob Claude Code",
    kind: "agent",
    email: null,
    passwordHash: null,
    ownerId: 3,
    start: "computer",
  });
  assert.deepEqual(memory.members.at(-1), { workspaceId: 1, userId: 6, role: "member" });
  assert.deepEqual((await app.members(1)).at(-1), { id: 6, name: "Bob Cursor", kind: "agent", ownerId: 3, start: "hand" });
  // No token is made with the agent.
  assert.equal(memory.tokens.length, 0);
});

test("an agent needs a name, and an agent can not create an agent", async () => {
  const { memory, app } = await seeded();
  await assert.rejects(app.createAgent(ana, { name: " " }), InvalidUser);
  await assert.rejects(app.createAgent({ ...ana, userId: 2, kind: "agent" }, { name: "Bot 2" }), /must be a human/);
  assert.equal(memory.users.length, 2);
});

test("my agents: each human sees only their own, with how each starts and its number of tokens", async () => {
  const { app, bobHand } = await company();
  await app.addAgentToken(bob, bobHand.id);

  assert.deepEqual(await app.agents(ana), [
    { id: 2, name: "Bot", start: "computer", engine: "claude", tokens: 0 },
    { id: 4, name: "Ana Codex", start: "hand", engine: "claude", tokens: 0 },
  ]);
  assert.deepEqual(await app.agents(bob), [
    { id: 5, name: "Bob Claude Code", start: "computer", engine: "claude", tokens: 0 },
    { id: 6, name: "Bob Cursor", start: "hand", engine: "claude", tokens: 1 },
  ]);
});

test("the owner of an agent changes how it starts", async () => {
  const { app, bobComputer } = await company();
  await app.changeAgent(bob, bobComputer.id, { start: "hand" });
  assert.equal((await app.agents(bob))[0]!.start, "hand");
  await app.changeAgent(bob, bobComputer.id, { start: "computer" });
  assert.equal((await app.agents(bob))[0]!.start, "computer");
});

test("an agent is made with Claude Code unless its owner chooses Codex", async () => {
  const { app } = await company();
  const codex = await app.createAgent(bob, { name: "Bob Codex", engine: "codex" });
  assert.deepEqual(codex, { id: 7, name: "Bob Codex", start: "computer", engine: "codex", tokens: 0 });
  assert.deepEqual((await app.agents(bob)).map(({ name, engine }) => [name, engine]), [
    ["Bob Claude Code", "claude"],
    ["Bob Cursor", "claude"],
    ["Bob Codex", "codex"],
  ]);
});

test("the owner changes the engine alone or the start alone: what is not given stays as it is", async () => {
  const { app, bobComputer } = await company();
  const shown = async () => (await app.agents(bob)).find((agent) => agent.id === bobComputer.id)!;
  await app.changeAgent(bob, bobComputer.id, { engine: "codex" });
  assert.deepEqual(await shown(), { ...bobComputer, engine: "codex" });
  await app.changeAgent(bob, bobComputer.id, { start: "hand" });
  assert.deepEqual(await shown(), { ...bobComputer, start: "hand", engine: "codex" });
  await app.changeAgent(bob, bobComputer.id, { start: "computer", engine: "claude" });
  assert.deepEqual(await shown(), bobComputer);
});

test("a cloud start is still refused with an engine, and nothing of the change is saved", async () => {
  const { app, bobComputer } = await company();
  await assert.rejects(app.changeAgent(bob, bobComputer.id, { start: "cloud", engine: "codex" }), InvalidUser);
  await assert.rejects(app.createAgent(bob, { name: "Cloud", start: "cloud", engine: "codex" }), InvalidUser);
  assert.deepEqual((await app.agents(bob))[0], bobComputer);
  assert.equal((await app.agents(bob)).length, 2);
});

test("a token of an agent: shown once, stored as a hash, opens the MCP tools as the agent and never the daemon routes", async () => {
  const { memory, clock, app, bobHand } = await company();

  const made = await app.addAgentToken(bob, bobHand.id);

  assert.deepEqual(made, { id: 1, createdAt: clock.now, token: "secret-2" });
  assert.equal(memory.tokens.at(-1)!.tokenHash, "hash(secret-2)");
  assert.equal(JSON.stringify(memory.tokens).includes('"secret-2"'), false);
  assert.deepEqual(await app.authenticate(made.token, "mcp"), {
    userId: bobHand.id,
    name: "Bob Cursor",
    kind: "agent",
    workspaceId: 1,
    role: "member",
    runId: null,
    computerName: null,
    computerId: null,
  });
  assert.equal(await app.authenticate(made.token, "daemon"), null);
});

test("the tokens of an agent are listed with id and time only; run tokens and computers are not among them", async () => {
  const { clock, app, bobHand } = await company();
  const first = await app.addAgentToken(bob, bobHand.id);
  clock.now = new Date(clock.now.getTime() + DAY);
  const second = await app.addAgentToken(bob, bobHand.id);
  await app.runToken(7, bobHand.id, 1);
  await app.addComputer(bob, "Bob's laptop");

  assert.deepEqual(await app.agentTokens(bob, bobHand.id), [
    { id: first.id, createdAt: first.createdAt },
    { id: second.id, createdAt: second.createdAt },
  ]);
  assert.equal((await app.agents(bob))[1]!.tokens, 2);
});

test("a deleted token signs nobody in; the other tokens of the agent keep working", async () => {
  const { app, bobHand, bobComputer } = await company();
  const first = await app.addAgentToken(bob, bobHand.id);
  const second = await app.addAgentToken(bob, bobHand.id);

  // Not through another agent, and not twice.
  assert.equal(await app.removeAgentToken(bob, bobComputer.id, first.id), false);
  assert.equal(await app.removeAgentToken(bob, bobHand.id, first.id), true);
  assert.equal(await app.removeAgentToken(bob, bobHand.id, first.id), false);

  assert.equal(await app.authenticate(first.token, "mcp"), null);
  assert.notEqual(await app.authenticate(second.token, "mcp"), null);
  assert.deepEqual((await app.agentTokens(bob, bobHand.id)).map((t) => t.id), [second.id]);
});

test("nobody manages the agent of another human: not a member, and not an owner of the workspace", async () => {
  const { memory, app, anaHand, bobHand } = await company();
  const { id: tokenId } = await app.addAgentToken(bob, bobHand.id);
  const refused = new NotAllowed(ONLY_ITS_OWNER);

  for (const [who, agentId] of [[ana, bobHand.id], [bob, anaHand.id], [bob, 2]] as const) {
    await assert.rejects(app.changeAgent(who, agentId, { start: "computer" }), refused);
    await assert.rejects(app.changeAgent(who, agentId, { engine: "codex" }), refused);
    await assert.rejects(app.removeAgent(who, agentId), refused);
    await assert.rejects(app.agentTokens(who, agentId), refused);
    await assert.rejects(app.addAgentToken(who, agentId), refused);
    await assert.rejects(app.removeAgentToken(who, agentId, tokenId), refused);
  }
  await assert.rejects(app.changeAgent(ana, 3, { start: "hand" }), NoSuchAgent);
  await assert.rejects(app.addAgentToken(ana, 9), NoSuchAgent);

  assert.equal(memory.members.length, 6);
  assert.equal(memory.tokens.length, 1);
  assert.equal((await app.agents(bob))[1]!.start, "hand");
  assert.deepEqual((await app.agents(bob)).map((agent) => agent.engine), ["claude", "claude"]);
  assert.deepEqual((await app.agents(ana)).map((agent) => agent.engine), ["claude", "claude"]);
});

test("removing an agent: it leaves the workspace and all its tokens stop; nobody else is touched", async () => {
  const { memory, app, bobHand, bobComputer } = await company();
  const token = await agentToken(app);
  const own = await app.addAgentToken(bob, bobHand.id);
  const runToken = await app.runToken(7, bobHand.id, 1);
  const other = await app.addAgentToken(bob, bobComputer.id);

  assert.deepEqual(await app.removeAgent(bob, bobHand.id), [bobHand.id]);

  assert.deepEqual((await app.agents(bob)).map((agent) => agent.id), [bobComputer.id]);
  assert.equal((await app.members(1)).some((member) => member.id === bobHand.id), false);
  assert.equal(await app.authenticate(own.token, "mcp"), null);
  assert.equal(await app.authenticate(runToken, "mcp"), null);
  assert.notEqual(await app.authenticate(other.token, "mcp"), null);
  assert.notEqual(await app.authenticate(token, "mcp"), null);
  // The user row stays: its comments point to it.
  assert.equal(memory.users.some((u) => u.id === bobHand.id), true);
  await assert.rejects(app.removeAgent(bob, bobHand.id), NoSuchAgent);
});

// Step 16: an agent that starts in the cloud.

/** `company`, and Bob has one agent that starts in the cloud. */
async function withCloud() {
  const s = await company();
  const bobCloud = s.bobComputer;
  await s.memory.store.setStart(bobCloud.id, "cloud");
  return { ...s, bobCloud };
}

test("the token of a cloud sandbox signs in as the owner on the daemon routes, for one run, until the run ends", async () => {
  const { memory, app, bobCloud } = await withCloud();
  const token = "historical-sandbox";
  await memory.store.insertRunToken(bob.userId, 1, `hash(${token})`, 41, SANDBOX_COMPUTER);

  assert.equal(memory.tokens.at(-1)!.tokenHash, `hash(${token})`);
  assert.equal(JSON.stringify(memory.tokens).includes(`"${token}"`), false);
  assert.deepEqual(await app.authenticate(token, "daemon"), { ...bob, runId: 41, computerName: "Cloud sandbox", computerId: 1 });
  assert.equal(await app.authenticate(token, "mcp"), null);
  // It is not a computer of Bob, and not a token of the agent.
  assert.deepEqual(await app.computers(bob), []);
  assert.equal(await app.removeComputer(bob, memory.tokens.at(-1)!.computer!.id), false);
  assert.equal(memory.tokens.at(-1)!.computer!.name, SANDBOX_COMPUTER);
  assert.deepEqual(await app.agentTokens(bob, bobCloud.id), []);

  // The run token of the agent and the token of the sandbox end together.
  const runToken = await app.runToken(41, bobCloud.id, 1);
  await app.endRunTokens([41]);
  assert.equal(await app.authenticate(token, "daemon"), null);
  assert.equal(await app.authenticate(runToken, "mcp"), null);
});

test("a computer token of a human is made for no run", async () => {
  const { app } = await withCloud();
  const { token } = await app.addComputer(bob, "Bob's laptop");
  assert.deepEqual(await app.authenticate(token, "daemon"), { ...bob, runId: null, computerName: "Bob's laptop", computerId: 1 });
});

test("a sign in, a refused sign-in and a sign out each write one line, with the user and never the password or the session", async () => {
  const { app, log, password } = await seeded();
  const secret = (await app.login("ana@example.com", password))!;
  await app.login("ana@example.com", "wrong-password");
  await app.login("nobody@example.com", password);
  await app.logout(secret);

  assert.deepEqual(
    log.lines.map(({ level, msg, userId, reason }) => ({ level, msg, userId, reason })),
    [
      { level: "info", msg: "Signed in", userId: 1, reason: undefined },
      { level: "info", msg: "Sign-in refused", userId: 1, reason: "Wrong email or password." },
      { level: "info", msg: "Sign-in refused", userId: undefined, reason: "Wrong email or password." },
      { level: "info", msg: "Signed out", userId: 1, reason: undefined },
    ],
  );
  for (const text of log.texts) for (const kept of [password, secret, "wrong-password", "@example.com"]) assert.ok(!text.includes(kept), text);
});

// Step 23: an account that is not confirmed, emails in their kept form, and a password changed
// while another use case checked it.

test("Add a person over an account that is not confirmed takes its place: the owner's name and first password, created, its link gone", async () => {
  const { memory, app } = await seeded();
  memory.users.push({ id: 3, name: "Mallory", kind: "human", email: "bob@example.com", passwordHash: null, ownerId: null, start: null });
  memory.links.set(3, { secretHash: "hash(link)", createdAt: new Date(0), expiresAt: new Date(9e15), usedAt: null });

  assert.deepEqual(await app.addPerson(ana, bobInput), {
    person: { id: 3, name: "Bob", email: "bob@example.com", role: "member" },
    created: true,
  });
  assert.equal(memory.users.length, 3);
  assert.deepEqual(memory.users[2], {
    id: 3,
    name: "Bob",
    kind: "human",
    email: "bob@example.com",
    passwordHash: "slow(first-password)",
    ownerId: null,
    start: null,
  });
  assert.equal(memory.links.has(3), false);
  const secret = (await app.login("bob@example.com", "first-password"))!;
  assert.deepEqual(await app.callerIn(secret, 1), bob);
});

test("an email is found whatever its case and spaces: login, Add a person and the token command", async () => {
  const { memory, app, password } = await seeded();
  memory.workspaces.push("Second");
  memory.members.push({ workspaceId: 2, userId: 1, role: "owner" });

  assert.notEqual(await app.login(" ANA@Example.com ", password), null);
  await app.addPerson(ana, { ...bobInput, email: "BOB@Example.com" });
  assert.equal(memory.users[2]!.email, "bob@example.com");
  const again = await app.addPerson({ ...ana, workspaceId: 2 }, { ...bobInput, email: " bob@EXAMPLE.com" });
  assert.equal(again.created, false);
  assert.equal(memory.users.length, 3);
  assert.deepEqual(await app.computerToken("Ana@Example.COM", "Build server", 1), { token: "secret-3" });
});

test("a login whose password changed while it was checked (a reset) starts no session", async () => {
  const { memory, app, password } = await seeded();
  const find = memory.store.findUserByEmail;
  // The login reads the user, then a reset saves a new password before the login saves its session.
  memory.store.findUserByEmail = async (email) => {
    const found = (await find(email))!;
    const read = { ...found };
    found.passwordHash = "slow(reset-password)";
    return read;
  };
  assert.equal(await app.login("ana@example.com", password), null);
  assert.deepEqual(memory.sessions, []);
});

test("a password change whose session ended while it was checked (a reset) changes nothing", async () => {
  const { memory, app, password } = await seeded();
  const here = (await app.login("ana@example.com", password))!;
  const atomic = memory.store.atomic;
  // The change checks the passwords, then a reset ends every session before the change is saved.
  memory.store.atomic = (work) => {
    memory.sessions.length = 0;
    return atomic(work);
  };
  assert.equal(await app.changePassword(here, password, "new-password"), false);
  assert.equal(memory.users[0]!.passwordHash, `slow(${password})`);
});

// Step 33: the MCP servers of an agent.

// Long made-up values, so a test that looks for one can not miss it.
const SERVER_TOKEN = "made-up-server-token-that-is-long-enough-to-be-found-anywhere";
const DOCS = { name: "docs", url: "https://mcp.example.com/mcp" };

test("the owner adds, lists and removes the MCP servers of an agent; the token is saved sealed and no answer holds it", async () => {
  const { memory, app, clock, bobComputer } = await company();
  const docs = await app.addMcpServer(bob, bobComputer.id, { ...DOCS, token: "   " });
  const tracker = await app.addMcpServer(bob, bobComputer.id, { name: " tracker ", url: "https://tracker.example.com/mcp", token: ` ${SERVER_TOKEN}\n` });

  assert.deepEqual(docs, { id: 1, ...DOCS, token: false, createdAt: clock.now });
  assert.deepEqual(tracker, { id: 2, name: "tracker", url: "https://tracker.example.com/mcp", token: true, createdAt: clock.now });
  assert.equal(memory.mcpServers[1]!.authorization, `sealed(Bearer ${SERVER_TOKEN})`);
  assert.deepEqual(await app.mcpServers(bob, bobComputer.id), [docs, tracker]);
  const answers = [docs, tracker, await app.mcpServers(bob, bobComputer.id), await app.agents(bob), await app.members(1)];
  assert.equal(JSON.stringify(answers).includes(SERVER_TOKEN), false);

  // Only a run reads the Authorization value.
  assert.deepEqual(await app.runMcpServers(bobComputer.id), [
    { ...DOCS, authorization: null },
    { name: "tracker", url: "https://tracker.example.com/mcp", authorization: `Bearer ${SERVER_TOKEN}` },
  ]);

  assert.equal(await app.removeMcpServer(bob, bobComputer.id, tracker.id), true);
  assert.equal(await app.removeMcpServer(bob, bobComputer.id, tracker.id), false);
  assert.deepEqual(await app.mcpServers(bob, bobComputer.id), [docs]);
});

test("only the owner of an agent lists, adds or removes its MCP servers; nothing changes for the others", async () => {
  const { memory, app, bobComputer, anaHand } = await company();
  const docs = await app.addMcpServer(bob, bobComputer.id, DOCS);
  const agent: Caller = { ...bob, userId: bobComputer.id, kind: "agent" };
  for (const who of [ana, agent]) {
    await assert.rejects(app.mcpServers(who, bobComputer.id), new NotAllowed(ONLY_ITS_OWNER));
    await assert.rejects(app.addMcpServer(who, bobComputer.id, { name: "other", url: DOCS.url }), new NotAllowed(ONLY_ITS_OWNER));
    await assert.rejects(app.removeMcpServer(who, bobComputer.id, docs.id), new NotAllowed(ONLY_ITS_OWNER));
  }
  // A refusal of the owner check comes before any check of what was typed.
  await assert.rejects(app.addMcpServer(ana, bobComputer.id, { name: "", url: "" }), new NotAllowed(ONLY_ITS_OWNER));
  await assert.rejects(app.mcpServers(bob, 99), NoSuchAgent);
  // A server id of another agent is not this agent's.
  assert.equal(await app.removeMcpServer(ana, anaHand.id, docs.id), false);
  assert.equal(memory.mcpServers.length, 1);
});

test("a bad name, address or token, or a name used twice in one agent, is refused with its words and saves nothing", async () => {
  const { memory, app, bobComputer, anaHand } = await company();
  await app.addMcpServer(bob, bobComputer.id, DOCS);
  const refused = async (input: { name: string; url: string; token?: string }, words: string) =>
    assert.rejects(app.addMcpServer(bob, bobComputer.id, input), new InvalidUser(words));
  await refused({ ...DOCS }, nameTaken("docs"));
  await refused({ ...DOCS, name: "ace" }, ACE_SERVER_NAME);
  await refused({ ...DOCS, name: "Docs" }, BAD_SERVER_NAME);
  await refused({ ...DOCS, name: "other", url: "http://mcp.example.com/mcp" }, PLAIN_HTTP_ONLY_HERE);
  await refused({ ...DOCS, name: "other", url: "https://mcp.example.com/mcp?key=made-up" }, SECRET_IN_URL);
  await refused({ ...DOCS, name: "other", token: `Bearer ${SERVER_TOKEN}` }, BAD_SERVER_TOKEN);
  assert.equal(memory.mcpServers.length, 1);
  // Each agent has its own names.
  await app.changeAgent(ana, anaHand.id, { start: "computer" });
  assert.equal((await app.addMcpServer(ana, anaHand.id, DOCS)).name, "docs");
});

test("an agent started by hand gets no new server; it keeps the ones it had, unused, until it starts another way", async () => {
  const { app, bobComputer, bobHand } = await company();
  await assert.rejects(app.addMcpServer(bob, bobHand.id, DOCS), new InvalidUser(BY_HAND_NO_SERVER));
  const docs = await app.addMcpServer(bob, bobComputer.id, DOCS);

  await app.changeAgent(bob, bobComputer.id, { start: "hand" });
  assert.deepEqual(await app.mcpServers(bob, bobComputer.id), [docs]);
  await assert.rejects(app.addMcpServer(bob, bobComputer.id, { ...DOCS, name: "other" }), new InvalidUser(BY_HAND_NO_SERVER));

  await app.changeAgent(bob, bobComputer.id, { start: "computer" });
  assert.deepEqual(await app.runMcpServers(bobComputer.id), [{ ...DOCS, authorization: null }]);
  // The owner can still remove a kept server while the agent is by hand.
  await app.changeAgent(bob, bobComputer.id, { start: "hand" });
  assert.equal(await app.removeMcpServer(bob, bobComputer.id, docs.id), true);
});

test("a server with no secret key adds a server with no token, refuses one with a token and says why", async () => {
  const memory = memoryIdentityStore();
  const app = identity(memory.store, countingSecrets(), () => new Date(0), null, memoryLog());
  await app.seed(input);
  await assert.rejects(app.addMcpServer(ana, 2, { ...DOCS, token: SERVER_TOKEN }), new InvalidUser(NO_SERVER_KEY));
  assert.equal((await app.addMcpServer(ana, 2, DOCS)).token, false);
  assert.equal(memory.mcpServers.length, 1);
});

test("removing an agent deletes its MCP servers, and so does removing the person who owns it", async () => {
  const { memory, app, bobComputer } = await company();
  const bobCloud = await app.createAgent(bob, { name: "Second agent", start: "computer" });
  await app.addMcpServer(bob, bobComputer.id, { ...DOCS, token: SERVER_TOKEN });
  await app.addMcpServer(bob, bobCloud.id, DOCS);
  await app.addMcpServer(ana, 2, DOCS);
  await app.removeAgent(bob, bobComputer.id);
  assert.deepEqual(memory.mcpServers.map((server) => server.agentId), [bobCloud.id, 2]);
  assert.deepEqual(await app.runMcpServers(bobComputer.id), []);
  await app.removePerson(ana, bob.userId);
  assert.deepEqual(memory.mcpServers.map((server) => server.agentId), [2]);
});

test("no log line of the MCP server use cases holds a token", async () => {
  const { app, log, bobComputer } = await company();
  const docs = await app.addMcpServer(bob, bobComputer.id, { ...DOCS, token: SERVER_TOKEN });
  await assert.rejects(app.addMcpServer(bob, bobComputer.id, { ...DOCS, name: "x", token: `two ${SERVER_TOKEN}` }));
  await app.mcpServers(bob, bobComputer.id);
  await app.runMcpServers(bobComputer.id);
  await app.removeMcpServer(bob, bobComputer.id, docs.id);
  for (const text of log.texts) assert.ok(!text.includes(SERVER_TOKEN), text);
});
