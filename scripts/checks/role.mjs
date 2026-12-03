// /역할 검증 — 관리자가 사람마다 열어 준 역할만, 그 사람이 권한 없이 켜고 끈다.
//
// 이 시스템의 핵심은 **권한을 주지 않는 것**이다. 유저 쪽에 권한을 묻는 줄이 하나라도
// 들어가면 있으나 마나 한 것이 되고, 명단을 안 보고 드롭다운 값을 믿으면 아무 역할이나
// 붙일 수 있게 된다. 그 둘을 잠근다.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DIST, PROJECT, assert, finish, speak } from "./_harness.mjs";

const read = (rel) => readFileSync(`${PROJECT}/${rel}`, "utf8");

const sandbox = mkdtempSync(path.join(tmpdir(), "role-"));
mkdirSync(path.join(sandbox, "data"));
process.chdir(sandbox);

const ids = await import(`${DIST}/roles/ids.js`);
const store = await import(`${DIST}/roles/store.js`);
const views = await import(`${DIST}/roles/views.js`);
const { buildContainer } = await import(`${DIST}/ui/response.js`);

const G = "111111111111111111";
const ADMIN = "222222222222222222";
const USER = "333333333333333333";

/** 역할 하나. `editable` 이 false 면 봇이 못 만지는 것이다. */
const role = (id, name, over = {}) => ({ id, name, managed: false, editable: true, ...over });

const roles = new Map([
  ["r1", role("r1", "알림받기")],
  ["r2", role("r2", "게임")],
  ["r3", role("r3", "높은역할", { editable: false })],
  ["r4", role("r4", "봇역할", { managed: true })],
  [G, role(G, "@everyone")],
]);

const guild = { id: G, roles: { cache: { get: (id) => roles.get(id) } } };
const member = (id, held = []) => ({
  id,
  guild,
  user: { id, username: "마이즌" },
  roles: { cache: { has: (roleId) => held.includes(roleId) } },
});

const jsonOf = (view) => buildContainer(view).toJSON();
const bodyOf = (view) => {
  const head = jsonOf(view).components[0];
  return head.type === 9 ? head.components[0].content : head.content;
};
const selectsOf = (view) =>
  jsonOf(view)
    .components.filter((component) => component.type === 1)
    .flatMap((row) => row.components)
    .filter((component) => component.type !== 2);
const buttonsOf = (view) =>
  jsonOf(view)
    .components.filter((component) => component.type === 1)
    .flatMap((row) => row.components)
    .filter((component) => component.type === 2);
const accessoryOf = (view) => jsonOf(view).components[0]?.accessory;

/** 그 사람이 가진 역할까지 아는 멤버. 「지급/회수」 가 이걸 본다. */
const holder = (id, held = []) => ({
  ...member(id, held),
  roles: {
    cache: {
      has: (roleId) => held.includes(roleId),
      values: () => held.map((roleId) => roles.get(roleId)).filter((role) => role !== undefined),
    },
  },
});

// ── 1. 커맨드 ──────────────────────────────────────────────
console.log("\n=== 1. 커맨드 ===");
const { collectCommands } = await import(`${DIST}/loaders/commands.js`);
const command = (await collectCommands()).find((c) => c.data.name === "역할");

assert("/역할 등록됨", command !== undefined);

const json = command.data.toJSON();
assert("패널 하나뿐", (json.options ?? []).map((o) => o.name).join(",") === "패널");
assert("  └ 서버 전용", JSON.stringify(json.contexts) === "[0]");
assert(
  "  └ 명령 자체에는 권한을 걸지 않음",
  json.default_member_permissions === undefined || json.default_member_permissions === null,
  "권한을 건 명령이면 열어 준 사람이 패널을 열 수가 없다",
);
assert("여는 방식은 소원권 패널과 같음", read("src/commands/role.ts").includes("PANEL.admin : PANEL.user"));

// ── 2. 명단 ────────────────────────────────────────────────
//
// 권한이 아니라 명단이다. 사람마다 「이 역할들만」 을 적어 둔다.
console.log("\n=== 2. 명단 ===");
{
  assert("아무것도 없으면 빈 목록", (await store.allowedRoles(G, USER)).length === 0);

  const saved = await store.setAllowedRoles(G, USER, ["r1", "r2", "r1"]);
  assert("정한 대로 담김", saved.join(",") === "r1,r2", saved.join(","));
  assert("  └ 같은 역할은 한 번만", saved.length === 2);
  assert("  └ 다시 읽어도 그대로", (await store.allowedRoles(G, USER)).join(",") === "r1,r2");

  // 통째로 정한다 — 드롭다운이 「지금 열려 있는 것」을 골라 둔 채로 뜨기 때문이다.
  await store.setAllowedRoles(G, USER, ["r2"]);
  assert("낸 목록이 곧 결과", (await store.allowedRoles(G, USER)).join(",") === "r2");

  // 빈 목록이면 칸을 아예 지운다.
  await store.setAllowedRoles(G, USER, []);
  assert("전부 닫으면 명단에서 빠짐", (await store.allowedRoles(G, USER)).length === 0);
  assert("  └ 파일에도 안 남음", !readFileSync(path.join(sandbox, "data", "roles.json"), "utf8").includes(USER));

  // 스물다섯을 넘으면 뒤를 자른다 — 드롭다운에 담기지 않을 것을 저장하지 않는다.
  const many = Array.from({ length: 40 }, (_, i) => `x${i}`);
  const capped = await store.setAllowedRoles(G, USER, many);
  assert(`${ids.MAX_ALLOWED_ROLES}개까지만`, capped.length === ids.MAX_ALLOWED_ROLES, String(capped.length));

  await store.setAllowedRoles(G, USER, ["r1", "r2", "r3", "r4", G]);
}

// ── 3. 봇이 만질 수 있는 역할만 ────────────────────────────
console.log("\n=== 3. 봇이 만질 수 있는 역할만 ===");
{
  const usable = views.usableRoles(guild, ["r1", "r2", "r3", "r4", G, "없는역할"]);

  assert("쓸 수 있는 것만 남김", usable.map((r) => r.id).join(",") === "r1,r2", usable.map((r) => r.id).join(","));
  assert("  └ 봇보다 높은 역할은 뺌", !usable.some((r) => r.id === "r3"));
  assert("  └ 연동이 들고 있는 역할도", !usable.some((r) => r.id === "r4"));
  assert("  └ @everyone 도", !usable.some((r) => r.id === G));
  assert("  └ 지워진 역할도", !usable.some((r) => r.id === "없는역할"));

  assert("낱개로도 같은 판단", views.canManage(guild, roles.get("r1")) && !views.canManage(guild, roles.get("r3")));
}

// ── 4. 관리자 패널 — 유저 하나, 기능 버튼 ─────────────────
//
// 유저를 고르는 자리는 하나뿐이다. 기능마다 유저 드롭다운을 두면 같은 사람을 두 번 고르게
// 되고, 어느 쪽에 고른 사람이 화면의 주인인지도 흐려진다.
console.log("\n=== 4. 관리자 패널 ===");
{
  const before = await views.panelView(member(ADMIN), "admin", true, [], null);

  assert("유저 드롭다운이 하나", selectsOf(before).length === 1, String(selectsOf(before).length));
  assert("  └ 유저를 고르는 것 (type 5)", selectsOf(before)[0].type === 5, String(selectsOf(before)[0].type));
  assert(
    `  └ 여럿을 고를 수 있음 (${ids.MAX_TARGETS}명까지)`,
    selectsOf(before)[0].min_values === 1 && selectsOf(before)[0].max_values === ids.MAX_TARGETS,
    `${selectsOf(before)[0].min_values}~${selectsOf(before)[0].max_values}`,
  );
  assert("고르기 전에는 기능 버튼도 없음", buttonsOf(before).length === 0, "누구 것인지 모르는 채로 누를 것이 없다");
  assert("  └ 무엇을 할 수 있는지 적음", bodyOf(before).includes("**권한**") && bodyOf(before).includes("**지급/회수**"));
  // 목록은 편 기능의 것만 — 홈에는 아직 아무 기능도 없으므로 아무 목록도 없다.
  assert(
    "  └ 아무 목록도 없음",
    !bodyOf(before).includes("열어 준 사람") && !bodyOf(before).includes("열어 준 역할"),
    bodyOf(before),
  );

  // 유저를 고르면 기능 버튼이 붙는다. 드롭다운은 아직 펴지 않는다.
  const picked = await views.panelView(member(ADMIN), "admin", true, [USER], null);

  assert("유저를 고르면 기능 버튼", buttonsOf(picked).map((x) => x.label).join(",") === "권한,지급/회수", JSON.stringify(buttonsOf(picked).map((x) => x.label)));
  assert("  └ 유저 드롭다운은 그대로 하나", selectsOf(picked).length === 1, String(selectsOf(picked).length));
  assert("  └ 고른 사람을 띄워 둠", JSON.stringify(selectsOf(picked)[0].default_values ?? []).includes(USER));
  assert("  └ 누구 것인지 본문이 말함", bodyOf(picked).includes(`<@${USER}>`), bodyOf(picked));
  assert(
    "  └ 아직 아무 기능도 안 폄",
    buttonsOf(picked).every((x) => x.style === 2),
    "편 것만 파랑이라 지금 무엇을 보는지 한눈에 갈린다",
  );

  // 정보는 **편 기능의 것만** 적는다. 아무것도 안 폈으면 아무 목록도 없다 —
  // 그때 정할 것은 무엇을 할지 하나뿐이다.
  assert("  └ 아무 목록도 안 적음", !bodyOf(picked).includes("열어 준 역할") && !bodyOf(picked).includes("지금 가진 역할"), bodyOf(picked));

  // 버튼은 **눌렀을 때 갈 상태**를 싣는다 — 편 것을 다시 누르면 접힌다.
  assert(
    "안 편 버튼은 그 기능을 폄",
    buttonsOf(picked)[0].custom_id === "role:open:allow",
    buttonsOf(picked)[0].custom_id,
  );

  // ── 권한을 폈다 ──
  const allow = await views.panelView(member(ADMIN), "admin", true, [USER], "allow");
  const allowSelects = selectsOf(allow);

  assert("[권한] 을 펴면 역할 드롭다운이 붙음", allowSelects.length === 2, String(allowSelects.length));
  assert("  └ 역할을 고르는 것 (type 6)", allowSelects[1].type === 6, String(allowSelects[1].type));
  assert("  └ 편 버튼이 파랑", buttonsOf(allow)[0].style === 1, String(buttonsOf(allow)[0].style));
  assert("  └ 다시 누르면 접힘", buttonsOf(allow)[0].custom_id === "role:open:-", buttonsOf(allow)[0].custom_id);
  assert(
    "  └ 지금 열려 있는 것이 골라진 채로",
    JSON.stringify(allowSelects[1].default_values ?? []).includes("r1"),
    JSON.stringify(allowSelects[1].default_values),
  );
  assert("  └ 하나도 안 고르고 낼 수 있음", allowSelects[1].min_values === 0, "그래야 전부 닫을 수 있다");
  assert(`  └ ${ids.MAX_ALLOWED_ROLES}개까지`, allowSelects[1].max_values === ids.MAX_ALLOWED_ROLES);
  assert("열어 준 역할을 멘션으로", bodyOf(allow).includes("<@&r1>"), bodyOf(allow));
  assert("  └ 가진 역할은 안 적음", !bodyOf(allow).includes("지금 가진 역할"), "지금 손대는 것은 명단이다");

  // 명단에 있어도 봇이 못 만지는 것은 미리 말한다.
  assert("못 만지는 역할을 미리 알림", bodyOf(allow).includes("봇이 만지지 못하는 역할"), bodyOf(allow));
  assert("  └ 어떻게 하면 되는지도", bodyOf(allow).includes(speak("봇 역할을 이 역할들보다 위로 올려 주세요.")), bodyOf(allow));

  assert("파랑 (보여 주기만)", jsonOf(allow).accent_color === 0x5865f2);
  assert("패널을 오가는 버튼", accessoryOf(allow)?.label === "유저 패널", JSON.stringify(accessoryOf(allow)));

  // ── 지급/회수를 폈다 ──
  const target = holder(USER, ["r1", "r3"]);
  const give = await views.panelView(member(ADMIN), "admin", true, [USER], "grant", [target]);
  const giveSelects = selectsOf(give);

  assert("[지급/회수] 도 역할 드롭다운", giveSelects.length === 2 && giveSelects[1].type === 6);
  assert("  └ 명단이 아니라 서버의 아무 역할이나", giveSelects[1].custom_id === "role:grant", giveSelects[1].custom_id);
  assert(
    "  └ 지금 가진 것이 골라진 채로",
    JSON.stringify(giveSelects[1].default_values ?? []).includes("r1"),
    JSON.stringify(giveSelects[1].default_values),
  );
  assert(
    "    · 봇이 못 만지는 것은 골라 두지 않음",
    !JSON.stringify(giveSelects[1].default_values ?? []).includes("r3"),
    "골라 두면 풀었을 때 벗기려 들고, 벗길 수가 없다",
  );
  assert("  └ 가진 역할을 칸으로도", bodyOf(give).includes("지금 가진 역할"), bodyOf(give));
  assert(
    "    · 명단은 안 적음",
    !bodyOf(give).includes("열어 준 역할"),
    "명단이 함께 떠 있으면 지금 손대는 것이 둘 중 어느 쪽인지 흐려진다",
  );
  assert("  └ 편 버튼이 파랑", buttonsOf(give)[1].style === 1, String(buttonsOf(give)[1].style));

  // 스물다섯을 넘게 가진 사람은 열지 않는다 — 못 담긴 것이 그 자리에서 벗겨진다.
  const crowded = holder(USER, Array.from({ length: 30 }, (_, i) => `m${i}`));
  for (let i = 0; i < 30; i += 1) roles.set(`m${i}`, role(`m${i}`, `역할${i}`));
  assert("너무 많이 가졌으면 열지 않음", views.tooManyToGrant([crowded]) === true);
  assert("  └ 스물다섯까지는 괜찮음", views.tooManyToGrant([holder(USER, ["r1", "r2"])]) === false);
  // 여럿이면 **모두** 가진 것으로 센다 — 일부만 가진 것은 애초에 안 띄우므로 상관없다.
  assert(
    "  └ 여럿이면 모두 가진 것으로 셈",
    views.tooManyToGrant([crowded, holder(ADMIN, ["r1"])]) === false,
  );
  for (let i = 0; i < 30; i += 1) roles.delete(`m${i}`);
}

// ── 4-1. 여럿을 골랐을 때 ─────────────────────────────────
//
// 드롭다운은 **모두**의 것만 골라 둔 채로 뜬다. 일부의 것을 골라 두면 풀었을 때 그걸 가진
// 사람에게서도 빼고, 안 골라 두면 고른 적 없는 사람에게 붙인다 — 어느 쪽이든 관리자가
// 손대지 않은 것을 바꾸게 된다.
console.log("\n=== 4-1. 여럿을 골랐을 때 ===");
{
  assert("모두의 것", views.shared([["r1", "r2"], ["r1", "r3"]]).join(",") === "r1");
  assert("  └ 일부의 것", views.partly([["r1", "r2"], ["r1", "r3"]]).join(",") === "r2,r3");
  assert("  └ 한 사람이면 그 사람 것 그대로", views.shared([["r1", "r2"]]).join(",") === "r1,r2");
  assert("    · 일부의 것은 없음", views.partly([["r1", "r2"]]).length === 0);

  const A = "666666666666666661";
  const B = "666666666666666662";
  await store.setAllowedRoles(G, A, ["r1", "r2"]);
  await store.setAllowedRoles(G, B, ["r1"]);

  const both = await views.panelView(member(ADMIN), "admin", true, [A, B], "allow");
  const bothSelects = selectsOf(both);

  assert("고른 사람을 모두 띄워 둠", JSON.stringify(bothSelects[0].default_values ?? []).includes(A) && JSON.stringify(bothSelects[0].default_values ?? []).includes(B));
  assert("  └ 본문도 모두 멘션", bodyOf(both).includes(`<@${A}> <@${B}>`), bodyOf(both));
  assert(
    "역할 드롭다운은 모두의 것만 골라 둠",
    JSON.stringify(bothSelects[1].default_values ?? []) === JSON.stringify([{ id: "r1", type: "role" }]),
    JSON.stringify(bothSelects[1].default_values),
  );
  assert("  └ 「모두에게 열린 역할」 로 적음", bodyOf(both).includes("모두에게 열린 역할"), bodyOf(both));
  assert("  └ 일부의 것은 따로", bodyOf(both).includes("일부에게만 열린 역할") && bodyOf(both).includes("<@&r2>"), bodyOf(both));
  assert("    · 건드리지 않는다고 말함", bodyOf(both).includes(speak("_여기 있는 것은 건드리지 않습니다._")), bodyOf(both));

  // 한 사람이면 예전 그대로다 — 「모두」 라는 말도, 「일부」 칸도 없다.
  const one = await views.panelView(member(ADMIN), "admin", true, [A], "allow");
  assert("한 사람이면 「열어 준 역할」", bodyOf(one).includes("열어 준 역할") && !bodyOf(one).includes("모두에게"), bodyOf(one));
  assert("  └ 일부 칸도 없음", !bodyOf(one).includes("일부에게만"), bodyOf(one));

  // 지급/회수도 같은 규칙이다.
  const give = await views.panelView(member(ADMIN), "admin", true, [A, B], "grant", [holder(A, ["r1", "r2"]), holder(B, ["r1"])]);
  assert("지급/회수도 모두 가진 것만 골라 둠", JSON.stringify(selectsOf(give)[1].default_values ?? []).includes("r1") && !JSON.stringify(selectsOf(give)[1].default_values ?? []).includes("r2"));
  assert("  └ 일부만 가진 것은 따로", bodyOf(give).includes("일부만 가진 역할"), bodyOf(give));

  await store.setAllowedRoles(G, A, []);
  await store.setAllowedRoles(G, B, []);
}

// ── 4-2. 대상은 패널의 유저 드롭다운에서 읽는다 ────────────
//
// 스물다섯 명의 id 는 customId 100자에 안 들어간다. 그리고 관리자가 보고 있는 사람과 손대는
// 사람이 갈라지면 안 된다 — 드롭다운에 띄운 사람이 곧 대상이다.
console.log("\n=== 4-2. 대상은 드롭다운에서 ===");
{
  const handler = await import(`${DIST}/components/role.js`);
  const many = Array.from({ length: 25 }, (_, i) => `7777777777777777${String(i).padStart(2, "0")}`);

  const view = await views.panelView(member(ADMIN), "admin", true, many, "allow");
  const json = jsonOf(view);

  assert(
    "customId 에 사람을 싣지 않음",
    JSON.stringify(json).match(/"custom_id":"[^"]*"/gu).every((found) => found.length < 100 && !found.includes("7777")),
    "스물다섯 명을 실으면 100자를 넘는다",
  );
  assert(
    "메시지에서 그대로 읽어 냄",
    handler.pickedUsers({ components: [buildContainer(view)] }).join(",") === many.join(","),
  );
  assert("  └ 홈이면 아무도 없음", handler.pickedUsers({ components: [buildContainer(await views.panelView(member(ADMIN), "admin", true, [], null))] }).length === 0);
  assert(
    "  └ 다른 드롭다운은 안 읽음",
    handler.pickedUsers({ components: [buildContainer(await views.panelView(member(USER, ["r1"]), "user", false))] }).length === 0,
    "유저 패널의 역할 드롭다운을 대상으로 읽으면 안 된다",
  );

  const source = read("src/components/role.ts");
  assert("버튼·역할 드롭다운은 메시지에서 대상을 찾음", (source.match(/const targetIds = targetsOf\(interaction\);/gu) ?? []).length === 3);
  assert("  └ 못 찾으면 다시 고르라고", source.includes("유저를 다시 골라 주세요"));
}

// ── 5. 유저 패널 ───────────────────────────────────────────
console.log("\n=== 5. 유저 패널 ===");
{
  const view = await views.panelView(member(USER, ["r1"]), "user", false);
  const selects = selectsOf(view);

  assert("역할 드롭다운이 하나", selects.length === 1, String(selects.length));
  assert("  └ 글자 드롭다운 (명단 안에서만 고르게)", selects[0].type === 3, String(selects[0].type));
  assert(
    "  └ 열어 준 것만 담김",
    selects[0].options.map((o) => o.value).join(",") === "r1,r2",
    JSON.stringify(selects[0].options.map((o) => o.value)),
  );
  assert("  └ 지금 가진 것이 골라진 채로", selects[0].options.find((o) => o.value === "r1")?.default === true);
  assert("    · 안 가진 것은 안 골라짐", selects[0].options.find((o) => o.value === "r2")?.default !== true);
  assert("  └ 하나도 안 고르고 낼 수 있음", selects[0].min_values === 0, "그래야 전부 벗을 수 있다");

  assert("가진 것을 멘션으로", bodyOf(view).includes("지금 가진 것"), bodyOf(view));
  assert("  └ 관리자가 아니면 패널 전환 버튼도 없음", accessoryOf(view) === undefined);

  // 열어 준 것이 없으면 드롭다운을 만들지 않는다 — 빈 드롭다운을 눌러 보게 두지 않는다.
  const empty = await views.panelView(member("444444444444444444"), "user", false);
  assert("열어 준 게 없으면 드롭다운도 없음", selectsOf(empty).length === 0);
  assert("  └ 그 말을 본문이 함", bodyOf(empty).includes(speak("아직 열어 준 역할이 없습니다. 관리자에게 말해 주세요.")), bodyOf(empty));
}

// ── 6. 권한 ────────────────────────────────────────────────
//
// 유저 쪽에 권한을 묻는 줄이 하나라도 들어가면 이 시스템은 있으나 마나 한 것이 된다.
console.log("\n=== 6. 권한 ===");
{
  const handler = read("src/components/role.ts");
  const toggle = handler.slice(handler.indexOf("async function toggle"), handler.indexOf("async function applyRoles"));

  assert("관리자 쪽은 권한을 봄", handler.includes("if (await denyNonAdmin(interaction)) return;"));
  assert(
    "  └ 유저 쪽은 안 봄",
    !toggle.includes("denyNonAdmin"),
    "권한을 물으면 권한 없이 쓰라고 만든 것이 아니게 된다",
  );
  assert(
    "드롭다운 값을 그대로 믿지 않음",
    toggle.includes("roles.some((role) => role.id === id)"),
    "명단을 안 보면 흉내 낸 값으로 아무 역할이나 붙일 수 있다",
  );
  assert(
    "열어 주지 않은 역할은 손대지 않음",
    handler.includes("열어 주지 않은 역할은 손대지 않는다"),
    "다른 데서 받은 역할까지 벗기면 남의 것을 건드리는 셈이다",
  );
  assert("패널 전환도 다시 확인", handler.includes("isPanelKind(target) && admin"));

  // 「지급/회수」 는 관리자만. 그리고 봇이 못 만지는 역할은 건드리지 않는다.
  const give = handler.slice(handler.indexOf("async function grant("), handler.indexOf("async function toggle("));
  assert("지급/회수도 관리자만", give.includes("if (await denyNonAdmin(interaction)) return;"));
  assert("  └ 뺄 수 있는 것만 뺌", give.includes("manageableHeld(target)"));
  assert("  └ 붙일 때도 만질 수 있는지 봄", give.includes("canManageId(guild, id)"));
  assert(
    "  └ 못 만지는 것은 따로 적음",
    give.includes("const stuck = picked.filter("),
    "말없이 무시하면 왜 안 붙었는지 알 길이 없다",
  );

  // 한 번 고르고 끝나는 화면이 아니어야 한다 — 켜고 끄기는 여러 번 한다.
  assert(
    "고친 뒤에도 드롭다운이 남음",
    toggle.includes("await replaceView(interaction, await panelView("),
    "알림으로 덮으면 한 번 쓰고 끝나는 화면이 된다",
  );
  assert("  └ 결과는 따로 냄", toggle.includes("await aside("));

  // 여럿에게 역할을 붙였다 떼면 3초를 넘길 수 있다. 먼저 받았다고 답해 둬야 한다.
  assert("지급/회수는 먼저 받았다고 답함", give.indexOf("await interaction.deferUpdate();") < give.indexOf("applyRoles("));

  // 권한을 열어 주면 그 역할을 바로 붙여 둔다. 닫는다고 떼지는 않는다.
  const allowBody = handler.slice(handler.indexOf("async function allow("), handler.indexOf("async function grant("));
  assert("권한을 열면 바로 붙여 둠", allowBody.includes("await applyRoles(target, give, [])"), "열어만 두면 받은 사람이 직접 켜야 비로소 가진다");
  assert("  └ 새로 연 것만, 봇이 만질 수 있는 것만", allowBody.includes("const opened = usable"));
  assert("  └ 이미 가진 사람은 그대로", allowBody.includes("opened.filter((role) => !target.roles.cache.has(role.id))"));
  assert(
    "  └ 닫았다고 떼지는 않음",
    !/applyRoles\(target, [^,]+, (?!\[\])/u.test(allowBody),
    "닫는 것은 「스스로 못 만진다」 이지 「빼앗는다」 가 아니다",
  );
  assert("  └ 이것도 먼저 받았다고 답함", allowBody.indexOf("await interaction.deferUpdate();") < allowBody.indexOf("applyRoles("));
  assert("  └ 다 되면 따로 알리지 않음 (패널이 이미 보여 줌)", allowBody.includes("if (problems === 0) return;"));
  assert("  └ 못 한 것이 있을 때만 알림", allowBody.includes("없던 사람에게는 바로 붙여 두었습니다"));
  assert("  └ 켜고 끄기도", toggle.indexOf("await interaction.deferUpdate();") < toggle.indexOf("applyRoles("));
  assert("  └ 받아 둔 것은 고쳐서 답함", handler.includes("await interaction.editReply(editResponse(view));"));
  assert(
    "  └ 다시 그린 드롭다운이 새 상태를 비춤",
    read("src/roles/panels.ts").includes("if (held.includes(role.id)) option.setDefault(true);"),
  );
  assert("붙이지 못해도 나머지는 계속", handler.includes("failed.push(role)"));
}

finish();
