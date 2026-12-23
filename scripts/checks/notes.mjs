// 릴리스 설명 — 커밋은 짧게 두고, 설명은 CHANGES.md 에서 가져오는지.
//
// 임시 저장소에 커밋을 실제로 쌓아 본다. 여기가 틀리면 알림이 조용히 비거나, 지난번에
// 나간 설명이 배포할 때마다 다시 나간다.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, finish } from "./_harness.mjs";
import { buildNotes, parseChanges, readCommits } from "../release-notes.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "notes-"));
process.chdir(dir);

const git = (...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

let step = 0;
/** `changes` 를 주면 CHANGES.md 를 그 내용으로 바꿔 같은 커밋에 담는다. */
function commit(message, changes) {
  step += 1;
  writeFileSync("code.txt", String(step));
  if (changes !== undefined) writeFileSync("CHANGES.md", `# 바뀐 것\n\n머리말\n\n${changes}`);
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

const OLD = "### 추가: 옛 소식 — a.ts\n\n예전 설명\n";
const FIX = "### 수정: 두 번 올라가던 것 — b.ts\n\n증상: 두 번 나왔다.\n\n해결: 한 번만.\n";
const TWO = "### 변경: 하나 — c.ts\n\n하나 설명\n\n### 제거: 둘 — d.ts\n\n둘 설명\n";

git("init", "-q");

console.log("\n=== 1. 첫 커밋 ===");
commit("feat: old news", OLD);
const first = readCommits(undefined);
assert("부모가 없어도 설명을 읽음", first.length === 1 && first[0].subject === "추가: 옛 소식 — a.ts", JSON.stringify(first));
git("tag", "1");

console.log("\n=== 2. 설명을 더한 커밋 ===");
commit("fix: results were posted twice", `${FIX}\n${OLD}`);
const fixed = buildNotes(readCommits("1"));
assert("한국어 제목과 본문이 나감", fixed === "## 수정\n\n- `두 번 올라가던 것 — b.ts`\n> 증상: 두 번 나왔다.\n>\n> 해결: 한 번만.\n", fixed);
assert("  └ 커밋 제목은 안 나감", !fixed.includes("posted twice"), fixed);
assert("  └ 지난 소식은 다시 안 나감", !fixed.includes("옛 소식"), fixed);
git("tag", "2");

console.log("\n=== 3. 설명이 없는 커밋 ===");
commit("fix: typo in a comment");
commit("docs: tidy an old entry", `${FIX}\n${OLD}덧붙임\n`);
const plain = buildNotes(readCommits("2"));
assert("커밋 제목이 그대로 나감", plain.includes("## 수정\n\n- `typo in a comment`"), plain);
assert("본문만 다듬은 것은 새 소식이 아님", plain.includes("- `docs: tidy an old entry`") && !plain.includes("옛 소식"), plain);
git("tag", "3");

console.log("\n=== 4. 한 커밋에 설명 둘 ===");
commit("change: one and two", `${TWO}\n${FIX}\n${OLD}덧붙임\n`);
const both = readCommits("3");
assert("둘 다 나감", both.map((entry) => entry.subject).join() === "변경: 하나 — c.ts,제거: 둘 — d.ts", JSON.stringify(both));
assert("  └ 커밋은 하나로 셈", new Set(both.map((entry) => entry.sha)).size === 1);

console.log("\n=== 5. 읽기 ===");
assert("머리말은 버림", parseChanges("# 바뀐 것\n\n머리말\n").length === 0);
assert("윈도우 줄바꿈도 읽음", parseChanges("### 수정: 가\r\n\r\n나\r\n")[0]?.subject === "수정: 가");

finish();
