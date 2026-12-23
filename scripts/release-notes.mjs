import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * 지난 릴리스 이후의 커밋으로 릴리스 설명을 만든다.
 *
 * 커밋 메시지는 짧은 영어 한 줄이고, 사람이 읽을 설명은 `CHANGES.md` 에 적는다. 커밋이
 * 거기에 **새로 더한 항목**이 그 커밋의 설명이다. 더한 것이 없으면 커밋 메시지를 그대로 쓴다.
 *
 *   ### 수정: 소원권 수락/거절 시 이미지 소멸 수정 — wish.ts:520 (decideWish)
 *   (빈 줄)
 *   증상: 수락/거절 버튼을 누르면 이미지가 즉시 사라짐.
 *   원인: attachment:// 는 그 요청에 올라가는 파일만 가리킬 수 있는데 …
 *   해결: 편집할 때 embeds/attachments 를 아예 보내지 않도록 …
 *
 * 결과:
 *
 *   ## 수정
 *   - `소원권 수락/거절 시 이미지 소멸 수정 — wish.ts:520 (decideWish)`
 *   > 증상: …
 *   > 원인: …
 *   > 해결: …
 *
 * 제목의 `분류:` 접두사로 묶인다. 접두사가 없으면 「기타」로 간다.
 *
 * 버전 제목(`# YDGRB2026.725.0`)은 넣지 않는다 — GitHub 릴리스 화면이 이미 제목으로 보여 준다.
 */

const SECTIONS = [
  { title: "추가", aliases: ["추가", "신규", "feat", "add"] },
  { title: "수정", aliases: ["수정", "버그", "fix", "bugfix"] },
  { title: "변경", aliases: ["변경", "개선", "change", "refactor"] },
  { title: "제거", aliases: ["제거", "삭제", "remove"] },
];

const OTHER = "기타";

// git log 를 파싱하기 위한 구분자.
// 본문에 줄바꿈이 들어가므로 눈에 보이지 않는 제어문자를 쓴다 (US = 제목/본문, RS = 커밋 사이).
const UNIT = String.fromCharCode(0x1f);
const RECORD = String.fromCharCode(0x1e);

/** 커밋 제목을 분류와 실제 제목으로 나눈다. */
export function classify(subject) {
  const trimmed = subject.trim();
  const match = /^([^:：]{1,12})[:：]\s*(.+)$/u.exec(trimmed);
  if (match === null) return { section: OTHER, title: trimmed };

  const prefix = match[1].trim().toLowerCase();
  const found = SECTIONS.find((section) => section.aliases.includes(prefix));

  return found === undefined
    ? { section: OTHER, title: trimmed }
    : { section: found.title, title: match[2].trim() };
}

/**
 * git 트레일러 — 커밋 끝에 붙는 기계용 줄 (`Co-Authored-By:` · `Signed-off-by:` · …).
 * 릴리스 설명에는 필요 없다.
 *
 * 이름을 하나하나 적어 두면 처음 보는 트레일러(`Claude-Session:` 같은)가 그대로 새어 나온다.
 * 그래서 git 이 트레일러를 알아보는 방식을 따른다 — **본문 맨 끝 문단**의 모든 줄이
 * `영문-이름: 값` 꼴이면 그 문단이 트레일러다.
 *
 * 한글 라벨(`증상:` `원인:` `해결:`)은 영문 이름이 아니라서 걸리지 않는다. 끝 문단에
 * 섞여 있으면 그 문단은 트레일러가 아니다.
 */
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*:\s/u;

export function stripTrailers(body) {
  const lines = body.split(/\r?\n/u);

  // 끝의 빈 줄을 걷고, 마지막 문단의 시작을 찾는다.
  while (lines.length > 0 && lines.at(-1).trim() === "") lines.pop();
  let start = lines.length;
  while (start > 0 && lines[start - 1].trim() !== "") start -= 1;

  const last = lines.slice(start);
  if (last.length > 0 && last.every((line) => TRAILER.test(line.trim()))) lines.splice(start);

  return lines.join("\n").trimEnd();
}

/** 본문을 인용문으로 바꾼다. 빈 줄도 `>` 로 이어야 인용이 중간에 끊기지 않는다. */
function quote(body) {
  // 앞뒤의 **빈 줄**만 걷는다. trim() 을 쓰면 첫 줄의 들여쓰기까지 지워져 그 줄만 어긋난다.
  return body
    .replace(/^(?:[ \t]*\r?\n)+/u, "")
    .trimEnd()
    .split(/\r?\n/u)
    .map((line) => (line.trim() === "" ? ">" : `> ${line.trimEnd()}`));
}

export function buildNotes(commits) {
  const grouped = new Map();

  for (const commit of commits) {
    const { section, title } = classify(commit.subject);
    if (title === "") continue;

    const items = grouped.get(section) ?? [];
    items.push({ title, body: stripTrailers(commit.body) });
    grouped.set(section, items);
  }

  const lines = [];

  for (const section of [...SECTIONS.map((entry) => entry.title), OTHER]) {
    const items = grouped.get(section);
    if (items === undefined) continue;

    lines.push(`## ${section}`, "");

    for (const item of items) {
      lines.push(`- \`${item.title}\``);
      if (item.body.trim() !== "") lines.push(...quote(item.body));
      lines.push("");
    }
  }

  if (grouped.size === 0) lines.push("_기록된 변경 내역이 없습니다._");

  return `${lines.join("\n").trimEnd()}\n`;
}

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** 사람이 읽을 설명을 적는 파일. 저장소 뿌리에 있다. */
export const CHANGES_FILE = "CHANGES.md";

/** `### 분류: 제목` 마다 한 항목. 첫 항목 앞의 머리말은 버린다. */
export function parseChanges(text) {
  const entries = [];

  for (const line of text.split(/\r?\n/u)) {
    const heading = /^### (.+)$/u.exec(line);
    if (heading !== null) entries.push({ subject: heading[1].trim(), lines: [] });
    else entries.at(-1)?.lines.push(line);
  }

  return entries.map(({ subject, lines }) => ({ subject, body: lines.join("\n").trimEnd() }));
}

function changesAt(revision) {
  try {
    return parseChanges(git(["show", `${revision}:${CHANGES_FILE}`]));
  } catch {
    return []; // 그 커밋에는 아직 파일이 없다 (첫 커밋이라 부모가 없을 때도).
  }
}

/**
 * 그 커밋이 새로 더한 항목. 제목으로 견준다 — 이미 있던 항목의 본문만 다듬은 것은
 * 새 소식이 아니다.
 */
function addedChanges(sha) {
  const before = new Set(changesAt(`${sha}^`).map((entry) => entry.subject));
  return changesAt(sha).filter((entry) => !before.has(entry.subject));
}

/**
 * 가장 최근 태그. 없으면 undefined (첫 릴리스).
 *
 * `exclude` 는 이번에 막 붙인 태그 — 릴리스를 만든 **뒤에** 부르면(배포 결과 알림) 그 태그가
 * 가장 최근 것으로 잡혀 범위가 비어 버린다.
 */
export function previousTag(exclude) {
  const args = ["describe", "--tags", "--abbrev=0"];
  if (exclude !== undefined && exclude !== "") args.push(`--exclude=${exclude}`);

  try {
    return git(args).trim();
  } catch {
    return undefined;
  }
}

/**
 * 지난 태그 이후의 변경. 병합 커밋은 뺀다.
 *
 * 커밋 하나가 `CHANGES.md` 에 항목을 여럿 더했으면 그 수만큼 나온다. 커밋 수는 `sha` 로 센다.
 */
export function readCommits(since = previousTag()) {
  const range = since === undefined ? "HEAD" : `${since}..HEAD`;

  let raw;
  try {
    raw = git(["log", range, "--no-merges", `--format=%H${UNIT}%s${UNIT}%b${RECORD}`]);
  } catch {
    return [];
  }

  return raw
    .split(RECORD)
    .map((record) => record.trim())
    .filter((record) => record !== "")
    .flatMap((record) => {
      const [sha, subject, body = ""] = record.split(UNIT);
      const written = addedChanges(sha);
      return written.length === 0
        ? [{ sha, subject: subject.trim(), body }]
        : written.map((entry) => ({ sha, ...entry }));
    });
}

// 직접 실행하면 설명 전문을 출력한다.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(buildNotes(readCommits()));
}
