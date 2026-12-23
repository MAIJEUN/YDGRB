import { classify, previousTag, readCommits, stripTrailers } from "./release-notes.mjs";

/**
 * 배포 상황을 디스코드 웹훅으로 알린다.
 *
 *   node scripts/notify-discord.mjs start
 *       진행중(노랑) 알림을 올리고 `message_id=<id>` 를 출력한다.
 *
 *   node scripts/notify-discord.mjs finish <success|failure|cancelled> [버전] [메시지 id]
 *       같은 메시지를 결과 색으로 고친다. id 가 없으면 새 메시지를 올린다.
 *
 *   node scripts/notify-discord.mjs preview [success|failure|cancelled|progress] [버전]
 *       웹훅에 보내지 않고 만들어질 임베드를 JSON 으로 찍는다 (로컬에서 모양 확인용).
 *
 * **이번 배포에 들어간 커밋을 전부** 보여 준다 — 지난 릴리스 이후의 커밋을 릴리스 설명과
 * 같은 분류(추가 · 수정 · 변경 · 제거 · 기타)로 묶고, 본문도 함께 싣는다. 한 번에 여러 커밋을
 * 올려도 마지막 하나만 보이지 않게.
 *
 * 디스코드 임베드 설명은 4096자가 한계다. 넘치면 본문부터 빼고, 그래도 넘치면 뒤쪽 항목을
 * 「그 밖에 n건」 으로 줄인다. 그때는 전문을 볼 수 있는 링크(릴리스 · 비교 화면)를 붙인다.
 *
 * 봇 출력과 같은 색 규칙을 따른다 — 초록(완료) · 노랑(진행 중 · 취소) · 빨강(실패).
 * footer 에는 이름만 넣는다(프로필 사진은 쓰지 않는다).
 *
 * 알림이 실패해도 배포 자체를 실패로 만들지 않는다. 경고만 남기고 0 으로 끝낸다.
 */

const COLOR = {
  success: 0x57f287, // 초록 — 끝났다
  progress: 0xfee75c, // 노랑 — 도는 중이거나 온전히 끝나지 못했다 (취소)
  failure: 0xed4245, // 빨강 — 실패했다
};

/** 결과마다의 색. 취소는 실패가 아니라 「온전히 끝나지 못한 것」 이라 노랑이다. */
const STATE_COLOR = {
  progress: COLOR.progress,
  success: COLOR.success,
  cancelled: COLOR.progress,
  failure: COLOR.failure,
};

const TITLE = {
  progress: "배포 진행 중",
  success: "배포 완료",
  failure: "배포 실패",
  cancelled: "배포 취소됨",
};

/** 워크플로 단계 id → 사람이 읽는 이름. 실패했을 때 어디서 멈췄는지 적는다. */
const STEP_LABEL = {
  install: "의존성 설치",
  typecheck: "타입 검사",
  build: "빌드",
  checks: "검사",
  version: "버전 계산",
  bundle: "릴리스 묶음 만들기",
  notes: "릴리스 설명 만들기",
  release: "릴리스 생성",
};

/** 임베드 설명 한계(4096)보다 조금 짧게 — 링크 한 줄을 붙일 자리를 남긴다. */
const MAX_DESCRIPTION = 3900;
/** 커밋 하나의 본문은 이만큼까지만. 길면 줄이고 「…」 를 단다. */
const MAX_BODY_LINES = 6;
const MAX_LINE = 180;

function env(name, fallback = "") {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

const repository = env("GITHUB_REPOSITORY", "(로컬)");
const serverUrl = env("GITHUB_SERVER_URL", "https://github.com");
const sha = env("GITHUB_SHA");
const actor = env("GITHUB_ACTOR", "unknown");
const runId = env("GITHUB_RUN_ID");

function url(path) {
  return `${serverUrl}/${repository}/${path}`;
}

function link(text, path) {
  return `[${text}](${url(path)})`;
}

// ─────────────────────────────────────────────────────────────
// 변경 목록
// ─────────────────────────────────────────────────────────────

const SECTION_ORDER = ["추가", "수정", "변경", "제거", "기타"];

/** 이번 배포의 커밋을 분류별로. 오래된 것이 위로 오게 뒤집는다 (git log 는 최근 것이 먼저). */
function changes(version) {
  const commits = readCommits(previousTag(version)).reverse();
  const grouped = new Map();

  for (const commit of commits) {
    const { section, title } = classify(commit.subject);
    if (title === "") continue;

    const items = grouped.get(section) ?? [];
    items.push({ title, body: stripTrailers(commit.body) });
    grouped.set(section, items);
  }

  return {
    // 한 커밋이 설명을 여럿 더했을 수 있다. 커밋 수는 커밋으로 센다.
    count: new Set(commits.map((commit) => commit.sha)).size,
    sections: SECTION_ORDER.filter((name) => grouped.has(name)).map((name) => ({
      name,
      items: grouped.get(name),
    })),
  };
}

/** 마크다운 링크나 굵게가 깨지지 않게 — 커밋 제목에 `*` `_` 가 들어갈 수 있다. */
function escape(text) {
  return text.replaceAll(/([\\*_~`|>])/gu, "\\$1");
}

function clip(line) {
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

/** 본문을 인용으로. 길면 앞쪽만. 빈 줄은 건너뛴다 — 임베드에서는 칸만 벌어진다. */
function quoteBody(body) {
  const lines = body
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");
  if (lines.length === 0) return [];

  const shown = lines.slice(0, MAX_BODY_LINES).map((line) => `> ${escape(clip(line))}`);
  if (lines.length > MAX_BODY_LINES) shown.push("> …");
  return shown;
}

/**
 * 변경 목록을 설명 한 덩어리로. 한계를 넘으면 본문을 빼고, 그래도 넘으면 뒤를 줄인다.
 *
 * 돌려주는 `trimmed` 가 참이면 전문을 보러 갈 링크를 붙여야 한다.
 */
function describeChanges(list) {
  const render = (withBodies) => {
    const lines = [];
    for (const section of list.sections) {
      if (lines.length > 0) lines.push("");
      lines.push(`**${section.name}**`);
      for (const item of section.items) {
        lines.push(`- ${escape(item.title)}`);
        if (withBodies) lines.push(...quoteBody(item.body));
      }
    }
    return lines.join("\n");
  };

  const full = render(true);
  if (full.length <= MAX_DESCRIPTION) return { text: full, trimmed: false };

  const titles = render(false);
  if (titles.length <= MAX_DESCRIPTION) return { text: titles, trimmed: true };

  // 제목만으로도 넘친다 — 들어가는 데까지만 싣고 나머지는 개수로.
  const total = list.sections.reduce((sum, section) => sum + section.items.length, 0);
  const lines = [];
  let shown = 0;

  for (const section of list.sections) {
    const header = `${lines.length > 0 ? "\n" : ""}**${section.name}**`;
    for (const [index, item] of section.items.entries()) {
      const next = [...(index === 0 ? [header] : []), `- ${escape(clip(item.title))}`].join("\n");
      if (lines.join("\n").length + next.length + 40 > MAX_DESCRIPTION) {
        lines.push("", `_그 밖에 ${total - shown}건_`);
        return { text: lines.join("\n"), trimmed: true };
      }
      lines.push(next);
      shown += 1;
    }
  }

  return { text: lines.join("\n"), trimmed: true };
}

// ─────────────────────────────────────────────────────────────
// 임베드
// ─────────────────────────────────────────────────────────────

/** 실패한 단계. 워크플로가 `STEPS` 로 `toJSON(steps)` 를 넘겨 준다. */
function failedStep() {
  try {
    const steps = JSON.parse(env("STEPS", "{}"));
    const failed = Object.entries(steps).find(([, step]) => step?.outcome === "failure");
    return failed === undefined ? undefined : (STEP_LABEL[failed[0]] ?? failed[0]);
  } catch {
    return undefined;
  }
}

/** `3분 12초` 꼴. */
function elapsed(ms) {
  const seconds = Math.max(Math.round(ms / 1000), 0);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds}초` : `${minutes}분 ${seconds % 60}초`;
}

/**
 * @param {"progress"|"success"|"failure"|"cancelled"} state
 * @param {string | undefined} version
 * @param {number | undefined} startedAt 시작 알림이 올라간 시각 (걸린 시간을 재려고)
 */
function buildEmbed(state, version, startedAt) {
  const released = state === "success" && version !== undefined && version !== "";
  const releaseUrl = released ? url(`releases/tag/${version}`) : undefined;

  const list = changes(version);
  const described = describeChanges(list);
  const since = previousTag(version);

  // 변경 범위 — 지난 릴리스부터 이번 커밋까지. 비교 화면에서 전문과 diff 를 함께 본다.
  const compare =
    since !== undefined && sha !== "" ? `compare/${since}...${sha}` : sha !== "" ? `commit/${sha}` : undefined;

  const description = [
    described.text === "" ? "_기록된 변경 내역이 없습니다._" : described.text,
    ...(described.trimmed
      ? ["", releaseUrl !== undefined ? `[전문은 릴리스에서](${releaseUrl})` : compare === undefined ? "" : link("전문은 비교 화면에서", compare)]
      : []),
  ]
    .join("\n")
    .trimEnd();

  const fields = [];

  if (released) fields.push({ name: "버전", value: `[\`${version}\`](${releaseUrl})`, inline: true });
  fields.push({ name: "커밋", value: `${list.count}건`, inline: true });
  if (compare !== undefined) {
    const range = since === undefined ? `\`${sha.slice(0, 7)}\`` : `\`${since}\` → \`${sha.slice(0, 7)}\``;
    fields.push({ name: "범위", value: `[${range}](${url(compare)})`, inline: true });
  }

  if (state === "failure") {
    const step = failedStep();
    if (step !== undefined) fields.push({ name: "멈춘 단계", value: `**${step}**`, inline: true });
  }

  if (state !== "progress" && startedAt !== undefined) {
    fields.push({ name: "걸린 시간", value: elapsed(Date.now() - startedAt), inline: true });
  }

  if (runId !== "") fields.push({ name: "실행 로그", value: link(`#${runId}`, `actions/runs/${runId}`), inline: true });

  return {
    color: STATE_COLOR[state] ?? COLOR.failure,
    // 버전이 나왔으면 제목에 싣는다 — 알림 목록에서 무엇이 나갔는지 바로 보인다.
    title: released ? `YDGRB${version} ${TITLE.success}` : (TITLE[state] ?? TITLE.failure),
    url: releaseUrl,
    description,
    fields,
    footer: { text: `@${actor}` },
    timestamp: new Date().toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────
// 보내기
// ─────────────────────────────────────────────────────────────

async function request(target, method, embed) {
  const response = await fetch(target, {
    method,
    headers: { "content-type": "application/json" },
    // 커밋 제목에 @everyone 같은 것이 섞여도 아무도 울리지 않게.
    body: embed === undefined ? undefined : JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
  });

  if (!response.ok) {
    throw new Error(`${method} ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }

  return response.json();
}

/** 시작 알림이 올라간 시각. 못 읽으면 undefined — 걸린 시간 칸만 빠진다. */
async function startedAtOf(webhook, messageId) {
  try {
    const message = await request(`${webhook}/messages/${messageId}`, "GET");
    const at = Date.parse(message.timestamp);
    return Number.isNaN(at) ? undefined : at;
  } catch {
    return undefined;
  }
}

async function main() {
  const [command, status, version, messageId] = process.argv.slice(2);

  if (command === "preview") {
    const state = status ?? "success";
    process.stdout.write(`${JSON.stringify(buildEmbed(state, version, Date.now() - 95_000), null, 2)}\n`);
    return;
  }

  const webhook = env("DISCORD_WEBHOOK_URL");
  if (webhook === "") {
    console.warn("DISCORD_WEBHOOK_URL 이 없어 알림을 건너뜁니다.");
    return;
  }

  if (command === "start") {
    // wait=true 를 붙여야 응답으로 메시지 정보를 돌려준다 (나중에 이 메시지를 고치기 위해).
    const message = await request(`${webhook}?wait=true`, "POST", buildEmbed("progress"));
    process.stdout.write(`message_id=${message.id}\n`);
    return;
  }

  if (command !== "finish") {
    throw new Error(`알 수 없는 명령: ${command ?? "(없음)"}`);
  }

  const hasMessage = messageId !== undefined && messageId !== "";
  const startedAt = hasMessage ? await startedAtOf(webhook, messageId) : undefined;
  const embed = buildEmbed(status ?? "failure", version, startedAt);

  if (hasMessage) {
    await request(`${webhook}/messages/${messageId}`, "PATCH", embed);
    return;
  }

  // 시작 알림이 실패했거나 id 를 못 받은 경우 — 결과만 새로 올린다.
  await request(webhook, "POST", embed);
}

try {
  await main();
} catch (error) {
  console.warn(`디스코드 알림 실패: ${error instanceof Error ? error.message : String(error)}`);
}
