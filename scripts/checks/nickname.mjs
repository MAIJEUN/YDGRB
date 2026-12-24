// 뚜따이 · 바사삭 — 겹쳐 돌 때와 실패했을 때.
//
// 별명은 한 사람씩 바꾸느라 오래 걸린다. 그 사이에 다른 것이 들어오거나 디스코드가 막히는
// 일이 흔한데, 그때 어긋나면 서버 전원의 별명이 잘못된 채로 남는다.
import { mkdtempSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { DIST, PROJECT, assert, finish } from "./_harness.mjs";

// 저장소는 import 시점의 cwd 로 data/ 경로를 잡는다. 먼저 옮겨 두어야 한다.
const sandbox = mkdtempSync(path.join(tmpdir(), "nickname-"));
mkdirSync(path.join(sandbox, "data"));
process.chdir(sandbox);

const { DiscordAPIError } = createRequire(`${PROJECT}/package.json`)("discord.js");
const { activeRun, beginRun, runningJobs } = await import(`${DIST}/nickname/registry.js`);

const G = "111111111111111111";
const ADMIN = "222222222222222222";
const CH = "333333333333333333";
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// ── 1. 한 번에 하나만 ──────────────────────────────────────
console.log("\n=== 1. 한 번에 하나만 ===");
{
  const first = await beginRun(G, "dduttai", ADMIN);

  // 하나가 도는 동안 둘이 더 들어온다. 첫 작업이 멈추면 둘이 함께 깨어난다.
  const started = [];
  const second = beginRun(G, "basasak", ADMIN).then((run) => (started.push("둘째"), run));
  const third = beginRun(G, "dduttai", ADMIN).then((run) => (started.push("셋째"), run));

  await wait(5);
  assert("돌던 것을 취소시킴", first.cancelled === true);
  assert("  └ 멈추기 전에는 시작 안 함", started.length === 0, started.join());

  first.finish();
  await wait(5);
  assert("  └ 멈추면 하나만 시작", started.join() === "둘째", started.join());
  assert("    · 도는 것도 하나", runningJobs().length === 1);

  const run = await second;
  assert("    · 나중 것이 앞의 것을 취소시킴", run.cancelled === true);
  run.finish();

  const last = await third;
  assert("  └ 그것까지 멈춰야 나중 것이 시작", started.join() === "둘째,셋째" && activeRun(G) === last);
  last.finish();
  assert("  └ 다 끝나면 비어 있음", activeRun(G) === undefined);
}

// ── 2. 한 명도 못 바꿨으면 예약도 없던 일로 ────────────────
//
// 뚜따이는 예약부터 저장한다. 실패했는데 예약이 남으면, 걸리지도 않은 뚜따이가 끝났다며
// 그 시각에 서버 전원의 별명을 지운다.
console.log("\n=== 2. 실패하면 예약도 되돌림 ===");
const store = await import(`${DIST}/nickname/store.js`);
const scheduler = await import(`${DIST}/nickname/scheduler.js`);
const { runNicknameChange } = await import(`${DIST}/nickname/execute.js`);

const U = "444444444444444444";
const HOUR = 60 * 60 * 1000;
const unknownMember = new DiscordAPIError({ code: 10007, message: "Unknown Member" }, 10007, 404, "GET", "https://discord.com", {});
const client = { users: { fetch: async () => null }, user: null };

/** `members` 가 배열이면 그 사람들이 있는 서버, 오류면 목록을 못 받아 오는 서버. */
function makeInteraction(members) {
  const said = [];
  const fetch = async (id) => {
    if (members instanceof Error) throw members;
    if (id === undefined) return new Map(members.map((member) => [member.id, member]));
    const found = members.find((member) => member.id === id);
    if (found === undefined) throw unknownMember;
    return found;
  };
  const guild = {
    id: G,
    ownerId: ADMIN,
    memberCount: 99,
    members: { me: { permissions: { has: () => true } }, cache: new Map(), fetch },
  };
  return {
    said,
    client,
    guild,
    channelId: CH,
    user: { id: ADMIN, username: "관리자", tag: "관리자" },
    deferred: false,
    deferReply: async function () { this.deferred = true; said.push("받았다"); },
    reply: async () => said.push("답"),
    editReply: async (payload) => said.push(payload),
    fetchReply: async () => ({ id: "555555555555555555" }),
  };
}

/** 별명을 바꿀 수 있는 사람. `locked` 면 역할이 높아 못 바꾼다. */
const person = (id, locked = false) => ({
  id,
  nickname: null,
  user: { bot: false },
  setNickname: async function (nickname) {
    if (locked) throw new DiscordAPIError({ code: 50013, message: "Missing Permissions" }, 50013, 403, "PATCH", "https://discord.com", {});
    this.nickname = nickname;
  },
});

const dduttai = (targetIds = [], ms = HOUR) => ({ mode: "dduttai", nickname: "뚜따", expiresAt: Date.now() + ms, targetIds });
const basasak = (targetIds = []) => ({ mode: "basasak", nickname: null, expiresAt: null, targetIds });
const booked = () => scheduler.reservations().map((item) => item.targetId ?? "전원").sort().join();

{
  await runNicknameChange(makeInteraction(new Error("ECONNRESET")), dduttai());
  assert("목록을 못 받아 오면 예약도 없음", booked() === "" && (await store.getState(G, null)) === undefined, booked());

  await runNicknameChange(makeInteraction([person(U, true)]), dduttai([U]));
  assert("  └ 역할이 높아 못 바꿔도", booked() === "" && (await store.getState(G, U)) === undefined, booked());

  const some = [person(U), person("666666666666666666", true)];
  await runNicknameChange(makeInteraction(some), dduttai());
  assert("한 명이라도 바꿨으면 예약은 남음", booked() === "전원", booked());

  const kept = await store.getState(G, null);
  await runNicknameChange(makeInteraction(new Error("ECONNRESET")), { ...dduttai([], 5 * HOUR), nickname: "새것" });
  const now = await store.getState(G, null);
  assert("다시 걸다 실패하면 걸려 있던 것이 남음", now?.nickname === "뚜따" && now.expiresAt === kept.expiresAt, JSON.stringify(now));
  assert("  └ 끝나는 시각도 그대로", scheduler.reservations()[0]?.at === kept.expiresAt);

  await runNicknameChange(makeInteraction(some), dduttai([U]));
  assert("개별은 따로 예약", booked() === `${U},전원`, booked());
  await runNicknameChange(makeInteraction(new Error("ECONNRESET")), basasak());
  assert("바사삭이 실패하면 저절로 풀릴 예약이 남음", booked() === `${U},전원`, booked());

  await runNicknameChange(makeInteraction(some), basasak());
  assert("  └ 되면 전부 정리", booked() === "" && (await store.statesOf(G)).length === 0, booked());
}

// ── 3. 기간이 다 됐는데 디스코드가 막혔을 때 ───────────────
console.log("\n=== 3. 자동 바사삭이 실패하면 ===");
{
  const book = (guilds) => {
    scheduler.scheduleExpiry({ ...client, guilds }, G, U, Date.now());
    return wait(30);
  };
  await store.setState(G, { nickname: "뚜따", appliedBy: ADMIN, appliedAt: 0, expiresAt: Date.now(), channelId: null, messageId: null, targetId: U });

  const down = makeInteraction(new Error("ECONNRESET")).guild;
  await book({ fetch: async () => down, cache: new Map([[G, down]]) });
  assert("막혔으면 나중에 다시", scheduler.reservations()[0]?.at > Date.now() + 60_000, JSON.stringify(scheduler.reservations()));
  assert("  └ 기록도 남아 있음", (await store.getState(G, U)) !== undefined);

  await book({ fetch: async () => { throw new Error("Unknown Guild"); }, cache: new Map() });
  assert("  └ 서버에서 나갔으면 그만둠", scheduler.reservations().length === 0);

  const left = makeInteraction([]).guild;
  await book({ fetch: async () => left, cache: new Map([[G, left]]) });
  assert("  └ 그 사람이 나갔으면 끝냄", scheduler.reservations().length === 0 && (await store.getState(G, U)) === undefined);
}

finish();
