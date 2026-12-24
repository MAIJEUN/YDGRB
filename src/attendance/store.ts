import { randomBytes } from "node:crypto";
import path from "node:path";

import { JsonFile } from "../storage/json-file.js";
import { dateKey, previousDateKey } from "../time.js";
import { SHIELD_EVERY } from "./ids.js";

/**
 * 출헉 기록. **서버별로** 따로 센다 (소원권과 같다).
 *
 * 날짜는 한국 날짜 문자열(`2026-07-27`)로 다룬다 — 하루에 한 번이라는 규칙도,
 * 연속 며칠째인지도 "며칠인가" 로만 판단하면 되고, 시각까지 볼 필요가 없다.
 *
 * ## 연속은 「출헉이 올라온 날」 로 센다
 *
 * 관리자가 하루 안 올렸다고 모두의 연속이 끊기면 안 된다 — 그날은 아무도 할 수 없었다.
 * 그래서 출헉이 올라온 날을 `posted` 에 적어 두고, **올라왔는데 안 한 날**만 놓친 날로 본다.
 * 이 기록을 시작하기 전(`trackedSince` 전)의 날은 알 길이 없으니 예전처럼 달력으로 센다.
 *
 * ## 보호권
 *
 * 놓친 날 하루를 메워 연속을 이어 준다. 사람이 쓰지 않는다 — 놓친 것이 드러나는 순간
 * 알아서 쓴다. 드러나는 때는 둘이다.
 *
 *   · **다음 출헉이 올라올 때** — 어제 것을 놓친 사람을 훑어 쓴다 ([`setToday`](#setToday)).
 *     그래야 본인이 다시 오기 전에 DM 으로 알릴 수 있다.
 *   · **본인이 출헉할 때** — 그 사이 봇이 꺼져 있었다든지 해서 못 쓴 것이 남았으면 ([`checkIn`](#checkIn)).
 *
 * 놓친 날이 보호권보다 많으면 메울 수 없으니 **하나도 쓰지 않고** 연속을 끊는다.
 */

export interface AttendanceRecord {
  userId: string;
  /** 누적 출헉 일수. 끊기지 않고 계속 쌓인다. */
  total: number;
  /** 연속 일수. 놓친 날을 보호권으로 못 메우면 끊긴다 (0 이 되고, 다음 출헉이 1일째다). */
  streak: number;
  /** 마지막으로 출헉한 날 (`2026-07-27`). */
  lastDate: string;
  /** 가진 보호권 수. 예전 기록에는 없다. */
  shields?: number;
  /**
   * 연속이 마지막으로 이어진 날 — 출헉했거나 보호권으로 메운 날.
   *
   * `lastDate` 와 따로 두는 이유: 보호권으로 메운 날은 출헉한 날이 아니다. 「이미 오늘
   * 했는가」 는 `lastDate` 로, 「그 뒤로 놓친 날이 있는가」 는 이것으로 본다.
   * 예전 기록에는 없다 — 없으면 `lastDate` 다.
   */
  keptDate?: string;
  /**
   * 출헉으로 받은 소원권 조각을 모두 더한 것 — 실제로 들어간 수 (서버 눈금에 맞춘 뒤).
   *
   * 예전 기록에는 없다. 그때 규칙은 「누적 4일마다 조각 1개」 하나뿐이었으므로
   * 처음 볼 때 그 규칙대로 어림해 채운다 ([`legacyEarned`](#legacyEarned)).
   */
  earned?: number;
}

/** 출헉으로 잔액이 바뀐 것 — 순위 칸에 「100개 → 101개」 로 적는다. */
export interface Gain {
  before: number;
  after: number;
}

/** 오늘 올라와 있는 출헉. */
export interface TodayCheck {
  date: string;
  /** 받아 적어야 하는 글자. 이미지로만 보여 준다. */
  text: string;
  /** 출헉을 올린 사람. */
  by: string;
  channelId: string;
  messageId: string | null;
  /**
   * 오늘 출헉한 사람. **맞힌 차례 그대로** 쌓인다 — 이 차례가 곧 순위다.
   *
   * `records` 에서 `lastDate` 로 골라내도 같은 사람들이 나오지만 **차례가 없다.**
   * 날이 바뀌면 이 칸도 함께 새로 시작한다.
   */
  attenders: string[];
  /**
   * 오늘 출헉으로 바뀐 조각 잔액. 받은 것이 없었거나(6위 밖) 못 넣었으면 없다.
   *
   * 출헉 기록과 소원권은 저장소가 따로라, 조각을 넣은 **뒤에** [`recordGain`](#recordGain) 이
   * 채운다. 그날의 기록이므로 날이 바뀌면 명단과 함께 새로 시작한다.
   */
  gains?: Record<string, Gain>;
}

/**
 * 오늘 이미 출헉이 올라온 뒤에 「그래도 계속」으로 올린 덤.
 *
 * 받아쓰기는 똑같이 하지만 **출헉으로 세지 않는다.** 그래서 오늘의 출헉과 따로 둔다.
 * 여러 개 올릴 수 있으므로 id 로 구분하고, 버튼 customId 에 그 id 를 싣는다.
 */
export interface ExtraCheck {
  id: string;
  date: string;
  text: string;
}

interface GuildAttendance {
  today: TodayCheck | null;
  records: Record<string, AttendanceRecord>;
  extras: Record<string, ExtraCheck>;
  /** 출헉이 올라온 날들. 오름차순, 겹치지 않는다. */
  posted: string[];
  /** `posted` 를 적기 시작한 날. 그 전은 달력으로 센다. 아직 한 번도 안 올렸으면 null. */
  trackedSince: string | null;
}

interface AttendanceData {
  guilds: Record<string, GuildAttendance>;
}

const file = new JsonFile<AttendanceData>(
  path.resolve(process.cwd(), "data", "attendance.json"),
  () => ({ guilds: {} }),
);

/**
 * 거슬러 올라가 볼 최대 날 수. 이보다 오래 비웠으면 하나하나 세지 않고 끊긴 것으로 본다 —
 * 보호권을 이만큼 모으려면 수십 년이 걸린다.
 */
const MAX_LOOKBACK_DAYS = 400;

/** `posted` 에 남겨 두는 최대 날 수. 매일 올려도 몇 해치다. */
const MAX_POSTED_DAYS = 1500;

function guildOf(data: AttendanceData, guildId: string): GuildAttendance {
  const guild = (data.guilds[guildId] ??= {
    today: null,
    records: {},
    extras: {},
    posted: [],
    trackedSince: null,
  });

  // 예전 파일에는 extras 도, 명단도, 올라온 날도 없다.
  guild.extras ??= {};
  guild.posted ??= [];
  guild.trackedSince ??= null;
  if (guild.today !== null) guild.today.attenders ??= [];

  return guild;
}

/**
 * 예전 기록의 「출헉으로 받은 조각」 어림값.
 *
 * 이 칸을 두기 전 규칙은 「누적 4일마다 조각 1개」 뿐이었다. 그 뒤에 받은 것은 이 칸이
 * 생긴 뒤부터 정확히 센다.
 */
function legacyEarned(total: number): number {
  return Math.floor(total / 4);
}

/** 예전 기록의 빈칸을 채운다. 저장된 것을 그 자리에서 고친다. */
function normalize(record: AttendanceRecord): Required<AttendanceRecord> {
  record.shields ??= 0;
  record.keptDate ??= record.lastDate;
  record.earned ??= legacyEarned(record.total);
  return record as Required<AttendanceRecord>;
}

/** 부동소수점 찌꺼기를 턴다. 조각은 많아야 소수 몇 자리다. */
function tidy(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * `from` 다음 날부터 `to` 전날까지 중 **했어야 하는데 안 한 날**. 최근 날이 앞에 온다.
 *
 * 출헉이 올라온 날만 센다. 기록을 시작하기 전의 날은 알 길이 없으니 전부 센다.
 * 너무 오래 비웠으면 null — 하나하나 세지 않고 끊긴 것으로 본다.
 */
function missedDays(guild: GuildAttendance, from: string, to: string): string[] | null {
  const posted = new Set(guild.posted);
  const missed: string[] = [];

  let day = previousDateKey(to);
  for (let looked = 0; day > from; looked += 1) {
    if (looked >= MAX_LOOKBACK_DAYS) return null;

    const known = guild.trackedSince !== null && day >= guild.trackedSince;
    if (!known || posted.has(day)) missed.push(day);

    day = previousDateKey(day);
  }

  return missed;
}

/** 보호권을 쓴 일. 쓴 사람에게 DM 으로 알린다. */
export interface ShieldUse {
  readonly userId: string;
  /** 이번에 쓴 수 — 놓친 날 수와 같다. */
  readonly used: number;
  /** 쓰고 남은 수. */
  readonly left: number;
  /** 이어진 연속 일수. */
  readonly streak: number;
}

/**
 * 놓친 날을 보호권으로 메운다. 모자라면 하나도 쓰지 않고 끊는다.
 *
 * 메웠으면 그 쓴 일을, 놓친 날이 없었거나 끊겼으면 null 을 돌려준다.
 */
function cover(guild: GuildAttendance, record: Required<AttendanceRecord>, today: string): ShieldUse | null {
  if (record.streak === 0) return null;

  const missed = missedDays(guild, record.keptDate, today);
  if (missed !== null && missed.length === 0) return null;

  if (missed === null || record.shields < missed.length) {
    record.streak = 0;
    return null;
  }

  record.shields -= missed.length;
  record.keptDate = missed[0] ?? record.keptDate;

  return { userId: record.userId, used: missed.length, left: record.shields, streak: record.streak };
}

// 날짜 계산은 [time.ts](../time.ts) 가 한다 — 「같은 날인가」를 화면 쪽도 쓰기 때문이다.
export { dateKey, previousDateKey };

// ─────────────────────────────────────────────────────────────
// 오늘의 출헉
// ─────────────────────────────────────────────────────────────

/** 오늘 올라온 출헉. 날짜가 지났으면 없는 것으로 본다. */
export async function getToday(guildId: string): Promise<TodayCheck | null> {
  const today = (await file.read()).guilds[guildId]?.today ?? null;
  return today !== null && today.date === dateKey() ? today : null;
}

export type ClaimResult =
  /** 그새 다른 관리자가 먼저 올렸다. */
  | { readonly ok: false; readonly today: TodayCheck }
  | {
      readonly ok: true;
      /**
       * 바로 앞의 출헉 — **날짜를 가리지 않는다.** 그 메시지에 「다음 출헉으로」 링크를 달고,
       * 못 올렸을 때 제자리로 돌려놓는 데 쓴다. 처음이면 null.
       */
      readonly previous: TodayCheck | null;
      /** 이번에 쓴 보호권. 부르는 쪽이 DM 으로 알린다. */
      readonly shields: ShieldUse[];
    };

/**
 * 오늘의 출헉 자리를 잡는다. **그날 처음 올리는 것이면** 지난번 출헉을 놓친 사람의 보호권을 쓴다.
 *
 * 이미 올라왔는지 보는 것과 잡는 것이 **한 번의 `update` 안**이다. 미리 보고 나서 잡으면
 * 관리자 둘이 동시에 올렸을 때 둘 다 통과한다. 그러면 나중 것이 앞의 것을 덮어, 먼저 올라간
 * 메시지에서는 아무도 출헉할 수 없다.
 */
export async function setToday(guildId: string, today: TodayCheck): Promise<ClaimResult> {
  return file.update((data) => {
    const guild = guildOf(data, guildId);
    const previous = guild.today;
    if (previous !== null && previous.date === today.date) return { ok: false, today: { ...previous } } as const;

    guild.today = today;
    return { ok: true, previous, shields: markPosted(guild, today.date) } as const;
  });
}

/** 출헉이 올라온 날로 적고, 그 전 출헉을 놓친 사람의 보호권을 쓴다. */
function markPosted(guild: GuildAttendance, date: string): ShieldUse[] {
  if (guild.posted.includes(date)) return [];

  // 지난 날을 뒤늦게 적는 것은 날을 적기만 한다 — 그날을 기준으로 놓친 사람을 따지면 앞뒤가 꼬인다.
  const latest = guild.posted.at(-1);
  guild.posted.push(date);
  guild.posted.sort();
  if (guild.posted.length > MAX_POSTED_DAYS) guild.posted.splice(0, guild.posted.length - MAX_POSTED_DAYS);
  guild.trackedSince ??= date;

  if (latest !== undefined && latest > date) return [];

  const uses: ShieldUse[] = [];
  for (const record of Object.values(guild.records)) {
    const use = cover(guild, normalize(record), date);
    if (use !== null) uses.push(use);
  }
  return uses;
}

/** 메시지를 보낸 뒤 id 를 붙여 둔다. */
export async function attachMessage(guildId: string, messageId: string): Promise<void> {
  await file.update((data) => {
    const guild = guildOf(data, guildId);
    if (guild.today !== null) guild.today.messageId = messageId;
  });
}

/**
 * 출헉을 올리지 못했을 때 되돌린다. 그날도 「올라온 날」 에서 뺀다 — 아무도 할 수 없었다.
 *
 * `previous` 는 자리를 잡을 때 받은 바로 앞의 출헉이다. 비워 두기만 하면 다시 올렸을 때
 * 「지난 출헉」 이 없어져, 그 메시지에 다음 출헉 링크가 영영 안 달린다.
 *
 * 그새 쓴 보호권은 돌려주지 않는다. 그것은 **지난** 출헉을 놓친 값이라 오늘 올리는 데
 * 실패했다고 거짓이 되지 않는다.
 */
export async function clearToday(guildId: string, previous: TodayCheck | null = null): Promise<void> {
  await file.update((data) => {
    const guild = guildOf(data, guildId);
    const date = guild.today?.date;

    guild.today = previous;
    if (date === undefined) return;

    guild.posted = guild.posted.filter((day) => day !== date);
    if (guild.trackedSince === date && guild.posted.length === 0) guild.trackedSince = null;
  });
}

// ─────────────────────────────────────────────────────────────
// 출헉 기록
// ─────────────────────────────────────────────────────────────

export type CheckInResult =
  | { readonly ok: false; readonly reason: "already" }
  | {
      readonly ok: true;
      readonly record: Required<AttendanceRecord>;
      /** 오늘 몇 번째인지 (1부터). 오늘의 출헉이 없으면 null. */
      readonly rank: number | null;
      /** 오늘 출헉한 사람 — 맞힌 차례 그대로, 이번 사람까지. */
      readonly attenders: readonly string[];
      /** 이번에 쓴 보호권. 안 썼으면 null. */
      readonly shield: ShieldUse | null;
      /** 이번에 보호권을 하나 받았는지 (연속이 73의 배수). */
      readonly shieldGained: boolean;
    };

/**
 * 출헉을 기록한다. 이미 오늘 했으면 아무것도 바꾸지 않는다.
 *
 * 읽고-고치고-쓰기를 한 번의 `update` 안에서 하므로, 버튼을 연타해도 두 번 세지 않는다.
 */
export async function checkIn(guildId: string, userId: string): Promise<CheckInResult> {
  return file.update((data) => {
    const guild = guildOf(data, guildId);
    const today = dateKey();
    const existing = guild.records[userId];
    const previous = existing === undefined ? undefined : normalize(existing);

    if (previous?.lastDate === today) return { ok: false, reason: "already" } as const;

    // 놓친 날이 남아 있으면 지금 메운다. 못 메우면 끊긴다 (streak 0).
    const shield = previous === undefined ? null : cover(guild, previous, today);

    const total = (previous?.total ?? 0) + 1;
    const streak = (previous?.streak ?? 0) + 1;
    const shieldGained = streak % SHIELD_EVERY === 0;

    const record: Required<AttendanceRecord> = {
      userId,
      total,
      streak,
      lastDate: today,
      keptDate: today,
      shields: (previous?.shields ?? 0) + (shieldGained ? 1 : 0),
      earned: previous?.earned ?? 0,
    };

    guild.records[userId] = record;

    // 명단에도 올린다. 한 트랜잭션 안이라 연타해도 두 번 오르지 않는다
    // (위에서 이미 오늘 한 사람은 돌려보냈다).
    let rank: number | null = null;
    let attenders: string[] = [];
    if (guild.today?.date === today) {
      guild.today.attenders.push(userId);
      rank = guild.today.attenders.length;
      attenders = [...guild.today.attenders];
    }

    return {
      ok: true,
      record: { ...record },
      rank,
      attenders,
      // 메운 뒤의 연속은 오늘 것까지 더한 수로 알린다.
      shield: shield === null ? null : { ...shield, streak: record.streak },
      shieldGained,
    } as const;
  });
}

// ─────────────────────────────────────────────────────────────
// 덤 — 「그래도 계속」으로 올린 것. 받아쓰기는 되지만 출헉으로 세지 않는다.
// ─────────────────────────────────────────────────────────────

/**
 * 덤 자리를 하나 잡아 둔다.
 *
 * 글자를 customId 에 실을 수는 없다 — 그게 곧 정답이고, customId 는 누구나 볼 수 있다.
 * 그래서 여기에 저장하고 id 만 버튼에 싣는다.
 */
export async function addExtra(guildId: string, text: string): Promise<ExtraCheck> {
  const extra: ExtraCheck = { id: randomBytes(4).toString("hex"), date: dateKey(), text };

  await file.update((data) => {
    const guild = guildOf(data, guildId);

    // 지난 날 것은 치운다. 안 그러면 계속 쌓이기만 한다.
    for (const [id, old] of Object.entries(guild.extras)) {
      if (old.date !== extra.date) delete guild.extras[id];
    }

    guild.extras[extra.id] = extra;
  });

  return extra;
}

/** 오늘 올린 덤만 돌려준다. 어제 메시지의 버튼을 눌러도 통하지 않게. */
export async function getExtra(guildId: string, id: string): Promise<ExtraCheck | null> {
  const extra = (await file.read()).guilds[guildId]?.extras?.[id];
  return extra !== undefined && extra.date === dateKey() ? extra : null;
}

export type GainResult = {
  readonly record: Required<AttendanceRecord>;
  /** 오늘 출헉한 사람 — 맞힌 차례 그대로. 오늘의 출헉이 없으면 빈 목록. */
  readonly attenders: readonly string[];
  readonly gains: Readonly<Record<string, Gain>>;
};

/**
 * 출헉 보상으로 조각이 들어간 것을 적는다 — 「출헉으로 받은 조각」 과 오늘 순위 칸.
 *
 * 조각은 소원권 저장소가 넣으므로 [`checkIn`](#checkIn) 과 한 번에 못 한다. 넣은 **결과**
 * (`before` · `after`)를 받아 적으므로, 눈금에 맞춰 0.75 가 0.8 로 들어갔으면 0.8 로 센다.
 * 기록이 없으면(그사이 지워졌으면) null.
 */
export async function recordGain(guildId: string, userId: string, gain: Gain): Promise<GainResult | null> {
  return file.update((data) => {
    const guild = guildOf(data, guildId);
    const existing = guild.records[userId];
    if (existing === undefined) return null;

    const record = normalize(existing);
    record.earned = tidy(record.earned + gain.after - gain.before);

    const today = guild.today;
    if (today !== null && today.date === dateKey() && today.attenders.includes(userId)) {
      today.gains ??= {};
      today.gains[userId] = { before: gain.before, after: gain.after };
    }

    const current = today !== null && today.date === dateKey() ? today : null;
    return {
      record: { ...record },
      attenders: [...(current?.attenders ?? [])],
      gains: { ...(current?.gains ?? {}) },
    };
  });
}

export async function getRecord(
  guildId: string,
  userId: string,
): Promise<Required<AttendanceRecord> | undefined> {
  const record = (await file.read()).guilds[guildId]?.records[userId];
  if (record === undefined) return undefined;

  // 읽기만 하는 자리라 저장된 것을 고치지 않는다.
  return {
    ...record,
    shields: record.shields ?? 0,
    keptDate: record.keptDate ?? record.lastDate,
    earned: record.earned ?? legacyEarned(record.total),
  };
}

/** 한 사람의 출헉 일수 — 오늘 순위 칸에 「누적 n일 · 연속 n일」 로 적는다. */
export interface Days {
  readonly total: number;
  readonly streak: number;
}

/** 여러 사람의 출헉 일수를 한 번에. 기록이 없는 사람은 빠진다. */
export async function daysOf(guildId: string, userIds: readonly string[]): Promise<Record<string, Days>> {
  const records = (await file.read()).guilds[guildId]?.records ?? {};
  const days: Record<string, Days> = {};

  for (const userId of userIds) {
    const record = records[userId];
    if (record !== undefined) days[userId] = { total: record.total, streak: record.streak };
  }
  return days;
}

/** 가장 많이 출헉한 사람. 같으면 먼저 그 수에 도달한 순서를 알 수 없으므로 id 순으로 고른다. */
export async function topAttender(guildId: string): Promise<AttendanceRecord | null> {
  const records = Object.values((await file.read()).guilds[guildId]?.records ?? {});
  if (records.length === 0) return null;

  return records.reduce((best, candidate) =>
    candidate.total > best.total || (candidate.total === best.total && candidate.userId < best.userId)
      ? candidate
      : best,
  );
}
