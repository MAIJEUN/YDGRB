import { TimestampStyles, time } from "discord.js";
import { speak } from "./ui/tone.js";

/**
 * 시간 입력과 시간 출력을 한곳에서 다룬다.
 *
 * **입력** — 일 · 시간 · 분 · 초로 적는다. 단위를 안 쓰면 초로 본다.
 *   `1일 4시간 45초` → 100845초
 *   `64`            → 64초 (= 1분 4초)
 *
 * **출력** — 시각이나 남은 시간은 반드시 디스코드 타임스탬프 마크다운으로 낸다.
 * 문자열로 직접 적으면 보는 사람의 시간대가 반영되지 않는다.
 */

const SECOND = 1;
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 안전장치 — 이보다 길게 적으면 이 값으로 줄인다. */
export const MAX_DURATION_SECONDS = 365 * DAY;

const UNIT_SECONDS: Record<string, number> = {
  일: DAY,
  d: DAY,
  day: DAY,
  days: DAY,

  시간: HOUR,
  시: HOUR,
  h: HOUR,
  hour: HOUR,
  hours: HOUR,

  분: MINUTE,
  m: MINUTE,
  min: MINUTE,
  mins: MINUTE,
  minute: MINUTE,
  minutes: MINUTE,

  초: SECOND,
  s: SECOND,
  sec: SECOND,
  secs: SECOND,
  second: SECOND,
  seconds: SECOND,
};

// 긴 단위를 먼저 적어야 한다 — `시간` 보다 `시` 가 앞에 오면 "4시간" 이 "4시" + "간" 으로 잘린다.
const TOKEN =
  /(\d+)\s*(일|시간|시|분|초|days?|hours?|minutes?|mins?|seconds?|secs?|[dhms])?/giu;

export type DurationResult =
  | { readonly ok: true; readonly seconds: number }
  | { readonly ok: false; readonly reason: "empty" | "invalid" | "zero" };

/**
 * 사람이 적은 기간을 초로 바꾼다.
 *
 * 알 수 없는 글자가 섞여 있으면 조용히 무시하지 않고 형식 오류로 돌려준다 —
 * `1일 4시간` 을 `1일 4시` 로 잘못 읽어 엉뚱한 시간에 풀리는 것이 더 나쁘다.
 *
 * 너무 길게 적은 것은 거절하지 않고 [MAX_DURATION_SECONDS] 로 줄인다 — 뜻은 분명하니
 * 다시 적게 하는 것보다 한계까지 걸어 주는 편이 낫다. 쓰는 곳마다 한계가 따로 있으면
 * 거기서 한 번 더 줄인다 (타임아웃 28일 같은).
 */
export function parseDuration(input: string): DurationResult {
  const text = input.trim().toLowerCase();
  if (text === "") return { ok: false, reason: "empty" };

  let total = 0;
  let cursor = 0;
  let found = false;

  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;

    // 토큰 사이에 공백 말고 다른 게 있으면 입력이 잘못된 것이다.
    if (text.slice(cursor, index).trim() !== "") return { ok: false, reason: "invalid" };

    // 자릿수가 아주 많으면 Infinity 가 된다. 그래도 뜻은 「아주 길게」 이므로 아래에서 줄인다.
    const amount = Number.parseInt(match[1] ?? "", 10);
    if (Number.isNaN(amount)) return { ok: false, reason: "invalid" };

    // 단위를 안 적었으면 초.
    const unit = match[2];
    const multiplier = unit === undefined ? SECOND : UNIT_SECONDS[unit];
    if (multiplier === undefined) return { ok: false, reason: "invalid" };

    total += amount * multiplier;
    cursor = index + match[0].length;
    found = true;
  }

  if (!found || text.slice(cursor).trim() !== "") return { ok: false, reason: "invalid" };
  if (total <= 0) return { ok: false, reason: "zero" };

  return { ok: true, seconds: Math.min(total, MAX_DURATION_SECONDS) };
}

/** 형식 오류를 사람이 읽을 수 있게. */
export function describeDurationError(reason: Exclude<DurationResult, { ok: true }>["reason"]): string {
  switch (reason) {
    case "empty":
      return speak("기간을 입력해 주세요.");
    case "zero":
      return speak("기간은 0보다 커야 해요.");
    case "invalid":
      return speak("기간 형식을 알 수 없어요. `1일 4시간 45초` 처럼 적거나, 숫자만 쓰면 초로 봅니다 (`64` = 1분 4초).");
  }
}

/**
 * 초를 `1일 4시간 45초` 형태로. 0 인 단위는 생략한다.
 *
 * **입력한 기간을 그대로 되돌려 줄 때만 쓴다.** 언제 일어나는지 · 얼마나 남았는지는
 * 아래 타임스탬프 마크다운 함수로 낸다 — 이건 시각이 아니라 길이라서 갱신되지 않는다.
 */
export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0초";

  const parts: string[] = [];
  let rest = Math.floor(seconds);

  for (const [unit, size] of [
    ["일", DAY],
    ["시간", HOUR],
    ["분", MINUTE],
    ["초", SECOND],
  ] as const) {
    const value = Math.floor(rest / size);
    if (value > 0) parts.push(`${value}${unit}`);
    rest -= value * size;
  }

  return parts.join(" ");
}

// ─────────────────────────────────────────────────────────────
// 한국 날짜
//
// 「하루」를 세는 기준은 언제나 한국 날짜다. 서버가 어느 시간대에 있든 같은 값이 나온다.
// ─────────────────────────────────────────────────────────────

/**
 * 한국 날짜를 뽑는 포매터. en-CA 는 YYYY-MM-DD 로 내준다.
 *
 * **한 번만 만든다.** `toLocaleDateString(…, { timeZone })` 은 부를 때마다 포매터를 새로
 * 지어서 한 번에 수십 µs 가 든다 — 소원권 역사처럼 수천 줄의 날짜를 뽑는 곳에서는 그게
 * 이벤트 루프를 수백 ms 붙잡는다. 내놓는 값은 똑같다.
 */
const SEOUL_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" });

/** `2026-07-31` 형태의 한국 날짜. */
export function dateKey(at: Date = new Date()): string {
  return SEOUL_DATE.format(at);
}

/** 어제 날짜. 출헉이 연속인지 판단할 때 쓴다. */
export function previousDateKey(today: string): string {
  const [year, month, day] = today.split("-").map(Number);
  // UTC 로 만들어 계산해야 서머타임 같은 것에 흔들리지 않는다.
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  date.setUTCDate(date.getUTCDate() - 1);

  return date.toISOString().slice(0, 10);
}

/**
 * 날짜 하나를 글자로 — `2026년 8월 17일 (월)`
 *
 * **여기만 날짜를 글자로 낸다.** 드롭다운 항목에는 마크다운이 먹지 않아 타임스탬프를 쓸
 * 수 없다. 화면 본문에서는 여전히 `at()` 을 쓴다.
 *
 * 기준은 이 봇의 하루와 같은 한국 날짜다 — `dateKey` 가 준 것을 그대로 읽는다.
 */
export function dayLabel(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);

  // UTC 로 만들어 요일만 뽑는다. 한국 날짜를 그대로 옮긴 것이라 시간대를 다시 태우면 밀린다.
  const weekday = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("ko-KR", {
    weekday: "short",
    timeZone: "UTC",
  });

  return `${year}년 ${month}월 ${day}일 (${weekday})`;
}

/**
 * 그 날짜를 가리키는 시각 — **한국 낮 열두 시.**
 *
 * 화면 안에서는 날짜도 타임스탬프 마크다운으로 낸다. 자정을 고르면 시간대가 조금만 밀려도
 * 보는 사람에게 하루 전으로 나오므로, 어느 시간대에서 봐도 같은 날이 되는 한낮을 고른다.
 */
export function dayStamp(date: string): Date {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  // 한국은 UTC+9 이므로 낮 열두 시는 UTC 세 시다.
  return new Date(Date.UTC(year, month - 1, day, 3));
}

/** 두 시각이 같은 날인지. */
function sameDay(a: Date, b: Date): boolean {
  return dateKey(a) === dateKey(b);
}

// ─────────────────────────────────────────────────────────────
// 출력 — 전부 타임스탬프 마크다운으로
// ─────────────────────────────────────────────────────────────

/** `2026년 7월 25일 오후 6시 12분` 처럼 보는 사람의 시간대로 표시된다. */
export function at(date: Date): string {
  return time(date, TimestampStyles.LongDateTime);
}

/**
 * `2026년 7월 25일` — **날짜만.**
 *
 * 하루를 통째로 가리킬 때 쓴다 (역사의 날짜 머리). `at()` 을 쓰면 뜻 없는 시각이 따라붙는다.
 */
export function day(date: Date): string {
  return time(date, TimestampStyles.LongDate);
}

/** `3시간 후` / `5분 전` — 디스코드가 알아서 계속 갱신해 준다. */
export function countdown(date: Date): string {
  return time(date, TimestampStyles.RelativeTime);
}

/**
 * `오후 6:12` — 날짜 없이 시각만.
 *
 * 로그처럼 여러 줄을 늘어놓을 때 쓴다. 긴 형식을 줄마다 붙이면 글자 수가 감당이 안 된다.
 */
export function clock(date: Date): string {
  return time(date, TimestampStyles.ShortTime);
}

/**
 * 언제인지 알려 주는 기본 표기.
 *
 * **날짜가 바뀌지 않으면 남은 시간만** 적는다 — `3시간 후`
 * 날짜가 바뀌면 시각도 함께 — `2026년 7월 25일 오후 6시 12분 (3시간 후)`
 *
 * 오늘 안에 끝나는 일에까지 날짜를 붙이면 한 줄이 화면을 가로지르는데, 정작 읽는 사람이
 * 알고 싶은 것은 「얼마나 남았나」 하나다. 날짜가 넘어갈 때만 날짜가 정보가 된다.
 *
 * 기준은 **한국 날짜**다. 보는 사람의 시간대마다 다르게 그릴 수는 없다 —
 * 어느 쪽을 고르든 한쪽은 어긋나므로, 이 봇이 쓰는 하루와 같은 기준으로 맞춘다.
 */
export function atWithCountdown(date: Date): string {
  return sameDay(date, new Date()) ? countdown(date) : `${at(date)} (${countdown(date)})`;
}
