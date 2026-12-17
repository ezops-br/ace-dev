import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { httpAce } from "../../daemon/adapters/http-ace.js";
import { gitCheckouts } from "../../daemon/adapters/git-checkouts.js";
import { firstMessage } from "../../daemon/entrypoints/cli.js";
import { planningPrompt } from "../../daemon/entrypoints/planning-prompt.js";
import type { Conversation, GuestPlanLink, Plan } from "../domain/planning.js";
import type { Review } from "../domain/board.js";
import { planningServer, postgresTest, turn } from "./testing/planning-server.js";

const png = (name: string) => readFile(new URL("../../../test/fixtures/checkpoint/" + name, import.meta.url), "base64");

test("private chat and a card review deliver only their own image to the selected consumer", postgresTest, async t => {
  const s = await planningServer(t);
  const { request, expect, db, mario, peer, outsider, w, other } = s;
  const chatImage = await png("a.png"), reviewImage = await png("b.png");
  const damaged = await png("damaged.png"); // Invalid zlib stream with a correct IDAT chunk CRC.
  const project = await expect<{ id: number }>(201, request("POST", "/projects", { name: "Images" }));
  const agent = await expect<{ id: number }>(201, request("POST", "/agents", { name: "Local", start: "computer" }));
  type Device = { token: string; computer: { id: number } };
  const computer = await expect<Device>(201, request("POST", "/computers", { name: "Chosen computer" }));
  const otherDevice = await expect<Device>(201, request("POST", "/computers", { name: "Other computer" }));
  const daemon = httpAce(s.url, computer.token);
  const elsewhere = httpAce(s.url, otherDevice.token);
  await daemon.takePlanning(true);
  const first = await expect<Conversation>(201, request("POST", "/conversations", { ...turn("Existing text"), projectId: project.id }));
  const room = "/conversations/" + first.id;
  const input = { ...turn("Read the image"), image: chatImage, agentId: agent.id, computerId: computer.computer.id };
  const planningCounts = async () => (await db.query(`
    SELECT (SELECT count(*) FROM conversations) AS chats, (SELECT count(*) FROM planning_turns) AS turns,
           (SELECT count(*) FROM planning_requests) AS requests`)).rows[0];
  const before = await planningCounts();
  await expect(400, request("POST", "/conversations", { ...input, projectId: project.id, image: damaged }));
  await expect(400, request("POST", room + "/turns", { ...input, image: damaged }));
  assert.deepEqual(await planningCounts(), before);
  const saved = await expect<Conversation>(200, request("POST", room + "/turns", input));
  const last = saved.turns.at(-1)!;
  const imageUrl = room + "/turns/" + last.id + "/image";
  assert.ok(last.hasImage);
  assert.equal(saved.turns[0]!.hasImage, undefined);
  assert.ok(!JSON.stringify(saved).includes(chatImage));
  assert.deepEqual(await expect(200, request("POST", room + "/turns", input)), saved);
  await expect(409, request("POST", room + "/turns", { ...input, image: reviewImage }));
  await expect(400, request("POST", room + "/turns", { ...turn("Invalid"), image: "bm90IGFuIGltYWdl" }));
  const beforeOversize = await planningCounts();
  const oversized = request("POST", room + "/turns", { ...turn("Oversize"), image: "x".repeat(2200000) });
  await expect(413, oversized);
  assert.equal((await oversized).headers.get("connection"), "close");
  assert.equal(await expect(200, request("GET", imageUrl)), chatImage);
  await expect(404, request("GET", imageUrl, undefined, peer.cookie));
  await expect(404, request("GET", imageUrl, undefined, outsider.cookie, other));
  assert.equal(await expect(200, request("GET", imageUrl)), chatImage);
  assert.deepEqual(await planningCounts(), beforeOversize);
  const legacyPoll = (path: string) => fetch(s.url + "/api/daemon/" + path, {
    method: "POST", headers: { authorization: "Bearer " + computer.token },
  });
  const queue = async () => (await db.query(
    "SELECT state,claim_token,expires_at FROM planning_requests WHERE turn_id=$1", [last.id])).rows[0];
  const queued = await queue();
  assert.equal(queued.state, "queued");
  assert.equal(queued.claim_token, null);
  for (const flag of ["", "&explicitPayer=1"]) {
    await db.query("UPDATE planning_computers SET available=true,seen_at=now()-interval '1 minute' WHERE computer_id=$1", [computer.computer.id]);
    assert.deepEqual(await expect(200, legacyPoll("planning/take?graph=1&images=1" + flag)), { request: null });
    assert.deepEqual(await queue(), queued);
    const heartbeat = await db.query("SELECT available,seen_at > now()-interval '30 seconds' AS fresh FROM planning_computers WHERE computer_id=$1", [computer.computer.id]);
    assert.deepEqual(heartbeat.rows, [{ available: false, fresh: true }]);
  }
  // Advance the original 90-second deadline. A legacy heartbeat cannot extend it.
  await db.query("UPDATE planning_requests SET expires_at=expires_at-interval '91 seconds' WHERE turn_id=$1", [last.id]);
  assert.equal(await daemon.takePlanning(true), null);
  await expect(200, request("POST", room + "/turns/" + last.id + "/retry",
    { clientRequestId: randomUUID(), agentId: agent.id, computerId: computer.computer.id }));
  assert.equal(await elsewhere.takePlanning(true), null);
  const claim = (await daemon.takePlanning(true))!;
  assert.equal(claim.agent.id, agent.id);
  assert.equal(planningPrompt(claim).image, chatImage);
  assert.deepEqual(claim.turns.map(turn => turn.text), ["Existing text", input.text]);
  assert.ok(!planningPrompt(claim).input.includes(chatImage));
  await daemon.finishPlanning(claim, { text: "Read the private image." });

  const plan = await expect<Plan>(200, request("POST", room + "/plan", { projectId: project.id, brief: "Share this scope" }));
  const planUrl = `/projects/${project.id}/plans/${plan.id}`;
  const shared = await expect<object>(200, request("GET", planUrl, undefined, peer.cookie));
  const guest = await expect<GuestPlanLink>(200, request("POST", planUrl + "/guest-link", { revision: plan.revision }));
  const snapshot = await expect<object>(200, fetch(s.url + "/api/guest/plan", { headers: { authorization: "Bearer " + guest.token } }));
  for (const view of [shared, snapshot]) {
    assert.ok(!("sourceTurns" in view || "turns" in view));
    assert.ok(!JSON.stringify(view).includes(chatImage));
  }

  const createCard = () => expect<{ id: number }>(201, request("POST", `/projects/${project.id}/cards`,
    { title: "Review", assigneeId: agent.id, status: "review" }));
  const card = await createCard(), unrelated = await createCard();
  const cardUrl = "/cards/" + card.id, reviews = cardUrl + "/reviews";
  const decision = { occurrence: 1, decision: "request_changes", reason: "Check the screenshot", image: reviewImage };
  await expect(400, request("POST", reviews, { ...decision, decision: "approve" }));
  await expect(400, request("POST", reviews, { ...decision, reason: " " }));
  const beforeReview = await expect(200, request("GET", cardUrl));
  await expect(400, request("POST", reviews, { ...decision, image: damaged }, mario.cookie));
  assert.deepEqual(await expect(200, request("GET", cardUrl)), beforeReview);
  assert.deepEqual(await expect(200, request("GET", reviews)), []);
  assert.deepEqual(await expect(200, request("GET", cardUrl + "/comments")), []);
  assert.equal((await s.counts()).runs, 0);
  const [receipt, duplicate] = await Promise.all([1, 2].map(() =>
    expect<Review>(200, request("POST", reviews, decision, peer.cookie))));
  assert.deepEqual(receipt, duplicate);
  assert.equal(receipt.hasImage, true);
  await expect(400, request("POST", reviews, { ...decision, image: chatImage }, peer.cookie));
  assert.deepEqual(await expect(200, request("GET", reviews)), [receipt]);
  assert.equal(await expect(200, request("GET", reviews + "/1/image")), reviewImage);
  await expect(404, request("GET", "/cards/" + unrelated.id + "/reviews/1/image"));
  await expect(404, request("GET", reviews + "/2/image"));
  await expect(404, request("GET", reviews + "/1/image", undefined, outsider.cookie, other));
  assert.equal((await expect<unknown[]>(200, request("GET", cardUrl + "/comments"))).length, 1);
  assert.equal((await s.counts()).runs, 0); // Reviewer does not own the agent.
  await expect(200, request("PATCH", cardUrl, { status: "in_progress" }, mario.cookie));
  assert.deepEqual(await expect(200, legacyPoll("runs/take")), { run: null });
  // A newer daemon sends its engine report; the legacy poll above sent none. A sandbox's report is not used.
  const ready = { statuses: { claude: "ready", codex: "unknown" }, checkedSecondsAgo: 0 } as const;
  const run = (await daemon.take(ready))!;
  assert.equal(run.cardId, card.id);
  assert.equal(run.reviewImage, reviewImage);
  assert.equal(await daemon.take(ready), null);
  assert.deepEqual(await expect(200, request("POST", reviews, decision, peer.cookie)), receipt);
  assert.equal((await s.counts()).runs, 1);

  const root = await mkdtemp(join(tmpdir(), "ace-review-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folders = gitCheckouts(root, process.pid, () => {});
  async function inspect(taken: typeof run) {
    const folder = await folders.make(taken.id, "claude", taken.repos, "test", taken.reviewImage);
    const path = join(folder, "@review", "image.png");
    assert.equal(await readFile(path, "base64"), reviewImage);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.match(firstMessage(taken.cardId, taken.repos, true), /@review\/image\.png/);
    await folders.remove(taken.id, taken.repos);
    await assert.rejects(stat(path), { code: "ENOENT" });
  }
  await inspect(run);

  // Synthetic cloud admission. Exercise the real sandbox-token and take path without provisioning a provider.
  const cloudCard = await createCard();
  const cloudPath = "/cards/" + cloudCard.id;
  await expect(200, request("POST", cloudPath + "/reviews", decision));
  const cloudRun = (await db.query("UPDATE runs SET start='cloud' WHERE card_id=$1 RETURNING id", [cloudCard.id])).rows[0].id;
  async function sandbox(forRun: number) {
    const token = randomUUID();
    await db.query("INSERT INTO tokens(user_id,workspace_id,run_id,computer_name,token_hash) VALUES ($1,$2,$3,'Sandbox',$4)",
      [mario.user, w, forRun, createHash("sha256").update(token).digest("hex")]);
    return httpAce(s.url, token);
  }
  assert.equal(await daemon.take(ready), null);
  assert.equal(await (await sandbox(run.id)).take(ready), null);
  // A sandbox serves its one run whatever its report says.
  const taken = (await (await sandbox(cloudRun)).take({ statuses: { claude: "signed_out", codex: "missing" }, checkedSecondsAgo: 0 }))!;
  assert.equal(taken.id, cloudRun);
  await inspect(taken);
});
