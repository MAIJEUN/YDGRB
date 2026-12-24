// 토큰 없이 확인 가능한 부분 점검:
//   1) 저장소/도메인 로직 (실제 파일에 쓰고 다시 읽음)
//   2) 변동 문구 형식이 요구사항과 정확히 일치하는지
//   3) 모든 디스코드 페이로드의 toJSON() — 스키마 검증이 여기서 돈다
import { mkdtempSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { DIST, PROJECT, assert, fail, finish } from "./_harness.mjs";

// store 는 import 시점의 cwd 기준으로 data/wishes.json 경로를 잡는다.
const sandbox = mkdtempSync(path.join(tmpdir(), "wish-"));
process.chdir(sandbox);

function check(label, fn) {
  try {
    const value = fn();
    console.log(`  ✅ ${label}`);
    return value;
  } catch (error) {
    fail(label, error.message);
    return undefined;
  }
}

const store = await import(`${DIST}/wish/store.js`);
const { formatBalanceChange, formatBalance, formatBalanceBy } = await import(`${DIST}/wish/format.js`);

const G = "111111111111111111";
const A = "222222222222222222";
const B = "333333333333333333";
const C = "888888888888888881";
const D = "888888888888888882";

console.log("\n=== 1. 수량 변경 (지급 · 회수 · 제작 · 낭비) ===");

const given = await store.applyBalanceChanges(G, [A, B], { fragments: 5 }, { note: { source: "검사" } });
assert("두 명에게 조각 5개 지급", given.get(A)?.ok === true && given.get(B)?.ok === true);
assert(
  "0 → 5 로 반영",
  given.get(A).before.fragments === 0 && given.get(A).after.fragments === 5,
  JSON.stringify(given.get(A)),
);

const crafted = await store.applyBalanceChange(G, A, { fragments: -5, tickets: 1 }, { note: { source: "검사" } });
assert(
  "제작: 조각 -5, 소원권 +1 이 한 번에",
  crafted.ok && crafted.after.fragments === 0 && crafted.after.tickets === 1,
  JSON.stringify(crafted),
);

const tooMuch = await store.applyBalanceChange(G, A, { tickets: -5 }, { note: { source: "검사" } });
assert("부족하면 ok:false", tooMuch.ok === false && tooMuch.reason === "insufficient");
const afterFail = await store.getBalance(G, A);
assert(
  "실패한 변경은 아무것도 바꾸지 않음",
  afterFail.tickets === 1 && afterFail.fragments === 0,
  JSON.stringify(afterFail),
);

const partial = await store.applyBalanceChanges(G, [A, B], { tickets: -1 }, { note: { source: "검사" } });
assert(
  "여러 명 중 일부만 실패해도 나머지는 처리됨",
  partial.get(A)?.ok === true && partial.get(B)?.ok === false,
);

console.log("\n=== 1-1. 회수는 있는 만큼만 걷는다 ===");
//
// 「가진 걸 다 걷는다」 가 회수의 뜻이라, 모자라다고 아무것도 안 하는 게 더 이상하다.
// 다만 제작처럼 값을 정확히 치러야 하는 곳에는 켜면 안 된다.
await store.applyBalanceChange(G, C, { tickets: 5 }, { note: { source: "검사" } });

const clamped = await store.applyBalanceChange(G, C, { tickets: -100 }, { note: { source: "검사" }, clamp: true });
assert("보유보다 많이 회수해도 처리됨", clamped.ok === true, JSON.stringify(clamped));
assert("  └ 있는 만큼만 (5장 → 0장)", clamped.ok && clamped.after.tickets === 0, JSON.stringify(clamped));
assert("  └ 걷기 전 보유량을 그대로 알려 줌", clamped.ok && clamped.before.tickets === 5);
assert("  └ 음수로 내려가지 않음", (await store.getBalance(G, C)).tickets === 0);

const already = await store.applyBalanceChange(G, C, { tickets: -100 }, { note: { source: "검사" }, clamp: true });
assert("이미 0이어도 실패하지 않음", already.ok === true && already.after.tickets === 0);

// 켜지 않으면 예전 그대로다.
const strict = await store.applyBalanceChange(G, C, { tickets: -1 }, { note: { source: "검사" } });
assert("켜지 않으면 모자랄 때 그대로 거절", strict.ok === false && strict.reason === "insufficient");

console.log("\n=== 1-1-2. 갯수 눈금 (서버가 정한다) ===");
const amount = await import(`${DIST}/wish/amount.js`);

assert("고를 수 있는 자릿수는 0~10", amount.MIN_DECIMALS === 0 && amount.MAX_DECIMALS === 10);
assert("  └ 안 정하면 1자리", amount.DEFAULT_DECIMALS === 1, String(amount.DEFAULT_DECIMALS));

// 범위 밖이나 이상한 값은 기본값·범위 안으로 밀어 넣는다 (손으로 고친 파일도 견뎌야 한다).
for (const [given, expected] of [
  [0, 0],
  [10, 10],
  [-3, 0],
  [99, 10],
  [1.5, amount.DEFAULT_DECIMALS],
  [undefined, amount.DEFAULT_DECIMALS],
  [null, amount.DEFAULT_DECIMALS],
  ["2", amount.DEFAULT_DECIMALS],
]) {
  assert(`자릿수 ${JSON.stringify(given)} → ${expected}`, amount.clampDecimals(given) === expected);
}

// 눈금 단위로 세어도 정수로 정확해야 한다. 자릿수를 늘리면 그만큼 한계가 내려간다.
for (const places of [0, 1, 2, 10]) {
  assert(
    `${places}자리 최대값`,
    amount.maxAmount(places) === Math.floor(Number.MAX_SAFE_INTEGER / 10 ** places),
    String(amount.maxAmount(places)),
  );
}
assert("자릿수를 늘리면 최대값이 내려감", amount.maxAmount(10) < amount.maxAmount(0));
assert("  └ 0자리면 가장 작은 값이 1", amount.smallestAmount(0) === 1);
assert("  └ 1자리면 0.1", amount.smallestAmount(1) === 0.1);

// 화면에 지수 꼴(1e-10)이 나오면 사람이 읽을 수도, 그대로 다시 적을 수도 없다.
assert("아주 작은 수도 펴서 적음", amount.formatAmount(1e-10) === "0.0000000001", amount.formatAmount(1e-10));
assert("  └ 예시도 그렇게", amount.amountPlaceholder(10).includes("0.0000000001"), amount.amountPlaceholder(10));
assert("  └ 정수는 그대로", amount.formatAmount(3) === "3", amount.formatAmount(3));
assert("  └ 천 단위는 콤마", amount.formatAmount(1234.25) === "1,234.25", amount.formatAmount(1234.25));

// 그 위로는 저장하지 않는다 (기본 1자리 기준).
const CEILING = amount.maxAmount(amount.DEFAULT_DECIMALS);
await store.applyBalanceChange(G, D, { tickets: CEILING }, { note: { source: "검사" } });
const piled = await store.applyBalanceChange(G, D, { tickets: CEILING }, { note: { source: "검사" } });
assert("한계 위로는 올라가지 않음", piled.ok && piled.after.tickets === CEILING, JSON.stringify(piled));
assert(
  "  └ 눈금 단위로도 정수",
  Number.isSafeInteger((await store.getBalance(G, D)).tickets * 10 ** amount.DEFAULT_DECIMALS),
);

// 아래 랭킹 검사에 끼어들지 않게 걷어 낸다 (회수가 있는 만큼만 걷는다는 것도 한 번 더 쓴다).
await store.applyBalanceChange(G, D, { tickets: -CEILING }, { note: { source: "검사" }, clamp: true });
assert("  └ 걷어 내면 0", (await store.getBalance(G, D)).tickets === 0);

console.log("\n=== 1-1-3. 소수점 ===");
//
// 부동소수점을 그대로 담으면 더할수록 어긋난다. 눈금을 정해 두고 저장 직전에 맞춘다.
for (const [raw, places, expected] of [
  ["3", 1, 3],
  ["0.5", 1, 0.5],
  [" 2.5 ", 1, 2.5],
  ["1.25", 1, undefined],
  ["1.25", 2, 1.25],
  ["0.5", 0, undefined],
  ["3", 0, 3],
  ["0", 1, undefined],
  ["-1", 1, undefined],
  ["1e3", 1, undefined],
  ["abc", 1, undefined],
]) {
  assert(
    `읽기(${places}자리): ${JSON.stringify(raw)} → ${expected}`,
    amount.parseAmount(raw, places) === expected,
    String(amount.parseAmount(raw, places)),
  );
}

assert("눈금에 맞춤", amount.quantize(0.1 + 0.2, 1) === 0.3, String(amount.quantize(0.1 + 0.2, 1)));
assert("  └ 0자리면 정수로", amount.quantize(2.5, 0) === 3, String(amount.quantize(2.5, 0)));
assert("  └ 이미 맞은 값은 그대로", amount.quantize(1.5, 1) === 1.5);
assert(
  "입력 칸 안내가 설정을 따라감",
  amount.amountHint(3).includes("3자리") && amount.amountHint(0) === "0보다 큰 정수",
  amount.amountHint(0),
);

const DEC = "888888888888888880";
for (let index = 0; index < 10; index += 1) {
  await store.applyBalanceChange(G, DEC, { tickets: 0.1 }, { note: { source: "검사" } });
}
assert(
  "0.1 을 열 번 더해도 안 어긋남",
  (await store.getBalance(G, DEC)).tickets === 1,
  String((await store.getBalance(G, DEC)).tickets),
);

await store.applyBalanceChange(G, DEC, { tickets: -0.4 }, { note: { source: "검사" } });
assert(
  "  └ 소수로 걷기",
  (await store.getBalance(G, DEC)).tickets === 0.6,
  String((await store.getBalance(G, DEC)).tickets),
);

const short = await store.applyBalanceChange(G, DEC, { tickets: -0.7 }, { note: { source: "검사" } });
assert("  └ 모자라면 막힘", short.ok === false, JSON.stringify(short));

console.log("\n=== 1-1-4. 자릿수를 바꾸면 ===");
//
// 자릿수만 바꾸고 잔고를 두면 「정수만 쓰는 서버」인데 화면에 2.5장이 떠 있는 꼴이 된다.
{
  const DG = "555555555555555550";
  const P1 = "555555555555555551";
  const P2 = "555555555555555552";

  await store.applyBalanceChange(DG, P1, { tickets: 2.5 }, { note: { source: "밑작업" } });
  await store.applyBalanceChange(DG, P2, { tickets: 1.4 }, { note: { source: "밑작업" } });

  const dropped = await store.setDecimals(DG, 0);
  assert("설정이 바뀜", dropped.settings.decimals === 0, String(dropped.settings.decimals));
  assert("  └ 가진 것도 새 눈금으로", (await store.getBalance(DG, P1)).tickets === 3);
  assert("  └ 내려가기도 함", (await store.getBalance(DG, P2)).tickets === 1);
  assert("  └ 움직인 사람 수를 알려 줌", dropped.adjusted === 2, String(dropped.adjusted));

  // 관리자가 설정을 만졌을 뿐인데 남의 수량이 조용히 바뀌면 안 된다.
  const { dateKey } = await import(`${DIST}/time.js`);
  const trail = await store.getHistoryOf(DG, P1, dateKey());
  assert("  └ 역사에 남김", trail.at(-1).source.includes("소수점 자릿수 변경"), trail.at(-1).source);
  assert("    · 얼마나 움직였는지도", trail.at(-1).tickets === 0.5, String(trail.at(-1).tickets));

  // 바뀐 눈금이 곧바로 먹는다.
  const rounded = await store.applyBalanceChange(DG, P1, { tickets: 0.5 }, { note: { source: "검사" } });
  assert("바뀐 눈금이 곧바로 먹음", rounded.ok && rounded.after.tickets === 4, JSON.stringify(rounded));

  // 같은 값으로 다시 부르면 아무것도 안 건드린다.
  assert("같은 자릿수면 아무 일 없음", (await store.setDecimals(DG, 0)).adjusted === 0);

  // 자릿수를 늘리는 것은 잃는 것이 없다.
  const raised = await store.setDecimals(DG, 3);
  assert("자릿수를 늘리면 값은 그대로", raised.adjusted === 0 && (await store.getBalance(DG, P1)).tickets === 4);
  assert("  └ 더 잘게 넣을 수 있음", amount.parseAmount("0.125", 3) === 0.125);
}


console.log("\n=== 1-2. 흡혈 (빼고 → 더하기) ===");
const V = "666666666666666666"; // 흡혈될 유저
const T = "777777777777777777"; // 흡혈할 유저

await store.applyBalanceChanges(G, [V], { fragments: 4 }, { note: { source: "검사" } });

// clamp 없이 빼면 부족할 때 멈추고 아무것도 바뀌지 않는다 — 저장소의 기본 동작.
const bloodFail = await store.applyBalanceChange(G, V, { fragments: -10 }, { note: { source: "검사" } });
assert("clamp 없이는 부족하면 실패", bloodFail.ok === false);
assert(
  "  └ 양쪽 모두 그대로",
  (await store.getBalance(G, V)).fragments === 4 && (await store.getBalance(G, T)).fragments === 0,
);

// 흡혈은 그 기본을 쓰지 않는다. **있는 만큼만** 뺀다 — 회수와 같은 이유다.
{
  const source = readFileSync(`${PROJECT}/src/components/wish.ts`, "utf8");
  const blood = source.slice(source.indexOf("async function submitBlood"));

  assert("흡혈은 있는 만큼만 뺌 (clamp)", blood.includes("clamp: true"));
  assert("  └ 더하는 것은 실제로 빠진 만큼", blood.includes("deltaFor(item, moved)"));
  assert("  └ 빼앗을 것이 없으면 실패로", blood.includes("if (moved === 0) {"));
  assert("  └ 적은 것보다 적게 갔으면 그렇다고 적음", blood.includes("(가진 것 전부)"));
  assert(
    "  └ 모달이 미리 말해 줌",
    readFileSync(`${PROJECT}/src/wish/modals.ts`, "utf8").includes("가진 것보다 많으면 전부"),
  );

  // 저장소 수준에서 같은 흐름 — 4개 가진 사람에게서 10개를 흡혈하면 4개가 옮겨 간다.
  const V2 = "666666666666666667";
  const T2 = "777777777777777778";
  await store.applyBalanceChange(G, V2, { fragments: 4 }, { note: { source: "검사" } });

  const took = await store.applyBalanceChange(G, V2, { fragments: -10 }, { note: { source: "검사" }, clamp: true });
  const moved = took.before.fragments - took.after.fragments;
  assert("보유보다 많이 흡혈해도 처리됨", took.ok === true && took.after.fragments === 0, JSON.stringify(took));
  assert("  └ 실제로 빠진 만큼을 셈 (4개)", moved === 4, String(moved));

  const got = await store.applyBalanceChange(G, T2, { fragments: moved }, { note: { source: "검사" } });
  assert("  └ 가져가는 쪽은 그만큼만", got.ok && got.after.fragments === 4, JSON.stringify(got));
  assert("  └ 총합 보존 (4 = 0 + 4)", took.after.fragments + got.after.fragments === 4);

  // 없는 사람에게서 또 빼면 아무것도 안 움직인다 — 그때는 흡혈 실패다.
  const empty = await store.applyBalanceChange(G, V2, { fragments: -10 }, { note: { source: "검사" }, clamp: true });
  assert("빼앗을 것이 없으면 0", empty.ok && empty.before.fragments - empty.after.fragments === 0);

  await store.applyBalanceChange(G, T2, { fragments: -4 }, { note: { source: "검사" } });
}

const drained = await store.applyBalanceChange(G, V, { fragments: -3 }, { note: { source: "검사" } });
const gained = await store.applyBalanceChange(G, T, { fragments: 3 }, { note: { source: "검사" } });
assert("흡혈될 유저에게서 차감", drained.ok && drained.after.fragments === 1, JSON.stringify(drained));
assert("흡혈할 유저에게 지급", gained.ok && gained.after.fragments === 3, JSON.stringify(gained));
assert(
  "  └ 총합 보존 (4 = 1 + 3)",
  drained.after.fragments + gained.after.fragments === 4,
);
assert(
  "  └ 두 사람의 변동 문구가 모두 나옴",
  formatBalanceChange(drained) === "소원권 조각: 4개 → 1개" &&
    formatBalanceChange(gained) === "소원권 조각: 0개 → 3개",
  `${formatBalanceChange(drained)} / ${formatBalanceChange(gained)}`,
);

console.log("\n=== 2. 변동 문구 형식 ===");
const changeBoth = formatBalanceChange({
  before: { tickets: 3, fragments: 7 },
  after: { tickets: 4, fragments: 2 },
});
assert(
  "두 항목 모두 변동",
  changeBoth === "소원권: 3장 → 4장\n소원권 조각: 7개 → 2개",
  JSON.stringify(changeBoth),
);

const changeOne = formatBalanceChange({
  before: { tickets: 3, fragments: 7 },
  after: { tickets: 3, fragments: 2 },
});
assert("바뀐 항목만 표기", changeOne === "소원권 조각: 7개 → 2개", JSON.stringify(changeOne));

const changeNone = formatBalanceChange({
  before: { tickets: 3, fragments: 7 },
  after: { tickets: 3, fragments: 7 },
});
assert("변동 없으면 undefined", changeNone === undefined, JSON.stringify(changeNone));

console.log("\n=== 3. 랭킹 · 설정 · 소원 ===");
await store.applyBalanceChanges(G, [B], { tickets: 9 }, { note: { source: "검사" } });
const byTickets = await store.getRanking(G, "tickets");
assert("소원권 기준 정렬", byTickets[0].userId === B, JSON.stringify(byTickets));
assert(
  "  └ 소원권 0장인 사람은 빠짐",
  byTickets.every((entry) => entry.balance.tickets > 0),
  JSON.stringify(byTickets.map((e) => e.balance)),
);

const byFragments = await store.getRanking(G, "fragments");
assert("조각 기준 정렬", byFragments[0].userId === B, JSON.stringify(byFragments));
assert(
  "  └ 조각 0개인 사람은 빠짐",
  byFragments.every((entry) => entry.balance.fragments > 0),
  JSON.stringify(byFragments.map((e) => e.balance)),
);
assert(
  "  └ 기준이 다르면 명단도 달라짐",
  byTickets.length !== byFragments.length,
  `${byTickets.length} / ${byFragments.length}`,
);

assert(
  "소원권 기준은 장수만 표기",
  formatBalanceBy({ tickets: 3, fragments: 7 }, "tickets") === "소원권 **3장**",
  formatBalanceBy({ tickets: 3, fragments: 7 }, "tickets"),
);
assert(
  "조각 기준은 개수만 표기",
  formatBalanceBy({ tickets: 3, fragments: 7 }, "fragments") === "소원권 조각 **7개**",
  formatBalanceBy({ tickets: 3, fragments: 7 }, "fragments"),
);

const initial = await store.getSettings(G);
assert("설정 전 채널은 null", initial.wishChannelId === null);
assert("제작 비용 기본값 5", initial.fragmentsPerTicket === 5, `${initial.fragmentsPerTicket}`);

await store.updateSettings(G, { wishChannelId: "444444444444444444" });
const afterChannel = await store.getSettings(G);
assert("채널 설정 반영", afterChannel.wishChannelId === "444444444444444444");
assert("  └ 제작 비용은 그대로", afterChannel.fragmentsPerTicket === 5);

await store.updateSettings(G, { fragmentsPerTicket: 12 });
const afterCost = await store.getSettings(G);
assert("제작 비용만 바꿔도 채널 유지", afterCost.wishChannelId === "444444444444444444" && afterCost.fragmentsPerTicket === 12, JSON.stringify(afterCost));

// 예전 데이터에는 fragmentsPerTicket 이 없다 — 기본값으로 채워져야 한다.
const legacyGuild = "999999999999999999";
await store.updateSettings(legacyGuild, {});
assert("설정 없던 서버도 기본값 적용", (await store.getSettings(legacyGuild)).fragmentsPerTicket === 5);

// 제작 비용을 12로 올렸으니 되돌려 둔다 (아래 검사에 영향 없게).
await store.updateSettings(G, { fragmentsPerTicket: 5 });

const wish = await store.createWish(G, {
  userId: A,
  content: "테스트 소원",
  attachments: [],
  channelId: "444444444444444444",
});
assert("소원 id 는 8자", wish.id.length === 8, wish.id);

const first = await store.resolveWish(G, wish.id, "rejected", B);
const second = await store.resolveWish(G, wish.id, "accepted", B);
assert("처음 처리만 성공", first.ok === true);
assert("두 번째는 already", second.ok === false && second.reason === "already");

console.log("\n=== 4. 파일 저장 ===");
const saved = JSON.parse(await readFile(path.join(sandbox, "data", "wishes.json"), "utf8"));
// B 는 회수가 부족으로 거부돼 0장에 머물렀고, 그 뒤 9장을 받았다.
assert("디스크에 반영됨", saved.guilds[G].balances[B].tickets === 9, JSON.stringify(saved.guilds[G].balances));
assert("소원 기록 보존", saved.guilds[G].wishes[wish.id].status === "rejected");

console.log("\n=== 5. 봇 재시작 시나리오 ===");
// 모듈을 새로 로드하면 메모리 캐시가 비어 있어 디스크에서 다시 읽는다 = 재시작과 같은 상황.
const restarted = await import(`${DIST}/wish/store.js?restart=1`);
const seen = await restarted.getWish(G, wish.id);
assert("재시작 후에도 소원 기록이 남아 있음", seen?.status === "rejected", JSON.stringify(seen));

const pending = await restarted.createWish(G, {
  userId: A,
  content: "재시작 전에 접수된 소원",
  attachments: [],
  channelId: "444444444444444444",
});
await restarted.attachWishMessage(G, pending.id, "555555555555555555");

const restartedAgain = await import(`${DIST}/wish/store.js?restart=2`);
const before = await restartedAgain.getBalance(G, A);
const decided = await restartedAgain.resolveWish(G, pending.id, "rejected", B);
assert("재시작 후 수락/거절 처리 성공", decided.ok === true, JSON.stringify(decided));

const refund = await restartedAgain.applyBalanceChange(G, A, { tickets: 1 }, {
  note: { source: "검사" },
});
assert(
  "재시작 후 거절 환불도 정상",
  refund.ok && refund.after.tickets === before.tickets + 1,
  JSON.stringify(refund),
);
assert("메시지 id 도 보존됨", (await restartedAgain.getWish(G, pending.id))?.messageId === "555555555555555555");

console.log("\n=== 5-1. 처리한 지 오래된 소원은 지운다 ===");
const DAY = 24 * 60 * 60 * 1000;
const realNow = Date.now;
const makeWish = (content) =>
  restartedAgain.createWish(G, { userId: A, content, attachments: [], channelId: "444444444444444444" });

const waiting = await makeWish("아직 처리하지 않은 소원");
Date.now = () => realNow() + 20 * DAY;
const recent = await makeWish("열하루 전에 처리한 소원");
await restartedAgain.resolveWish(G, recent.id, "accepted", B);
Date.now = () => realNow() + 31 * DAY;
const latest = await makeWish("방금 처리한 소원");
const latestResult = await restartedAgain.resolveWish(G, latest.id, "accepted", B);
Date.now = realNow;

const has = async (id) => (await restartedAgain.getWish(G, id)) !== undefined;
assert("처리한 지 30일이 넘은 것은 지움", !(await has(wish.id)) && !(await has(pending.id)));
assert("  └ 30일이 안 된 것은 남김", await has(recent.id));
assert("  └ 처리하지 않은 것은 오래돼도 남김", await has(waiting.id));
assert("  └ 방금 처리한 것은 그대로 돌려줌", latestResult.ok && (await has(latest.id)));

console.log("\n=== 6. 첨부파일 처리 ===");
// 첨부를 다루는 부품은 소원 것만이 아니라 ui/ 에 있다 (퀴즈의 그림도 이걸 쓴다).
const attach = await import(`${DIST}/ui/attachments.js`);

const uploads = attach.prepareUploads(
  new Map([
    ["1", { name: "내 사진.png", url: "https://cdn.example/1", size: 2048, contentType: "image/png" }],
    ["2", { name: "내 사진.png", url: "https://cdn.example/2", size: 5, contentType: "image/png" }],
    ["3", { name: "문서.pdf", url: "https://cdn.example/3", size: 3_500_000, contentType: "application/pdf" }],
  ]),
);
assert("공백은 _ 로 정리", uploads[0].name === "내_사진.png", uploads[0].name);
assert("이름이 겹치면 번호를 붙임", uploads[1].name === "내_사진_2.png", uploads[1].name);
check("toUploadFiles()", () => attach.toUploadFiles(uploads).map((f) => f.name));

// 이미지는 묶음(MediaGallery), 나머지는 File 컴포넌트로 나뉘어 나간다.
assert(
  "이미지만 묶음 참조로",
  attach.galleryImages(uploads).join(",") === "attachment://내_사진.png,attachment://내_사진_2.png",
  attach.galleryImages(uploads).join(","),
);
assert(
  "이미지가 아닌 것만 파일 참조로",
  attach.galleryFiles(uploads).join(",") === "attachment://문서.pdf",
  attach.galleryFiles(uploads).join(","),
);
assert("두 목록이 겹치지 않음", attach.galleryImages(uploads).length + attach.galleryFiles(uploads).length === 3);

// 임베드 시절 헬퍼는 모두 사라져야 한다.
for (const gone of ["previewReference", "embedImages", "attachmentField", "attachmentSummary", "formatBytes"]) {
  assert(`${gone} 은 제거됨`, attach[gone] === undefined);
}

const fakeMessage = {
  attachments: new Map([
    ["101", { id: "101", name: "a.png", url: "https://cdn/a", size: 1, contentType: "image/png" }],
    ["102", { id: "102", name: "b.png", url: "https://cdn/b", size: 2, contentType: "image/png" }],
  ]),
};
assert("메시지에서 첨부 2개 추출", attach.fromMessage(fakeMessage).length === 2);
// 수정할 때 첨부를 id 그대로 다시 넘겨야 attachment:// 참조가 풀리지 않는다.
assert(
  "retained 는 원본 첨부를 그대로 돌려줌",
  attach.retained(fakeMessage).map((f) => f.id).join(",") === "101,102",
);

// 실제로 있었던 일: V2 메시지는 첨부 목록이 비어 돌아온다. 그걸 그대로 되돌려 보내면
// 「전부 지우라」 가 되어, 그림이 붙은 소원을 수락하는 순간 그림이 사라진다.
{
  const url = (id, name) => `https://cdn.discordapp.com/attachments/1/${id}/${name}?ex=1&is=2&hm=3`;
  const container = {
    type: 17,
    components: [
      { type: 10, content: "### 새 소원" },
      { type: 12, items: [{ media: { url: url("201", "a.png"), attachment_id: "201" } }, { media: { url: url("202", "b.png") } }] },
      { type: 13, file: { url: url("203", "c.pdf"), attachment_id: "203" }, name: "c.pdf", size: 3 },
    ],
  };
  const v2 = { attachments: new Map(), components: [{ toJSON: () => container }] };

  assert("  └ 목록이 비어도 컴포넌트에서 찾음", attach.retained(v2).map((f) => f.id).join() === "201,202,203", JSON.stringify(attach.retained(v2)));
  const shown = attach.shownMedia(v2);
  assert("  └ 걸려 있던 그림을 그대로 이어 걺", shown.images.join() === [url("201", "a.png"), url("202", "b.png")].join(), JSON.stringify(shown.images));
  assert("  └ 파일 카드는 attachment:// 로", shown.files.join() === "attachment://c.pdf", JSON.stringify(shown.files));

  const none = { attachments: new Map(), components: [{ toJSON: () => ({ type: 10, content: "글만" }) }] };
  assert("  └ 첨부가 없으면 칸을 안 만듦 (빈 배열은 「전부 지우라」)", !("attachments" in attach.keptAttachments(none)));
}

console.log("\n=== 7. 디스코드 페이로드 ===");
const { collectCommands } = await import(`${DIST}/loaders/commands.js`);
const { collectComponentHandlers } = await import(`${DIST}/loaders/components.js`);
const modals = await import(`${DIST}/wish/modals.js`);
const panels = await import(`${DIST}/wish/panels.js`);
const { buildContainer } = await import(`${DIST}/ui/response.js`);

process.chdir(PROJECT); // 로더는 dist 기준 상대경로라 무관하지만 로그 경로를 위해 되돌린다

const commands = await collectCommands();
for (const command of commands) {
  const json = check(`커맨드 /${command.data.name}`, () => command.data.toJSON());
  if (json) {
    console.log(`     설명: ${json.description}`);
    for (const sub of json.options ?? []) {
      console.log(`     └ ${sub.name}: ${(sub.options ?? []).map((o) => `${o.name}[${(o.choices ?? []).map((c) => c.value).join("|")}]`).join(", ")}`);
    }
  }
}

const handlers = await collectComponentHandlers();
assert("컴포넌트 핸들러 등록", handlers.some((h) => h.namespace === "wish"), handlers.map((h) => h.namespace).join(","));

console.log("\n=== 7-0. 패널 열기 ===");
const wishJson = commands.find((c) => c.data.name === "소원권").data.toJSON();
const panelSub = wishJson.options[0];

assert("`/소원권 패널` — 하위 명령 하나", panelSub.name === "패널", panelSub.name);
assert("  └ 옵션이 없음", (panelSub.options ?? []).length === 0, JSON.stringify(panelSub.options));

const wishCommand = (await import("node:fs")).readFileSync(`${PROJECT}/src/commands/wish.ts`, "utf8");
assert("종류 옵션을 없앰", !wishCommand.includes('setName("종류")'));
assert("권한을 보고 고름", wishCommand.includes("isAdmin ? PANEL.admin : PANEL.user"), wishCommand);
assert("  └ 관리자 여부를 뷰에 넘김", wishCommand.includes("interaction.user, isAdmin)"));

console.log("\n=== 7-0-1. 패널 전환 버튼 ===");
const { panelSwitchButton } = panels;

const onUser = panelSwitchButton("user", true)?.toJSON();
assert("유저 패널에서는 관리자 패널로", onUser?.label === "관리자 패널", JSON.stringify(onUser));
assert("  └ customId 는 wish:panel:admin", onUser?.custom_id === "wish:panel:admin", onUser?.custom_id);

const onAdmin = panelSwitchButton("admin", true)?.toJSON();
assert("관리자 패널에서는 유저 패널로", onAdmin?.label === "유저 패널", JSON.stringify(onAdmin));
assert("  └ customId 는 wish:panel:user", onAdmin?.custom_id === "wish:panel:user", onAdmin?.custom_id);

assert("일반 유저에게는 버튼이 없음", panelSwitchButton("user", false) === undefined);
assert("  └ 관리자 패널이어도 마찬가지", panelSwitchButton("admin", false) === undefined);

const router = (await import("node:fs")).readFileSync(`${PROJECT}/src/components/wish.ts`, "utf8");
assert("라우터가 전환을 처리함", router.includes("case ACTION.panel:"));
assert(
  "  └ 눌린 값을 그대로 믿지 않고 다시 확인",
  router.includes("if (kind === PANEL.admin && !admin)"),
  "customId 는 누구나 흉내 낼 수 있다",
);
assert("  └ 결과 화면에도 버튼이 남음", (router.match(/isAdmin: isAdmin\(interaction\),/gu) ?? []).length >= 10);

// 버튼은 제목 오른쪽 끝(Section 액세서리)에 붙어야 한다.
const withSwitch = buildContainer({
  status: "info",
  title: "소원권 · 유저 패널",
  user: { username: "테스터" },
  accessoryButton: panelSwitchButton("user", true),
  rows: panels.userPanelRows(),
}).toJSON();

assert("제목과 같은 줄(Section)", withSwitch.components[0].type === 9, `${withSwitch.components[0].type}`);
assert("  └ 액세서리 자리에 버튼", withSwitch.components[0].accessory?.custom_id === "wish:panel:admin");
assert("  └ 패널 버튼은 그대로", withSwitch.components.some((c) => c.type === 1));

const CURRENT_SETTINGS = { wishChannelId: "444444444444444444", fragmentsPerTicket: 7 };

for (const [name, build] of Object.entries(modals)) {
  // configModal 만 현재 설정을 받아 미리 채운다.
  const json = check(`모달 ${name}()`, () =>
    (build.length > 0 ? build(CURRENT_SETTINGS) : build()).toJSON(),
  );
  if (json) {
    console.log(`     제목: ${json.title}`);
    for (const c of json.components) {
      console.log(`     └ ${c.label ?? "(TextDisplay)"} → type ${c.component?.type ?? c.type}`);
    }
  }
}

const configJson = modals.configModal(CURRENT_SETTINGS).toJSON();
const [channelLabel, costLabel] = configJson.components;
assert(
  "설정 모달에 현재 채널이 미리 선택됨",
  channelLabel.component.default_values?.[0]?.id === "444444444444444444",
  JSON.stringify(channelLabel.component.default_values),
);
assert(
  "  └ 채널은 선택 항목(비워도 됨)",
  channelLabel.component.required === false && channelLabel.component.min_values === 0,
  JSON.stringify(channelLabel.component),
);
assert(
  "설정 모달에 현재 제작 비용이 채워짐",
  costLabel.component.value === "7",
  JSON.stringify(costLabel.component),
);

check("userPanelRows()", () => panels.userPanelRows().map((r) => r.toJSON()));
check("adminPanelRows()", () => panels.adminPanelRows().map((r) => r.toJSON()));
check("checkRows()", () => panels.checkRows(A, false).map((r) => r.toJSON()));
check("rankRows(tickets, 0, 3)", () => panels.rankRows("tickets", 0, 3).map((r) => r.toJSON()));
check("rankRows(fragments, 2, 3)", () => panels.rankRows("fragments", 2, 3).map((r) => r.toJSON()));
const decisionRows = check("wishDecisionRows()", () =>
  panels.wishDecisionRows("abcd1234").map((r) => r.toJSON()),
);
if (decisionRows) {
  const ids = decisionRows[0].components.map((c) => c.custom_id);
  assert("수락/거절 customId 에 소원 id 가 실림", ids.join(",") === "wish:accept:abcd1234,wish:reject:abcd1234", ids.join(","));
  // 라우터가 하는 것과 같은 방식으로 되돌려 본다.
  const [namespace, action, wishId] = ids[0].split(":");
  assert("  └ 라우터가 되돌릴 수 있음", namespace === "wish" && action === "accept" && wishId === "abcd1234");
  assert("  └ customId 100자 제한 이내", ids.every((id) => id.length <= 100));
}

const fakeUser = {
  id: A,
  username: "테스터",
  displayAvatarURL: () => "https://cdn.discordapp.com/embed/avatars/1.png",
};

const COLORS = { success: 0x57f287, failure: 0xed4245, progress: 0xfee75c, info: 0x5865f2 };
for (const status of ["success", "failure", "progress", "info"]) {
  const json = check(`Container(${status})`, () =>
    buildContainer({
      status,
      title: "제목",
      description: "본문",
      balance: "소원권: 1장 → 2장",
      user: fakeUser,
    }).toJSON(),
  );
  if (json) {
    assert(`  └ 색상 ${status}`, json.accent_color === COLORS[status], `${json.accent_color}`);
    assert(`  └ footer 는 이름만`, json.components.at(-1).content === "-# @테스터");
    assert(`  └ footer 에 프로필 사진 없음`, !JSON.stringify(json).includes("avatar"));
    assert(`  └ 변동 문구 포함`, json.components[0].content.includes("소원권: 1장 → 2장"));
  }
}

const container = check("Container(info) + 패널 버튼", () =>
  buildContainer({
    status: "info",
    title: "소원권 · 유저 패널",
    description: "본문",
    fields: [{ name: "내 보유", value: formatBalance({ tickets: 1, fragments: 2 }) }],
    balance: "소원권 조각: 3개 → 2개",
    user: fakeUser,
    rows: panels.userPanelRows(),
  }).toJSON(),
);
if (container) {
  assert("  └ accent color = 정보(파랑)", container.accent_color === COLORS.info);
  const types = container.components.map((c) => c.type);
  assert("  └ 버튼이 컨테이너 안에 있음", types.includes(1), JSON.stringify(types));
  const text = JSON.stringify(container);
  assert("  └ 변동 문구 포함", text.includes("소원권 조각: 3개 → 2개"));
  assert("  └ footer 는 작은 텍스트 `-# @이름`", text.includes("-# @테스터"));
  // Thumbnail(11) 을 쓰면 프로필 사진이 본문만큼 커진다. Section(9)은 액세서리 버튼용.
  assert("  └ 큰 이미지 컴포넌트를 쓰지 않음", !types.includes(11), JSON.stringify(types));
  assert("  └ 마지막 요소가 footer", container.components.at(-1).type === 10);
}

console.log("\n=== 7-1. 공개 결과 메시지 ===");
const { response } = await import(`${DIST}/ui/response.js`);

const panelCopy = {
  status: "success",
  title: "제작 완료",
  description: "조각 5개를 소원권 1장으로 바꿨습니다.",
  balance: "소원권: 0장 → 1장",
  user: fakeUser,
  rows: panels.userPanelRows(),
};

const privatePanel = response(panelCopy);
assert("패널은 컨테이너 + 나만 보기", privatePanel.components.length === 1 && privatePanel.flags.length === 2);

// announce() 가 보내는 형태 — 버튼만 떼고 모두에게.
// 확인/랭킹은 드롭다운을 그대로 실어 공개로 띄운다.
const publicView = response({
  status: "info",
  title: "소원권 확인",
  user: fakeUser,
  rows: panels.checkRows(A, false),
  ephemeral: false,
});
assert("확인 공개본은 컨테이너 + 모두에게", publicView.flags.length === 1 && publicView.components.length === 1);
const checkIds = panels
  .checkRows(A, false)
  .flatMap((r) => r.toJSON().components)
  .map((c) => c.custom_id);
assert(
  "  └ 유저 드롭다운과 역사 버튼이 실려 있음",
  checkIds.join(",") === `wish:checksel:0,wish:hist:${A}:1`,
  checkIds.join(","),
);
assert("  └ 「패널로」 버튼은 없음", !checkIds.some((id) => id.startsWith("wish:home")));

const rankIds = panels
  .rankRows("tickets", 1, 3)
  .flatMap((r) => r.toJSON().components)
  .map((c) => c.custom_id);
assert(
  "랭킹 조작은 rankpage/ranksort 로",
  rankIds.join(",") === "wish:ranksort:1,wish:rankpage:tickets:0,wish:noop,wish:rankpage:tickets:2",
  rankIds.join(","),
);
assert("  └ 「패널로」 버튼은 없음", !rankIds.some((id) => id.startsWith("wish:home")));

const panelIds = panels
  .userPanelRows()
  .flatMap((r) => r.toJSON().components)
  .map((c) => c.custom_id);
assert("패널의 랭킹 버튼은 인자 없이", panelIds.includes("wish:rank"), panelIds.join(","));

const publicCopy = response({ ...panelCopy, rows: [], accessoryButton: undefined, ephemeral: false });
assert("공개본도 컨테이너 1개", publicCopy.components.length === 1);
assert("공개본은 모두에게 보임", publicCopy.flags.length === 1, JSON.stringify(publicCopy.flags));
const publicJson = publicCopy.components[0].toJSON();
assert("공개본에는 버튼이 없음", !publicJson.components.some((c) => c.type === 1), JSON.stringify(publicJson.components.map((c) => c.type)));
assert(
  "  └ 색·footer·변동 문구는 그대로",
  publicJson.accent_color === COLORS.success &&
    publicJson.components.at(-1).content === "-# @테스터" &&
    publicJson.components[0].content.includes("소원권: 0장 → 1장"),
);

console.log("\n=== 7-2. 오류 표기 ===");
const { describeError } = await import(`${DIST}/errors.js`);

class DiscordAPIErrorLike extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
  get name() {
    return `DiscordAPIError[${this.code}]`;
  }
}

assert(
  "디스코드 오류는 코드까지 보임",
  describeError(new DiscordAPIErrorLike("Invalid Form Body", 50035)) ===
    "DiscordAPIError[50035]: Invalid Form Body",
  describeError(new DiscordAPIErrorLike("Invalid Form Body", 50035)),
);
assert("일반 Error", describeError(new TypeError("x is not a function")) === "TypeError: x is not a function");
assert("문자열도 처리", describeError("그냥 문자열") === "그냥 문자열");
assert("객체도 처리", describeError({ a: 1 }) === '{"a":1}');

const long = describeError(new Error("가".repeat(1000)));
assert("300자로 자르고 ... 표기", long.length === 300 && long.endsWith("..."), `${long.length}`);

const twoLines = describeError(new Error("첫 줄\n둘째 줄"));
assert("3줄 이하는 그대로", twoLines === "Error: 첫 줄\n둘째 줄", JSON.stringify(twoLines));

const manyLines = describeError(new Error("1\n2\n3\n4\n5\n6"));
assert("최대 3줄", manyLines.split("\n").length === 3, JSON.stringify(manyLines));
assert("  └ 나머지는 ... 으로", manyLines === "Error: 1\n2\n3 ...", JSON.stringify(manyLines));

const longLines = describeError(new Error(["가".repeat(200), "나".repeat(200), "다".repeat(200)].join("\n")));
assert("줄 수와 길이 제한이 함께 적용", longLines.split("\n").length <= 3 && longLines.length <= 300);

// 코드블록 안에 넣으므로 ``` 가 섞이면 형식이 깨진다.
assert("코드펜스는 중화", !describeError(new Error("```rm -rf```")).includes("```"));

// 스택이나 요청 URL(인터랙션 토큰 포함)이 새 나가면 안 된다.
const withStack = new Error("boom");
assert("스택은 포함하지 않음", !describeError(withStack).includes("at "));

const errored = buildContainer({
  status: "failure",
  title: "처리 중 문제가 생겼어요",
  description: "안내",
  fields: [{ name: "원인", value: "```\nDiscordAPIError[50035]: Invalid Form Body\n```" }],
  user: fakeUser,
}).toJSON();
assert("오류도 컨테이너로 나감", errored.accent_color === COLORS.failure, `${errored.accent_color}`);
assert("  └ 원인이 본문에 들어감", errored.components[0].content.includes("**원인**"));
assert("  └ footer 규칙 유지", errored.components.at(-1).content === "-# @테스터");

console.log("\n=== 8. 이미지 묶음 · 첨부 ===");
const IMG = (n) => `attachment://${n}.png`;
const galleryBase = { status: "success", title: "새 소원", description: "본문", user: fakeUser };

const none = buildContainer(galleryBase).toJSON();
assert("이미지 없으면 묶음도 없음", !none.components.some((c) => c.type === 12));
assert("  └ 가로줄은 footer 앞 하나뿐", none.components.filter((c) => c.type === 14).length === 1);

const one = buildContainer({ ...galleryBase, images: [IMG(1)] }).toJSON();
const oneGallery = one.components.find((c) => c.type === 12);
assert("1장도 묶음(MediaGallery)으로", oneGallery !== undefined && oneGallery.items.length === 1);
assert("  └ attachment:// 참조 유지", oneGallery.items[0].media.url === IMG(1), JSON.stringify(oneGallery.items[0]));

const three = buildContainer({ ...galleryBase, images: [1, 2, 3].map(IMG) }).toJSON();
const threeGallery = three.components.find((c) => c.type === 12);
assert("3장이 묶음 하나에", threeGallery.items.length === 3, `${threeGallery.items.length}`);
assert(
  "  └ 순서 유지",
  threeGallery.items.map((i) => i.media.url).join(",") === [1, 2, 3].map(IMG).join(","),
);

const many = buildContainer({
  ...galleryBase,
  images: Array.from({ length: 14 }, (_, i) => IMG(i)),
}).toJSON();
assert("10장까지만 (MediaGallery 한계)", many.components.find((c) => c.type === 12).items.length === 10);

const mixed = buildContainer({ ...galleryBase, images: [IMG(1)], files: ["attachment://doc.pdf"] }).toJSON();
const types = mixed.components.map((c) => c.type);
assert("이미지가 파일보다 먼저", types.indexOf(12) < types.indexOf(13), types.join(","));
assert(
  "  └ File 컴포넌트가 첨부를 가리킴",
  mixed.components.find((c) => c.type === 13).file.url === "attachment://doc.pdf",
  JSON.stringify(mixed.components.find((c) => c.type === 13)),
);

// 소원 메시지가 실제로 attachment:// 를 쓰는지 확인.
const refs = attach.galleryImages([
  { name: "a.gif", url: "https://cdn/a", size: 1, contentType: "image/gif" },
  { name: "doc.pdf", url: "https://cdn/d", size: 1, contentType: "application/pdf" },
  { name: "b.png", url: "https://cdn/b", size: 1, contentType: "image/png" },
]);
assert(
  "galleryImages 는 이미지만 attachment:// 로",
  refs.join(",") === "attachment://a.gif,attachment://b.png",
  refs.join(","),
);
console.log("\n=== 8-1. 수락/거절이 이미지를 지우지 않는지 ===");
const decideSource = (await import("node:fs")).readFileSync(
  `${PROJECT}/src/components/wish.ts`,
  "utf8",
);
const decideBody = decideSource.slice(
  decideSource.indexOf("async function decideWish"),
  decideSource.indexOf("async function fetchUser"),
);

assert("결과를 답글로 남김", decideBody.includes("interaction.message.reply("));

// 원본을 고치는 구간(①)과 답글 구간(②) 을 나눠서, 결과 내용이 ② 에만 있는지 본다.
const updatePart = decideBody.slice(decideBody.indexOf("// ①"), decideBody.indexOf("// ②"));
const replyPart = decideBody.slice(decideBody.indexOf("// ②"));
assert("  └ 두 구간을 찾음", updatePart.length > 0 && replyPart.length > 0);
assert("  └ 원본에는 결과 내용을 덮어쓰지 않음", !updatePart.includes("처리한 관리자"), updatePart);

// 색은 그 메시지가 **무엇인지**를 말한다. 「누가 소원을 빌었다」 는 수락되든 거절되든
// 그대로다 — 미니게임 판이 끝난 뒤에도 노랑으로 남는 것과 같다.
{
  const wishMessagePart = decideSource.slice(
    decideSource.indexOf("function wishMessage"),
    decideSource.indexOf("async function decideWish"),
  );

  assert("빈 소원은 노랑", wishMessagePart.includes('status: "progress"'), wishMessagePart);
  assert("  └ 처리해도 색은 그대로", !updatePart.includes("status"), updatePart);
  assert("    · 무엇이 됐는지는 버튼이", updatePart.includes("wishDecidedRows(accepted)"));
  assert("    · 그리고 답글이 말함 (거절도 초록 — 처리가 끝났다)", replyPart.includes('status: "success"') && replyPart.includes('accepted ? "소원 수락됨" : "소원 거절됨"'), replyPart);
}
assert("  └ 결과 내용은 답글에만", replyPart.includes("처리한 관리자"));
assert("  └ 환불 변동도 답글에", replyPart.includes("balance: refundText") && !updatePart.includes("balance:"));
assert(
  "원본은 같은 내용으로 다시 그림 (이미지·첨부 유지)",
  /interaction\.update\(\{[\s\S]*wishMessage\(wish\.content/u.test(decideBody),
);
assert("  └ 첨부를 id 그대로 다시 넘김", decideBody.includes("...keptAttachments(interaction.message)") && decideBody.includes("...shownMedia(interaction.message)"));
assert("  └ 버튼은 눌리지 않는 상태로", decideBody.includes("wishDecidedRows(accepted)"));
assert(
  "옛 임베드 메시지는 components 만 바꿈",
  decideBody.includes("MessageFlags.IsComponentsV2") &&
    decideBody.includes("interaction.update({ components: wishDecidedRows(accepted) })"),
);
assert("신청자에게 DM 도 보냄", decideBody.includes("notifyWisher("));
assert(
  "  └ 원본을 못 고쳐도 답글과 DM 은 나감",
  updatePart.includes("try {") && updatePart.includes("처리한 소원의 버튼을 바꾸지 못했습니다"),
  "처리는 이미 적혔다 — 여기서 던지면 아무에게도 안 알려지고 다시 누를 수도 없다",
);

console.log("\n=== 8-2. 소원 빌기 — 3초 안에 답하기 · 되돌리는 때 ===");
//
// 실제로 있었던 일: 첨부를 다시 올리느라 3초를 넘겨 디스코드가 인터랙션을 버렸다. 그러자
// 「다 됐다」는 안내가 실패했고, 그 실패가 「전달 실패」로 잡혀 소원권을 돌려주고 기록을
// 지웠다. 채널에는 버튼이 살아 있는 소원이 남았고, 관리자가 누르자 「소원 정보를 찾지
// 못했습니다」 가 떴다.
{
  const submitBody = decideSource.slice(
    decideSource.indexOf("async function submitWish"),
    decideSource.indexOf("function wishMessage"),
  );
  const sendAt = submitBody.indexOf("channel.send(");
  const postedAt = submitBody.indexOf("이미 채널에 올라가 있다");

  assert("  ┌ 구간을 찾음", sendAt > 0 && postedAt > sendAt);
  assert(
    "올리기 전에 먼저 받았다고 답함",
    submitBody.indexOf("await interaction.deferUpdate();") > 0 &&
      submitBody.indexOf("await interaction.deferUpdate();") < sendAt,
    "첨부를 다시 올리는 데 3초를 넘기기 쉽다",
  );
  assert("  └ 패널 밖에서 연 모달이면 새 답을 받아 둠", submitBody.includes("await interaction.deferReply({ flags: MessageFlags.Ephemeral });"));

  const before = submitBody.slice(sendAt, postedAt);
  const after = submitBody.slice(postedAt);

  assert("되돌리는 것은 올리지 못했을 때뿐", before.includes("await deleteWish(guildId, wish.id);") && before.includes("소원 전달 실패 — 환불"));
  assert(
    "  └ 올린 뒤에는 기록을 지우지 않음",
    !after.includes("deleteWish("),
    "채널에 버튼이 살아 있는 소원이 남는데 기록이 없으면 관리자가 처리할 길이 없다",
  );
  assert("    · 소원권도 돌려주지 않음", !after.includes("tickets: 1"));
  assert("  └ 안내를 못 띄워도 로그만", after.includes("소원을 보냈다는 안내를 띄우지 못했습니다"));

  const replaceBody = decideSource.slice(
    decideSource.indexOf("async function replaceView("),
    decideSource.indexOf("async function announce("),
  );
  assert(
    "받아 둔 인터랙션은 고쳐서 답함",
    replaceBody.indexOf("interaction.editReply(editResponse(view))") > 0 &&
      replaceBody.indexOf("interaction.editReply(editResponse(view))") < replaceBody.indexOf("interaction.update("),
    "이미 답한 인터랙션에 update 를 또 하면 디스코드가 거절한다",
  );
}

// 답글 안에서 유저는 멘션으로 가리켜야 한다.
assert(
  "결과 답글의 신청자·관리자는 멘션",
  decideBody.includes('value: `<@${wish.userId}>`') &&
    decideBody.includes('value: `<@${interaction.user.id}>`'),
);

console.log("\n=== 9. customId 중복 검사 (디스코드가 400 으로 거부하는 조건) ===");

function assertUnique(label, rows) {
  const ids = rows
    .flatMap((r) => r.toJSON().components)
    .map((c) => c.custom_id)
    .filter((id) => id !== undefined);

  const duplicated = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  assert(label, duplicated.length === 0, `중복: ${duplicated.join(", ")}`);
}

// 페이지가 1개일 때 이전/다음이 같은 id 가 되던 버그의 회귀 검사.
for (const sort of ["tickets", "fragments"]) {
  for (const [page, pageCount] of [[0, 0], [0, 1], [0, 3], [1, 3], [2, 3], [5, 1]]) {
    assertUnique(`rankRows(${sort}, ${page}쪽 / 전체 ${pageCount})`, panels.rankRows(sort, page, pageCount));
  }
}

const decidedAccept = check("wishDecidedRows(수락)", () =>
  panels.wishDecidedRows(true).map((r) => r.toJSON()),
);
if (decidedAccept) {
  const button = decidedAccept[0].components[0];
  assert("  └ 눌리지 않는 상태 표시", button.disabled === true && button.label === "수락됨", JSON.stringify(button));
  assert("  └ 수락은 초록(Success=3)", button.style === 3, `${button.style}`);
}
const decidedReject = panels.wishDecidedRows(false).map((r) => r.toJSON());
assert("wishDecidedRows(거절)은 빨강(Danger=4)", decidedReject[0].components[0].style === 4);

assertUnique("wishDecidedRows()", panels.wishDecidedRows(true));
assertUnique("userPanelRows()", panels.userPanelRows());
assertUnique("adminPanelRows()", panels.adminPanelRows());
assertUnique("checkRows()", panels.checkRows(A, false));
assertUnique("wishDecisionRows()", panels.wishDecisionRows("abcd1234"));

// 컨테이너 전체(여러 줄을 합친 상태)에서도 겹치면 안 된다.
const rankContainer = buildContainer({
  status: "success",
  title: "랭킹",
  user: fakeUser,
  rows: panels.rankRows("tickets", 0, 1),
}).toJSON();
const containerIds = rankContainer.components
  .filter((c) => c.type === 1)
  .flatMap((row) => row.components.map((c) => c.custom_id))
  .filter(Boolean);
assert(
  "컨테이너 안 전체 customId 유일",
  new Set(containerIds).size === containerIds.length,
  containerIds.join(", "),
);

finish();
