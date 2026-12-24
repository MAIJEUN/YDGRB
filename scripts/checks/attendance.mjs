// /출헉체흐 검증 — 커맨드 · 저장소 · 연속일수 · 보상 · 보호권 · 이미지 · 화면.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DIST, PROJECT, assert, finish, speak } from "./_harness.mjs";

const sandbox = mkdtempSync(path.join(tmpdir(), "att-"));
process.chdir(sandbox);


const read = (rel) => readFileSync(`${PROJECT}/${rel}`, "utf8");

const G = "111111111111111111";
const A = "222222222222222222";
const B = "333333333333333333";

console.log("\n=== 1. 커맨드 등록 ===");
const { collectCommands } = await import(`${DIST}/loaders/commands.js`);
const commands = await collectCommands();
const command = commands.find((c) => c.data.name === "출헉체흐");
assert("/출헉체흐 등록됨", command !== undefined, commands.map((c) => c.data.name).join(","));

const json = command.data.toJSON();
console.log(`     설명: ${json.description}`);
assert("서버 전용", JSON.stringify(json.contexts) === "[0]");
// Administrator = 1 << 3 = 8
assert("관리자만", json.default_member_permissions === "8", json.default_member_permissions);

const option = json.options[0];
assert("옵션은 텍스트 하나", json.options.length === 1 && option.name === "텍스트");
assert("  └ 필수", option.required === true);
assert("  └ 길이 제한", option.max_length === 24, `${option.max_length}`);

console.log("\n=== 2. 날짜 (한국 기준) ===");
const store = await import(`${DIST}/attendance/store.js`);

assert("오늘 날짜는 YYYY-MM-DD", /^\d{4}-\d{2}-\d{2}$/u.test(store.dateKey()), store.dateKey());
assert("어제 계산", store.previousDateKey("2026-07-27") === "2026-07-26");
assert("  └ 달을 넘어감", store.previousDateKey("2026-08-01") === "2026-07-31");
assert("  └ 해를 넘어감", store.previousDateKey("2026-01-01") === "2025-12-31");
assert("  └ 윤년", store.previousDateKey("2024-03-01") === "2024-02-29");

// 한국 시간 기준인지 — UTC 로 보면 전날인 시각을 넣어 본다.
const lateNight = new Date("2026-07-27T15:30:00Z"); // 한국은 7월 28일 0시 30분
assert("한국 날짜로 셈", store.dateKey(lateNight) === "2026-07-28", store.dateKey(lateNight));

console.log("\n=== 3. 오늘의 출헉 ===");
assert("처음엔 없음", (await store.getToday(G)) === null);

await store.setToday(G, {
  date: store.dateKey(),
  text: "오늘의암호",
  by: A,
  channelId: "444444444444444444",
  messageId: null,
});
assert("올리면 읽힘", (await store.getToday(G))?.text === "오늘의암호");

await store.attachMessage(G, "555555555555555555");
assert("메시지 id 를 붙임", (await store.getToday(G))?.messageId === "555555555555555555");

// 날짜가 지난 것은 없는 것으로 봐야 한다 (어제 버튼을 눌러도 안 되게).
await store.setToday(G, { date: "2020-01-01", text: "옛날", by: A, channelId: "c", messageId: "m" });
assert("어제 것은 없는 것으로", (await store.getToday(G)) === null);

await store.setToday(G, { date: store.dateKey(), text: "오늘의암호", by: A, channelId: "c", messageId: "m" });
await store.clearToday(G);
assert("치우면 사라짐", (await store.getToday(G)) === null);

console.log("\n=== 4. 출헉 기록 ===");
const first = await store.checkIn(G, A);
assert("첫 출헉", first.ok && first.record.total === 1 && first.record.streak === 1, JSON.stringify(first));
assert("  └ 보호권은 0개로 시작", first.record.shields === 0);
assert("  └ 오늘의 출헉이 없으면 순위도 없음", first.rank === null);

const again = await store.checkIn(G, A);
assert("같은 날 두 번은 거부", again.ok === false && again.reason === "already");
assert("  └ 수가 늘지 않음", (await store.getRecord(G, A)).total === 1);

// 연타해도 한 번만 세는지 — 동시에 눌러 본다.
const burst = await Promise.all([store.checkIn(G, B), store.checkIn(G, B)]);
assert("연타해도 한 번만", burst.filter((r) => r.ok).length === 1, JSON.stringify(burst));
assert("  └ 기록은 1일", (await store.getRecord(G, B)).total === 1);
{
  // 순위 칸에 적을 누적 · 연속 일수.
  const days = await store.daysOf(G, [A, B, "000000000000000000"]);
  assert("일수를 한 번에 읽음", days[A]?.total === 1 && days[A]?.streak === 1 && days[B]?.total === 1, JSON.stringify(days));
  assert("  └ 기록이 없는 사람은 빠짐", !("000000000000000000" in days), JSON.stringify(days));
}

console.log("\n=== 5. 연속일수 · 보상 ===");
// 어제 한 것으로 꾸며서 이어지는지 본다.
const today = store.dateKey();
const yesterday = store.previousDateKey(today);

const raw = path.join(sandbox, "data", "attendance.json");
const patch = (record) => {
  const data = JSON.parse(readFileSync(raw, "utf8"));
  data.guilds[G].records[A] = { userId: A, ...record };
  writeFileSync(raw, JSON.stringify(data));
};

// 캐시를 비우기 위해 저장소를 새로 로드한다 (봇 재시작과 같은 상황).
async function freshStore(tag) {
  return import(`${DIST}/attendance/store.js?t=${tag}`);
}

patch({ total: 2, streak: 2, lastDate: yesterday });
const continued = await (await freshStore("a")).checkIn(G, A);
assert("어제 했으면 이어짐", continued.ok && continued.record.streak === 3, JSON.stringify(continued));
assert("  └ 누적도 늘어남", continued.record.total === 3);

patch({ total: 9, streak: 5, lastDate: "2020-01-01" });
const broken = await (await freshStore("b")).checkIn(G, A);
assert("빠졌으면 1부터 다시", broken.ok && broken.record.streak === 1, JSON.stringify(broken));
assert("  └ 누적은 그대로 이어짐", broken.record.total === 10);

{
  const { rewardsFor, fragmentsOf, rankReward } = await import(`${DIST}/attendance/rewards.js`);
  const ids = await import(`${DIST}/attendance/ids.js`);

  assert(
    "순위 보상 1위~5위",
    JSON.stringify(ids.RANK_REWARDS) === JSON.stringify([1, 0.75, 0.5, 0.2, 0.1]),
    JSON.stringify(ids.RANK_REWARDS),
  );
  assert("  └ 1위 1개", rankReward(1) === 1);
  assert("  └ 2위 0.75개", rankReward(2) === 0.75);
  assert("  └ 5위 0.1개", rankReward(5) === 0.1);
  assert("  └ 6위부터는 없음", rankReward(6) === 0);
  assert("  └ 순위가 없으면 없음", rankReward(null) === 0);

  const labels = (rank, streak, total) => rewardsFor(rank, { streak, total }).map((l) => `${l.label}:${l.item}:${l.amount}`).join(",");

  assert("평범한 날은 순위 보상만", labels(3, 2, 7) === "3위:fragment:0.5", labels(3, 2, 7));
  assert("연속 5일마다 조각 1개", labels(12, 5, 7) === "연속 5일:fragment:1", labels(12, 5, 7));
  assert("  └ 10일도", labels(12, 10, 11) === "연속 10일:fragment:1", labels(12, 10, 11));
  assert("  └ 4일은 없음", labels(12, 4, 7) === "", labels(12, 4, 7));
  assert("누적 10일마다 조각 1개", labels(12, 1, 20) === "누적 20일:fragment:1", labels(12, 1, 20));
  assert("연속 73일마다 보호권", labels(12, 73, 81) === "연속 73일:shield:1", labels(12, 73, 81));
  assert("  └ 146일도", labels(12, 146, 151) === "연속 146일:shield:1", labels(12, 146, 151));
  assert("  └ 누적 73일은 없음", labels(12, 3, 73) === "", labels(12, 3, 73));
  assert("겹치면 다 받음", labels(1, 5, 10) === "1위:fragment:1,연속 5일:fragment:1,누적 10일:fragment:1", labels(1, 5, 10));
  assert("  └ 조각은 더해서 한 번에", fragmentsOf(rewardsFor(2, { streak: 5, total: 10 })) === 2.75);
  assert("  └ 보호권은 조각에 안 섞임", fragmentsOf(rewardsFor(12, { streak: 73, total: 81 })) === 0);

  // 보호권은 출헉 기록에 바로 들어간다 — 연속을 따질 때 써야 하니까.
  patch({ total: 80, streak: 72, lastDate: yesterday });
  const gained = await (await freshStore("shield-gain")).checkIn(G, A);
  assert("연속 73일째에 보호권이 들어감", gained.ok && gained.shieldGained && gained.record.shields === 1, JSON.stringify(gained));
  patch({ total: 72, streak: 1, lastDate: yesterday, shields: 0 });
  const notGained = await (await freshStore("shield-total")).checkIn(G, A);
  assert("  └ 누적 73일은 보호권 없음", notGained.ok && !notGained.shieldGained && notGained.record.shields === 0, JSON.stringify(notGained));
}

// ── 5-1. 보호권 ───────────────────────────────────────────
//
// 연속은 「출헉이 올라온 날」 로 센다. 올라왔는데 안 한 날을 보호권이 메운다.
console.log("\n=== 5-1. 보호권 ===");
{
  const S = "888888888888888888";
  const days = [];
  for (let day = today, i = 0; i < 6; i += 1, day = store.previousDateKey(day)) days.unshift(day);
  const [d5, d4, d3, d2, d1, d0] = days; // d0 이 오늘

  const seed = (records, posted) => {
    const data = JSON.parse(readFileSync(raw, "utf8"));
    data.guilds[S] = {
      today: null,
      records: Object.fromEntries(records.map((r) => [r.userId, r])),
      extras: {},
      posted,
      trackedSince: posted[0] ?? null,
    };
    writeFileSync(raw, JSON.stringify(data));
  };
  const claim = (s) =>
    s.setToday(S, { date: d0, text: "글", by: A, channelId: "c", messageId: "m", attenders: [] });
  /** 자리를 잡고 이번에 쓴 보호권을 돌려준다. 이미 올라와 있으면 쓰인 것도 없다. */
  const post = async (s) => {
    const claimed = await claim(s);
    return claimed.ok ? claimed.shields : [];
  };
  const recordOf = () => JSON.parse(readFileSync(raw, "utf8")).guilds[S].records[A];

  // 어제 올라왔는데 안 했다 — 오늘 출헉이 올라오는 순간 보호권을 쓴다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d2, shields: 2 }], [d2, d1]);
  let s = await freshStore("sh1");
  const uses = await post(s);
  assert("놓친 날이 있으면 출헉을 올릴 때 씀", uses.length === 1 && uses[0].used === 1 && uses[0].left === 1, JSON.stringify(uses));
  assert("  └ 연속은 그대로", recordOf().streak === 7 && recordOf().shields === 1, JSON.stringify(recordOf()));
  assert("  └ 같은 날 또 올려도 두 번 안 씀", (await post(s)).length === 0);

  const after = await s.checkIn(S, A);
  assert("  └ 오늘 하면 이어짐", after.ok && after.record.streak === 8 && after.shield === null, JSON.stringify(after));
  assert("  └ 누적은 하루만 늘어남", after.record.total === 31);

  // 관리자가 안 올린 날은 놓친 날이 아니다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d3, shields: 0 }], [d3]);
  s = await freshStore("sh2");
  assert("출헉이 안 올라온 날은 안 셈", (await post(s)).length === 0 && recordOf().streak === 7, JSON.stringify(recordOf()));
  const kept = await s.checkIn(S, A);
  assert("  └ 그대로 이어짐", kept.ok && kept.record.streak === 8, JSON.stringify(kept));

  // 모자라면 하나도 안 쓰고 끊는다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d4, shields: 1 }], [d4, d3, d2, d1]);
  s = await freshStore("sh3");
  assert("모자라면 안 씀", (await post(s)).length === 0, JSON.stringify(recordOf()));
  assert("  └ 연속이 끊김", recordOf().streak === 0 && recordOf().shields === 1, JSON.stringify(recordOf()));
  const restart = await s.checkIn(S, A);
  assert("  └ 다음 출헉이 1일째", restart.ok && restart.record.streak === 1 && restart.record.shields === 1, JSON.stringify(restart));

  // 여러 날 놓쳤어도 보호권이 넉넉하면 다 메운다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d5, shields: 5 }], [d5, d4, d2, d1]);
  s = await freshStore("sh4");
  const many = await post(s);
  assert("놓친 날만큼 씀", many[0]?.used === 3 && many[0]?.left === 2, JSON.stringify(many));

  // 출헉을 올릴 때 못 쓴 것이 남아 있으면 — 본인이 출헉할 때 쓴다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d2, shields: 1 }], [d2, d1]);
  s = await freshStore("sh5");
  const late = await s.checkIn(S, A);
  assert("출헉할 때도 메움", late.ok && late.shield?.used === 1 && late.record.streak === 8, JSON.stringify(late));
  assert("  └ 남은 수", late.record.shields === 0);

  // 기록을 시작하기 전의 날은 달력으로 센다 — 예전과 같다.
  seed([{ userId: A, total: 30, streak: 7, lastDate: d3 }], []);
  s = await freshStore("sh6");
  await post(s);
  assert("예전 기록(보호권 칸 없음)은 0개로", recordOf().shields === 0, JSON.stringify(recordOf()));
  assert("  └ 기록 전 날은 달력으로 — 끊김", recordOf().streak === 0, JSON.stringify(recordOf()));

  // 순위는 맞힌 차례.
  seed([], []);
  s = await freshStore("rank");
  await post(s);
  const r1 = await s.checkIn(S, A);
  const r2 = await s.checkIn(S, B);
  assert("순위는 맞힌 차례", r1.rank === 1 && r2.rank === 2, `${r1.rank},${r2.rank}`);
  assert("  └ 명단도 함께 돌려줌", r2.attenders.join() === `${A},${B}`);

  // 못 올렸으면 그날도 올라온 날에서 뺀다.
  await s.clearToday(S);
  const back = JSON.parse(readFileSync(raw, "utf8")).guilds[S];
  assert("못 올리면 그날을 뺌", !back.posted.includes(d0), JSON.stringify(back.posted));

  // 관리자 둘이 동시에 올려도 하나만 잡는다. 둘 다 통과하면 먼저 올라간 메시지에서는 출헉이 안 된다.
  const both = await Promise.all([claim(s), claim(s)]);
  assert("동시에 올리면 하나만 됨", both.map((r) => r.ok).join() === "true,false", JSON.stringify(both));
  assert("  └ 진 쪽은 먼저 올라온 것을 받음", both[1].today?.date === d0);

  // 못 올렸으면 바로 앞의 출헉을 돌려놓는다. 그래야 다시 올렸을 때 그 메시지에 링크가 달린다.
  await s.clearToday(S);
  await s.setToday(S, { date: d1, text: "어제", by: A, channelId: "c", messageId: "어제것", attenders: [] });
  const failed = await claim(s);
  assert("바로 앞의 출헉을 알려 줌", failed.previous?.messageId === "어제것", JSON.stringify(failed.previous));
  await s.clearToday(S, failed.previous);
  const retried = await claim(s);
  assert("  └ 못 올렸다 다시 올려도 이어짐", retried.ok && retried.previous?.messageId === "어제것", JSON.stringify(retried));
}

console.log("\n=== 6. 제출많 ===");
patch({ total: 30, streak: 1, lastDate: today });
const fresh = await freshStore("top");
const top = await fresh.topAttender(G);
assert("가장 많이 한 사람", top?.userId === A && top.total === 30, JSON.stringify(top));
assert("아무도 없으면 null", (await fresh.topAttender("999999999999999999")) === null);

console.log("\n=== 7. 이미지 ===");
const { renderText } = await import(`${DIST}/attendance/image.js`);

const png = renderText("오늘의암호 abc 123");
assert("PNG 를 만듦", png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", png.subarray(0, 8).toString("hex"));
assert("  └ 비어 있지 않음", png.length > 1000, `${png.length}바이트`);

// 같은 글자는 **늘 같은 그림**이어야 한다. 명단이 늘 때마다 이 그림을 다시 올리는데,
// 그때마다 잡선과 기울기가 달라지면 받아쓰는 사람 눈앞에서 그림이 계속 흔들린다.
const twice = renderText("같은글자");
const thrice = renderText("같은글자");
assert("같은 글자는 같은 바이트", twice.equals(thrice), "다시 올려도 화면이 그대로여야 한다");
assert("  └ 다른 글자는 다른 그림", !renderText("다른글자").equals(twice));

const wide = renderText("아주아주아주긴글자입니다");
assert("글자가 길면 넓어짐", wide.length > renderText("짧").length);

const imageSource = read("src/attendance/image.ts");
assert("글자를 하나씩 기울임", imageSource.includes("ctx.rotate("));
assert("배경에 잡선을 깖", imageSource.includes("NOISE_LINES"));
assert("한글 폰트를 찾음", imageSource.includes("Malgun Gothic"));
assert("  └ 없으면 알려 줌", imageSource.includes("한글 폰트를 찾지 못했습니다"));

// ── 6-1. 명단 (저장소) ─────────────────────────────────────
console.log("\n=== 6-1. 명단 (저장소) ===");
{
  const ROSTER = "777777777777777777";

  await store.setToday(ROSTER, {
    date: store.dateKey(),
    text: "글자",
    by: A,
    channelId: "999999999999999999",
    messageId: "1",
    attenders: [],
  });

  await store.checkIn(ROSTER, A);
  await store.checkIn(ROSTER, B);

  assert("맞힌 차례로 쌓임", (await store.getToday(ROSTER))?.attenders.join() === `${A},${B}`);

  await store.checkIn(ROSTER, A);
  assert("  └ 두 번 하려 해도 한 번만", (await store.getToday(ROSTER))?.attenders.join() === `${A},${B}`);

  // 조각이 들어간 결과를 적는다 — 출헉으로 받은 조각 합계와 오늘 순위 칸의 「전 → 후」.
  const g1 = await store.recordGain(ROSTER, A, { before: 100, after: 100.8 });
  assert("받은 조각을 합계에 더함", g1?.record.earned === 0.8, JSON.stringify(g1));
  assert("  └ 오늘 칸에 전 → 후", g1?.gains[A]?.before === 100 && g1?.gains[A]?.after === 100.8, JSON.stringify(g1));
  assert("  └ 명단도 함께", g1?.attenders.join() === `${A},${B}`);
  assert("  └ 저장됨", (await store.getToday(ROSTER))?.gains?.[A]?.after === 100.8);
  const g2 = await store.recordGain(ROSTER, A, { before: 100.8, after: 101.1 });
  assert("  └ 합계는 쌓이고 부동소수점 찌꺼기 없음", g2?.record.earned === 1.1, String(g2?.record.earned));
  assert("기록이 없으면 null", (await store.recordGain(ROSTER, "123123123123123123", { before: 0, after: 1 })) === null);

  // 예전 기록은 「누적 4일마다 1개」 로 어림해 시작한다.
  patch({ total: 107, streak: 3, lastDate: today });
  const legacy = await (await freshStore("legacy-earned")).getRecord(G, A);
  assert("예전 기록은 누적 4일마다 1개로 어림", legacy?.earned === 26, JSON.stringify(legacy));
}

console.log("\n=== 7-1. 덤 (그래도 계속) ===");
const extraStore = await freshStore("extra");

const extra = await extraStore.addExtra(G, "덤글자");
assert("덤 자리를 만듦", extra.text === "덤글자" && extra.id.length === 8, JSON.stringify(extra));
assert("  └ 오늘 날짜로", extra.date === store.dateKey());
assert("id 로 다시 찾음", (await extraStore.getExtra(G, extra.id))?.text === "덤글자");
assert("없는 id 는 null", (await extraStore.getExtra(G, "deadbeef")) === null);

// 지난 날 덤은 통하지 않고, 새로 올릴 때 치워진다.
const rawFile = path.join(sandbox, "data", "attendance.json");
const stale = JSON.parse(readFileSync(rawFile, "utf8"));
stale.guilds[G].extras["old12345"] = { id: "old12345", date: "2020-01-01", text: "옛날" };
writeFileSync(rawFile, JSON.stringify(stale));

const pruner = await freshStore("prune");
assert("지난 날 덤은 안 통함", (await pruner.getExtra(G, "old12345")) === null);
await pruner.addExtra(G, "새덤");
const afterPrune = JSON.parse(readFileSync(rawFile, "utf8"));
assert("  └ 새로 올릴 때 치워짐", afterPrune.guilds[G].extras.old12345 === undefined, JSON.stringify(afterPrune.guilds[G].extras));

console.log("\n=== 8. 화면 ===");
const { buildContainer } = await import(`${DIST}/ui/response.js`);
const { todayView, alreadyView, successView, extraSuccessView, EMPTY_BOARD, MAX_SHOWN_ATTENDERS, IMAGE_NAME } =
  await import(
  `${DIST}/attendance/views.js`
);
const user = { username: "테스터" };

const board = { userId: B, total: 12, streak: 3, lastDate: today };
const todayJson = buildContainer(todayView({ top: board, attenders: [] }, user)).toJSON();
const todayBody = todayJson.components[0].content;

assert("제목은 「오늘의 출헉」", todayBody.startsWith("### 오늘의 출헉"), todayBody);
assert("글자를 본문에 적지 않음", !todayBody.includes("오늘의암호"), "이미지로만 보여 줘야 복붙을 막는다");
assert("제출많을 멘션으로", todayBody.includes(`**제출많**\n<@${B}> (12일)`), todayBody);
assert("이미지를 묶음으로 붙임", JSON.stringify(todayJson).includes(`attachment://${IMAGE_NAME}`));
assert("  └ 버튼이 있음", JSON.stringify(todayJson).includes("안녕난버튼이야"));
assert("  └ 공개로 나감", todayView(EMPTY_BOARD, user).ephemeral === false);
assert("제출많이 없으면 칸도 없음", !buildContainer(todayView(EMPTY_BOARD, user)).toJSON().components[0].content.includes("제출많"));

const summary = {
  record: { userId: A, total: 10, streak: 5, lastDate: today, keptDate: today, shields: 1, earned: 12.5 },
  rank: 2,
  attenders: [B, A],
  gains: { [A]: { before: 0, after: 2.75 } },
  rewards: [
    { label: "2위", item: "fragment", amount: 0.75 },
    { label: "연속 5일", item: "fragment", amount: 1 },
    { label: "누적 10일", item: "fragment", amount: 1 },
  ],
  shield: null,
};
const successJson = buildContainer(successView(summary, "소원권 조각: 0개 → 2.75개", user)).toJSON();
const successBody = successJson.components[0].content;

assert("성공은 초록", successJson.accent_color === 0x57f287);
assert("  └ 문구에 순위", successBody.includes(`<@${A}> 출헉 성공! (오늘 **2위**)`), successBody);
assert("  └ 연속", successBody.includes("**연속**\n**5일**"), successBody);
assert("  └ 누적", successBody.includes("**누적**\n**10일**"), successBody);
assert("  └ 보호권 수", successBody.includes("**보호권**\n**1개**"), successBody);
assert("  └ 받은 것을 한 줄씩", successBody.includes("2위 — 조각 0.75개\n연속 5일 — 조각 1개\n누적 10일 — 조각 1개"), successBody);
  assert("  └ 출헉으로 받은 조각", successBody.includes("**출헉으로 받은 조각**\n**12.5개**"), successBody);
  assert("  └ 순위는 한 사람씩", successBody.includes(`1위 · 1개 — <@${B}>\n2위 · 0.75개 — <@${A}> 0개 → 2.75개`) && !successBody.includes("3위"), successBody);
assert("  └ 조각 지급이 변동으로", successBody.includes("소원권 조각: 0개 → 2.75개"));
assert("  └ 본인에게만 보임", successView(summary, undefined, user).ephemeral !== false);

{
  const shielded = buildContainer(successView({ ...summary, rank: 14, rewards: [], shield: { userId: A, used: 1, left: 0, streak: 5 } }, undefined, user)).toJSON().components[0].content;
  assert("5위 밖은 몇 번째로", shielded.includes("(오늘 14번째)"), shielded);
  assert("  └ 받은 것이 없으면 칸도 없음", !shielded.includes("받은 것"), shielded);
  assert("보호권을 썼으면 연속 칸에", shielded.includes("놓친 1일을 보호권으로 메움"), shielded);

  const { shieldUsedView } = await import(`${DIST}/attendance/views.js`);
  const dm = buildContainer(shieldUsedView("우리서버", { userId: A, used: 2, left: 1, streak: 9 }, user)).toJSON();
  const dmBody = dm.components[0].content;
  assert("보호권 DM", dmBody.startsWith("### 보호권 사용"), dmBody);
  assert("  └ 어느 서버인지", dmBody.includes("**우리서버**"), dmBody);
  assert("  └ 몇 개 썼는지", dmBody.includes("보호권 2개"), dmBody);
  assert("  └ 남은 수", dmBody.includes("**남은 보호권**\n**1개**"), dmBody);
  assert("  └ 파랑 (알림)", dm.accent_color === 0x5865f2);
}

// 덤 메시지 — 기록 안 된다는 것이 분명해야 한다.
const extraJson = buildContainer(todayView(EMPTY_BOARD, user, "abcd1234")).toJSON();
const extraBody = extraJson.components[0].content;

assert("덤은 제목에 기록 안 됨", extraBody.startsWith("### 출헉 (기록 안 됨)"), extraBody);
assert("  └ 제출많을 보여 주지 않음", !extraBody.includes("제출많"));
assert("  └ 버튼에 덤 id 를 실음", JSON.stringify(extraJson).includes("att:check:abcd1234"));
assert("오늘의 출헉 버튼에는 id 없음", JSON.stringify(buildContainer(todayView(EMPTY_BOARD, user)).toJSON()).includes('"att:check"'));

const alreadyJson = buildContainer(alreadyView("[오늘의 출헉](https://x)", "abcd1234", user)).toJSON();
assert("이미 올렸을 때 빨강", alreadyJson.accent_color === 0xed4245);
assert("  └ 링크가 문장 안에", alreadyJson.components[0].content.includes("[오늘의 출헉](https://x)이 이미"));
assert("  └ 「그래도 계속」 버튼", JSON.stringify(alreadyJson).includes("att:again:abcd1234"));
assert("  └ 나만 보기", alreadyView("x", "y", user).ephemeral !== false);

const extraSuccess = buildContainer(extraSuccessView(user)).toJSON();
assert("덤 성공은 파랑(기록 아님)", extraSuccess.accent_color === 0x5865f2);
assert("  └ 제목에 기록 안 됨", extraSuccess.components[0].content.includes(speak("맞혔습니다 (기록 안 됨)")));
assert("  └ 연속일수를 말하지 않음", !extraSuccess.components[0].content.includes("연속"));
assert("  └ 본인에게만 보임", extraSuccessView(user).ephemeral !== false);

// 출헉 메시지 자체는 공개, 성공은 나만 보기.
assert("오늘의 출헉은 공개", todayView(EMPTY_BOARD, user).ephemeral === false);

// ── 8-1. 오늘 순위 ─────────────────────────────────────────
//
// 출헉한 사람만 한 줄씩. 줄마다 조각이 얼마에서 얼마가 됐는지.
console.log("\n=== 8-1. 오늘 순위 ===");
{
  const withList = buildContainer(todayView({ top: null, attenders: [A, B] }, user)).toJSON();
  const listBody = withList.components[0].content;

  assert("순위 칸이 붙음", listBody.includes("**오늘 순위 (2명)**"), listBody);
  assert("  └ 1위부터 멘션으로", listBody.includes(`1위 · 1개 — <@${A}>\n2위 · 0.75개 — <@${B}>`), listBody);
  assert("  └ 빈자리는 안 보임", !listBody.includes("3위") && !listBody.includes("비어 있음"), listBody);

  const gained = buildContainer(
    todayView({ top: null, attenders: [A, B], gains: { [A]: { before: 100, after: 101 }, [B]: { before: 2.5, after: 3.3 } } }, user),
  ).toJSON().components[0].content;
  assert("  └ 잔액 변동을 줄 끝에", gained.includes(`1위 · 1개 — <@${A}> 100개 → 101개\n2위 · 0.75개 — <@${B}> 2.5개 → 3.3개`), gained);
  assert("  └ 이름을 글자로 적지 않음", !listBody.includes("테스터"), listBody);

  // 누적 · 연속 일수는 사람 바로 뒤 괄호에, 잔액 변동은 그 뒤에.
  const withDays = buildContainer(
    todayView(
      {
        top: null,
        attenders: [A, B],
        gains: { [A]: { before: 100, after: 101 } },
        days: { [A]: { total: 1234, streak: 5 }, [B]: { total: 3, streak: 0 } },
      },
      user,
    ),
  ).toJSON().components[0].content;
  assert(
    "  └ 줄마다 누적 · 연속 일수",
    withDays.includes(`1위 · 1개 — <@${A}> (누적 1,234일 · 연속 5일) 100개 → 101개\n2위 · 0.75개 — <@${B}> (누적 3일 · 연속 0일)`),
    withDays,
  );

  const flipped = buildContainer(todayView({ top: null, attenders: [B, A] }, user)).toJSON();
  assert("차례를 지킴", flipped.components[0].content.includes(`1위 · 1개 — <@${B}>`));

  const empty = buildContainer(todayView(EMPTY_BOARD, user)).toJSON().components[0].content;
  assert("아무도 없으면 한 줄만", empty.includes("**오늘 순위 (0명)**\n_아직 없음_") && !empty.includes("1위"), empty);

  const crowd = Array.from({ length: MAX_SHOWN_ATTENDERS + 7 }, (_, i) => String(500000000000000000 + i));
  const crowdBody = buildContainer(todayView({ top: null, attenders: crowd }, user)).toJSON().components[0].content;

  assert("5위 밖은 걸린 수 없이", crowdBody.includes(`6위 — <@${crowd[5]}>`) && crowdBody.includes(`5위 · 0.1개 — <@${crowd[4]}>`), crowdBody.slice(0, 900));
  assert("  └ 많으면 잘라서 적음", crowdBody.includes("외 7명"), crowdBody.slice(-200));
  assert(
    `  └ 늘어놓는 것은 ${MAX_SHOWN_ATTENDERS}명까지`,
    (crowdBody.match(/<@\d+>/gu) ?? []).length === MAX_SHOWN_ATTENDERS,
    String((crowdBody.match(/<@\d+>/gu) ?? []).length),
  );
  assert("  └ 전체 인원은 그대로 셈", crowdBody.includes(`오늘 순위 (${crowd.length}명)`), crowdBody.slice(0, 120));

  const both = buildContainer(todayView({ top: board, attenders: [A] }, user)).toJSON().components[0].content;
  assert("순위가 제출많보다 먼저", both.indexOf("오늘 순위") < both.indexOf("제출많"), both);

  assert(
    "덤에는 순위가 없음 (출헉으로 안 셈)",
    !buildContainer(todayView({ top: board, attenders: [A] }, user, "abcd1234")).toJSON().components[0].content.includes("오늘 순위"),
  );
}

console.log("\n=== 9. 연결 ===");
const commandSource = read("src/commands/attendance.ts");
const componentSource = read("src/components/attendance.ts");

assert("하루에 한 번", commandSource.includes("const already = await getToday(interaction.guildId)"));
// 링크를 만드는 곳은 한 군데다 — 게임의 「바로 가기」도 같은 함수를 지난다.
assert("  └ 「오늘의 출헉」 자체가 링크", commandSource.includes("`[오늘의 출헉](${link})`"), commandSource);
assert("  └ 링크는 공용 helper 로", commandSource.includes("messageLink(guildId"));
assert("  └ 링크를 못 만들면 글자만", commandSource.includes('link === null ? "오늘의 출헉"'));
assert("  └ 「보러 가기」 를 따로 붙이지 않음", !commandSource.includes("보러 가기"));
assert("  └ 그림 그리기 전에 자리를 잡음", commandSource.indexOf("setToday(") < commandSource.indexOf("renderText("));
assert("  └ 실패하면 자리를 비움", commandSource.includes("clearToday(interaction.guildId, claimed.previous)"));
assert("이미지를 첨부로 올림", commandSource.includes("new AttachmentBuilder(renderText(text)"));

assert(
  "텍스트는 명령 옵션으로 받음 (모달 아님)",
  commandSource.includes("addStringOption(") && !commandSource.includes("showModal("),
  commandSource.slice(0, 200),
);
assert("  └ 이미 있으면 덤 자리를 잡아 둠", commandSource.includes("await addExtra(guildId, text)"));

assert("버튼 → 모달", componentSource.includes("interaction.showModal(answerModal(extraId))"));
assert("  └ 모달에 정답을 싣지 않음", !componentSource.includes("setValue("), "모달 내용은 클라이언트가 다 본다");
assert("받아쓴 값을 견줌", componentSource.includes("matches(interaction.fields.getTextInputValue(FIELD.answer), target.text)"));
assert("  └ 앞뒤 공백만 봐 줌", componentSource.includes("answer.trim() === text.trim()"));
assert("지난 버튼은 막음", (componentSource.match(/지난 출헉입니다/gu) ?? []).length === 2);
assert("  └ 버튼이 붙은 메시지가 오늘 것인지 견줌", componentSource.includes("messageId !== today.messageId"));
assert("  └ 새 출헉이 있으면 그리로 안내", componentSource.includes("[최신 출헉](${link})"));
assert("  └ 모달을 낼 때도 다시 견줌", componentSource.includes("interaction.isFromMessage() ? interaction.message.id : null"));

assert("덤은 출헉으로 세지 않음", /if \(extraId !== undefined\) \{\s*await interaction\.reply\(response\(extraSuccessView/u.test(componentSource));
assert("  └ checkIn 보다 먼저 빠져나감", componentSource.indexOf("extraSuccessView") < componentSource.indexOf("await checkIn("));
assert("덤 올리기도 관리자만", componentSource.includes("PermissionFlagsBits.Administrator"));
assert("  └ 정답은 customId 가 아니라 저장소에서", componentSource.includes("await getExtra(guildId, extraId)"));
assert("보상 조각을 한 번에 지급", componentSource.includes("{ fragments }") && componentSource.includes("fragmentsOf(rewards)"));
assert("보호권을 쓰면 DM", componentSource.includes("sendShieldNotices(") && commandSource.includes("sendShieldNotices("));
assert("  └ 출헉을 올릴 때 쓴 것도", commandSource.includes("claimed.shields)"));
assert(
  "  └ 역사에 왜 늘었는지 남김",
  componentSource.includes('note: { source: "출헉 보상"'),
  "사람이 사유를 적을 자리가 없는 시스템이라 여기서 대신 남긴다",
);
assert("  └ 소원권 저장소를 그대로 씀", componentSource.includes('from "../wish/store.js"'));

const { collectComponentHandlers } = await import(`${DIST}/loaders/components.js`);
const handlers = await collectComponentHandlers();
// 출헉은 올라온 직후에 몰린다. 한 사람마다 그림을 다시 올리면 편집 제한에 걸린다.
{
  const { Repaint } = await import(`${DIST}/ui/repaint.js`);
  const boards = new Repaint();
  let saved = 0;
  let drawn = 0;
  let times = 0;
  const draw = async () => {
    times += 1;
    const now = saved;
    await new Promise((done) => setTimeout(done, 5));
    drawn = now;
  };

  await Promise.all(Array.from({ length: 30 }, () => { saved += 1; return boards.run("g", draw); }));
  assert("몰려도 모아서 그림", times === 2, `${times}번`);
  assert("  └ 마지막 것까지 담김", drawn === 30, String(drawn));
  await boards.run("g", draw);
  assert("  └ 끝난 뒤에는 다시 그림", times === 3);

  const failed = await boards.run("g", async () => { throw new Error("막힘"); }).then(() => false, () => true);
  await boards.run("g", draw);
  assert("  └ 한 번 터져도 막히지 않음", failed && times === 4);
}
assert("명단은 모아서 그림", componentSource.includes("boards.run(guildId"));
assert(
  "  └ DM 보다 먼저",
  componentSource.indexOf("await refreshBoard(") < componentSource.indexOf("await sendShieldNotices("),
  "DM 이 늦으면 모두가 보는 명단까지 늦는다",
);

// 명단이 늘면 채널의 출헉 메시지를 다시 그린다.
assert("출헉하면 명단을 다시 그림", componentSource.includes("await refreshBoard(interaction, guildId)"));
assert(
  "  └ 이미지를 다시 올림",
  componentSource.includes("files: [new AttachmentBuilder(renderText(today.text)"),
  "V2 메시지는 붙어 있던 첨부 목록이 비어 돌아온다. 안 올리면 attachment:// 참조가 풀린다",
);
assert("  └ 같은 글자는 같은 그림이라 화면은 그대로", imageSource.includes("seededRandom"));
assert("    └ Math.random 을 쓰지 않음", !imageSource.includes("Math.random("));
assert("  └ footer 는 올린 사람 그대로", componentSource.includes("users.fetch(today.by)"));
assert("  └ 못 고쳐도 그냥 넘어감", componentSource.includes("출헉: 명단을 고치지 못했습니다"));
assert("  └ 성공 안내는 여전히 나만 보기", !componentSource.includes("successView(result.record, rewarded, interaction.user), { ephemeral: false }"));

assert("컴포넌트 핸들러 등록", handlers.some((h) => h.namespace === "att"), handlers.map((h) => h.namespace).join(","));

// ── 지난 출헉 → 다음 출헉 링크 ───────────────────────────
console.log("\n=== 지난 출헉에 다음 출헉 링크 ===");
{
  const { withNextLink } = await import(`${DIST}/attendance/next.js`);
  const ids = await import(`${DIST}/attendance/ids.js`);
  const NEXT = "https://discord.com/channels/1/2/3";

  // 디스코드가 돌려주는 모양처럼 — 그림은 풀린 CDN 주소로 온다.
  const sent = buildContainer(todayView({ top: null, attenders: [A] }, user)).toJSON();
  const fetched = JSON.parse(JSON.stringify(sent).replace("attachment://attendance.png", "https://cdn.example/attendance.png?ex=1"));

  const [linked] = withNextLink([fetched], NEXT);
  const json = JSON.stringify(linked);
  const rows = linked.components.filter((c) => c.type === 1);
  const buttons = rows[0]?.components ?? [];

  assert("링크 버튼이 버튼 줄 끝에", buttons.length === 2 && buttons[1].style === 5 && buttons[1].url === NEXT, JSON.stringify(buttons));
  assert("  └ 이름은 「다음 출헉으로」", buttons[1]?.label === ids.NEXT_LABEL && ids.NEXT_LABEL === "다음 출헉으로");
  assert("  └ 원래 버튼은 그대로", buttons[0]?.label === ids.BUTTON_LABEL && buttons[0]?.disabled !== true, JSON.stringify(buttons[0]));
  assert("  └ 그림은 다시 올릴 첨부를 가리킴", json.includes("attachment://attendance.png") && !json.includes("cdn.example"), json);
  assert("  └ 순위 · 내용은 그대로", json.includes(`<@${A}>`) && linked.accent_color === sent.accent_color);

  const [again] = withNextLink([linked], "https://discord.com/channels/1/2/4");
  const twice = again.components.filter((c) => c.type === 1)[0].components;
  assert("두 번 달아도 하나", twice.length === 2 && twice[1].url.endsWith("/4"), JSON.stringify(twice));

  const bare = { type: 17, components: [{ type: 10, content: "### 오늘의 출헉" }] };
  const [made] = withNextLink([bare], NEXT);
  assert("버튼 줄이 없으면 새 줄로", made.components.at(-1)?.type === 1 && made.components.at(-1).components[0].url === NEXT, JSON.stringify(made));

  assert("지난 출헉은 자리를 잡으며 함께 받음", commandSource.includes("linkToNext(interaction.client, claimed.previous"));
  assert(
    "올린 뒤에는 자리를 비우지 않음",
    commandSource.lastIndexOf("clearToday(") < commandSource.indexOf("await attachMessage("),
    "올라간 출헉의 버튼이 「아직 안 올라왔어요」 라고 하게 된다",
  );
  assert("  └ 새 메시지가 올라간 뒤에 링크를 닮", commandSource.indexOf("linkToNext(") > commandSource.indexOf("await attachMessage("));
  assert("  └ 기다리지 않음 (새 출헉이 먼저)", commandSource.includes("void linkToNext("));
  const nextSource = read("src/attendance/next.ts");
  assert("  └ 그림을 다시 올림", nextSource.includes("new AttachmentBuilder(renderText(previous.text)"));
  assert("  └ 못 달아도 던지지 않음", nextSource.includes("출헉: 지난 출헉에 링크를 달지 못했습니다"));
}

finish();
