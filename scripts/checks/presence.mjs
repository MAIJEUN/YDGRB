// /상메시지 검증 — 관리자만 · 상태를 비우면 그대로 · 재시작과 재연결 뒤 복구.
//
// 디스코드는 봇의 상태를 기억해 주지 않는다. 다시 거는 자리를 빠뜨리면 어느 날 조용히 비어 있다.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DIST, PROJECT, assert, finish, speak } from "./_harness.mjs";

const { collectCommands } = await import(`${DIST}/loaders/commands.js`);

// 저장소는 불러올 때의 cwd 를 본다. 임시 폴더로 옮긴 뒤에 불러온다.
const command = await (async () => {
  process.chdir(mkdtempSync(path.join(tmpdir(), "presence-")));
  return (await collectCommands()).find((c) => c.data.name === "상메시지");
})();

const { applyPresence } = await import(`${DIST}/presence/apply.js`);
const { savedPresence } = await import(`${DIST}/presence/store.js`);

const ADMIN = 8n;
const applied = [];
const client = { user: { setPresence: (data) => applied.push(data) } };
const user = { id: "111111111111111111", username: "tester", toString: () => "<@111111111111111111>" };

async function run(message, status = null, { admin = true } = {}) {
  let sent;
  const values = { 메시지: message, 상태: status };
  await command.execute({
    client,
    user,
    memberPermissions: { has: (bit) => admin && bit === ADMIN },
    options: { getString: (name) => values[name] ?? null },
    reply: async (payload) => void (sent = payload),
  });
  const container = sent.components[0].toJSON();
  return { sent, color: container.accent_color, body: container.components[0].content };
}

const GREEN = 0x57f287;

console.log("\n=== 1. 커맨드 ===");
assert("/상메시지 등록됨", command !== undefined);
const json = command.data.toJSON();
const [message, status] = json.options;
assert("관리자에게만 보임", json.default_member_permissions === "8", json.default_member_permissions);
assert("서버 전용", JSON.stringify(json.contexts) === "[0]");
assert("메시지는 필수 · 128자까지", message.name === "메시지" && message.required === true && message.max_length === 128);
assert("상태는 선택", status.name === "상태" && status.required !== true);
assert(
  "  └ 고를 수 있는 넷",
  status.choices.map((choice) => `${choice.name}=${choice.value}`).join() ===
    "온라인=online,자리 비움=idle,방해 금지=dnd,오프라인 표시=invisible",
  JSON.stringify(status.choices),
);
assert("설명도 말투를 탐", json.description === speak("봇의 상태 메시지를 정합니다."), json.description);

console.log("\n=== 2. 안 정했을 때 ===");
await applyPresence(client);
assert("예전처럼 「/소원권 패널 듣는 중」", applied.at(-1).activities[0].name === "/소원권 패널" && applied.at(-1).activities[0].type === 2);

console.log("\n=== 3. 관리자만 ===");
{
  const count = applied.length;
  const denied = await run("몰래", null, { admin: false });
  assert("관리자가 아니면 거절", denied.color !== GREEN && denied.body.includes(speak("서버 관리자만 바꿀 수 있습니다.")), denied.body);
  assert("  └ 저장도 적용도 안 됨", (await savedPresence()) === null && applied.length === count);
  assert("빈 글자도 거절", (await run("   ")).color !== GREEN && (await savedPresence()) === null);
}

console.log("\n=== 4. 바꾸기 ===");
{
  const first = await run("점검 중", "dnd");
  assert("초록", first.color === GREEN);
  assert("  └ 적은 글자 그대로", first.body.includes("**메시지**\n`점검 중`"), first.body);
  assert("  └ 상태는 전 → 후", first.body.includes("**상태**\n온라인 → **방해 금지**"), first.body);
  const now = applied.at(-1);
  assert("봇에 걸림", now.status === "dnd" && now.activities[0].type === 4 && now.activities[0].state === "점검 중", JSON.stringify(now));

  const second = await run("끝");
  assert("상태를 비우면 쓰던 상태 그대로", applied.at(-1).status === "dnd" && applied.at(-1).activities[0].state === "끝");
  assert("  └ 화면에도 그 상태만", second.body.includes("**상태**\n**방해 금지**"), second.body);

  assert("백틱이 있어도 안 깨짐", (await run("a`b")).body.includes("`` a`b ``"));
}

console.log("\n=== 5. 다시 걸기 ===");
{
  const again = await import(`${DIST}/presence/store.js?restart`);
  assert("재시작해도 남아 있음", JSON.stringify(await again.savedPresence()) === '{"message":"a`b","status":"dnd"}', JSON.stringify(await again.savedPresence()));

  const ready = readFileSync(`${PROJECT}/src/events/client-ready.ts`, "utf8");
  assert("켤 때 검", ready.includes('await attempt("상태 메시지", () => applyPresence(client))'));
  assert("연결이 새로 맺힐 때마다 검", /client\.on\(Events\.ShardReady, [^\n]*applyPresence\(client\)/u.test(ready));
}

console.log("\n=== 6. 파일이 깨졌을 때 ===");
{
  process.chdir(mkdtempSync(path.join(tmpdir(), "presence-broken-")));
  mkdirSync("data");
  writeFileSync("data/presence.json", "{ 깨짐");
  const broken = await import(`${DIST}/presence/store.js?broken`);
  assert("조용히 덮어쓰지 않고 던짐", await broken.savedPresence().then(() => false, () => true));
  const apply = readFileSync(`${PROJECT}/src/presence/apply.ts`, "utf8");
  assert("  └ 상태는 기본값으로 걺", /catch \(error\) \{\s*logger\.error/u.test(apply));
}

finish();
