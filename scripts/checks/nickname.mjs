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

finish();
