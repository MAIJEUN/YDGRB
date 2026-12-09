import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { MessageActionRowComponentBuilder, User } from "discord.js";

import { count } from "../info/format.js";
import { customId } from "../types.js";
import type { MessageOptions, ResponseField } from "../ui/response.js";
import { formatAmount } from "../wish/amount.js";
import { ACTION, AGAIN_LABEL, ATTENDANCE, BUTTON_LABEL, RANK_REWARDS } from "./ids.js";
import type { RewardLine } from "./rewards.js";
import type { AttendanceRecord, Days, Gain, ShieldUse } from "./store.js";
import { speak } from "../ui/tone.js";

/** 출헉 이미지 파일 이름. 컨테이너가 `attachment://` 로 가리킨다. */
export const IMAGE_NAME = "attendance.png";

/**
 * 순위 칸에 늘어놓는 최대 인원 (한 사람에 한 줄).
 *
 * 큰 서버는 하루에 수십 명이 찍는다. 다 적으면 글자 수 한계에 걸리므로
 * 앞에서부터 이만큼만 적고 나머지는 수로 남긴다.
 */
export const MAX_SHOWN_ATTENDERS = 20;

/** 화면에 그릴 오늘의 판. */
export interface TodayBoard {
  /** 제출많 — 가장 많이 출헉한 사람. 없으면 null. */
  readonly top: AttendanceRecord | null;
  /** 오늘 출헉한 사람. 맞힌 차례 그대로. */
  readonly attenders: readonly string[];
  /** 오늘 출헉으로 바뀐 조각 잔액. 없으면 그 줄에는 사람만 적는다. */
  readonly gains?: Readonly<Record<string, Gain>>;
  /** 출헉한 사람마다 누적 · 연속 일수. 없으면 그 줄에는 일수를 적지 않는다. */
  readonly days?: Readonly<Record<string, Days>>;
}

/** 아무도 아직 안 한 판 (덤을 올릴 때도 이걸 쓴다). */
export const EMPTY_BOARD: TodayBoard = { top: null, attenders: [] };

function row(...components: MessageActionRowComponentBuilder[]): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}

/**
 * 순위 한 줄 — `2위 · 0.75개 — @유저 (누적 12일 · 연속 5일) 100개 → 100.8개`.
 *
 * 일수는 사람 바로 뒤에 괄호로 — 제출많의 `@유저 (12일)` 과 같은 자리다. 잔액은 소원권
 * 변동과 같은 「전 → 후」 꼴이다. 상이 없는 11위부터는 걸린 수를 뺀다.
 */
function rankLine(rank: number, userId: string, gain: Gain | undefined, days: Days | undefined): string {
  const prize = RANK_REWARDS[rank - 1];
  const head = prize === undefined ? `${rank}위` : `${rank}위 · ${formatAmount(prize)}개`;
  const record = days === undefined ? "" : ` (누적 ${count(days.total)}일 · 연속 ${count(days.streak)}일)`;
  const change = gain === undefined ? "" : ` ${formatAmount(gain.before)}개 → ${formatAmount(gain.after)}개`;
  return `${head} — <@${userId}>${record}${change}`;
}

/**
 * 오늘 순위 칸 — **출헉한 사람만** 한 줄씩. 한 사람이 할 때마다 한 줄 늘어난다.
 *
 * 줄마다 그 사람의 조각이 얼마에서 얼마가 됐는지 적는다. 너무 많으면 뒤는 수로 남긴다.
 *
 * 성공 안내 자체는 여전히 **누른 사람에게만** 간다 — 채널에 하나씩 쌓이면 출헉 메시지가
 * 답글로 묻힌다. 대신 누가 했는지는 이 칸 하나에 모아 둔다.
 */
export function rankField(
  attenders: readonly string[],
  gains: Readonly<Record<string, Gain>> = {},
  days: Readonly<Record<string, Days>> = {},
): ResponseField {
  const lines = attenders
    .slice(0, MAX_SHOWN_ATTENDERS)
    .map((userId, index) => rankLine(index + 1, userId, gains[userId], days[userId]));

  if (attenders.length > MAX_SHOWN_ATTENDERS) {
    lines.push(`_외 ${count(attenders.length - MAX_SHOWN_ATTENDERS)}명_`);
  }
  if (lines.length === 0) lines.push("_아직 없음_");

  return { name: `오늘 순위 (${count(attenders.length)}명)`, value: lines.join("\n") };
}

/**
 * 오늘의 출헉 메시지.
 *
 * 글자는 **이미지로만** 낸다 — 본문에 적으면 그대로 복사해 붙여 넣을 수 있다.
 *
 * `extraId` 를 주면 「그래도 계속」으로 올린 덤이다. 받아쓰기는 똑같이 하지만
 * 출헉으로 세지 않으므로 제목에 그렇게 적는다.
 */
export function todayView(board: TodayBoard, user: User, extraId?: string): MessageOptions {
  const extra = extraId !== undefined;

  return {
    status: "info",
    title: extra ? "출헉 (기록 안 됨)" : "오늘의 출헉",
    // 덤은 출헉으로 세지 않으므로 명단도 제출많도 붙이지 않는다.
    fields: extra
      ? []
      : [
          // 오늘 있었던 일이 먼저, 여태까지의 기록이 그 다음이다.
          rankField(board.attenders, board.gains, board.days),
          ...(board.top === null
            ? []
            : [{ name: "제출많", value: `<@${board.top.userId}> (${board.top.total}일)` }]),
        ],
    images: [`attachment://${IMAGE_NAME}`],
    user,
    ephemeral: false,
    rows: [
      row(
        new ButtonBuilder()
          .setCustomId(
            extra ? customId(ATTENDANCE, ACTION.check, extraId) : customId(ATTENDANCE, ACTION.check),
          )
          .setLabel(BUTTON_LABEL)
          .setStyle(ButtonStyle.Primary),
      ),
    ],
  };
}

/** 오늘 이미 올렸을 때 — 그래도 하나 더 올릴 수 있게 버튼을 단다. */
export function alreadyView(link: string, extraId: string, user: User): MessageOptions {
  return {
    status: "failure",
    title: speak("오늘은 이미 올렸습니다"),
    description: speak(`${link}이 이미 올라와 있어요.`),
    user,
    rows: [
      row(
        new ButtonBuilder()
          .setCustomId(customId(ATTENDANCE, ACTION.again, extraId))
          .setLabel(AGAIN_LABEL)
          .setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

/** 출헉 성공 안내에 실을 것. */
export interface CheckInSummary {
  readonly record: Required<AttendanceRecord>;
  /** 오늘 몇 번째인지. 오늘의 출헉이 없으면 null. */
  readonly rank: number | null;
  /** 오늘 출헉한 사람 — 이번 사람까지. */
  readonly attenders: readonly string[];
  /** 오늘 출헉으로 바뀐 조각 잔액 — 순위 칸에 적는다. */
  readonly gains?: Readonly<Record<string, Gain>>;
  /** 출헉한 사람마다 누적 · 연속 일수 — 순위 칸에 적는다. */
  readonly days?: Readonly<Record<string, Days>>;
  readonly rewards: readonly RewardLine[];
  /** 이번에 쓴 보호권. */
  readonly shield: ShieldUse | null;
}

/** 순위를 말로. 상이 있는 10위까지는 「n위」, 그 밖은 몇 번째인지만. */
function placeOf(rank: number | null): string {
  if (rank === null) return "";
  return rank <= RANK_REWARDS.length ? ` (오늘 **${rank}위**)` : ` (오늘 ${rank}번째)`;
}

function rewardText(line: RewardLine): string {
  const item = line.item === "fragment" ? `조각 ${formatAmount(line.amount)}개` : `보호권 ${line.amount}개`;
  return `${line.label} — ${item}`;
}

/**
 * 출헉에 성공했을 때. **누른 사람에게만** 보인다.
 *
 * 채널에 공개로 남기면 정답을 맞힌 사람이 늘어날수록 메시지가 쌓이고,
 * 누가 아직 안 했는지도 다 드러난다.
 *
 * 연속 · 누적 · 보호권 · 출헉으로 받은 조각은 언제나 적는다. 받은 것이 있으면 왜 받았는지 한 줄씩,
 * 오늘 순위는 채널 메시지와 같은 칸을 맨 끝에 — 내 자리가 어디인지 바로 보인다.
 */
export function successView(summary: CheckInSummary, balance: string | undefined, user: User): MessageOptions {
  const { record, shield } = summary;

  const streak =
    shield === null
      ? `**${record.streak}일**`
      : `**${record.streak}일** (놓친 ${shield.used}일을 보호권으로 메움)`;

  return {
    status: "success",
    title: "출헉 성공",
    description: `<@${record.userId}> 출헉 성공!${placeOf(summary.rank)}`,
    fields: [
      { name: "연속", value: streak },
      { name: "누적", value: `**${record.total}일**` },
      { name: "보호권", value: `**${record.shields}개**` },
      { name: "출헉으로 받은 조각", value: `**${formatAmount(record.earned)}개**` },
      ...(summary.rewards.length === 0
        ? []
        : [{ name: "받은 것", value: summary.rewards.map(rewardText).join("\n") }]),
      ...(summary.rank === null ? [] : [rankField(summary.attenders, summary.gains, summary.days)]),
    ],
    balance,
    user,
  };
}

/**
 * 보호권을 썼다는 DM.
 *
 * 쓰는 것은 봇이 알아서 하므로, 알려 주지 않으면 본인은 하나가 사라진 줄도 모른다.
 */
export function shieldUsedView(guildName: string, use: ShieldUse, user: User): MessageOptions {
  return {
    status: "info",
    title: "보호권 사용",
    description: speak(
      `**${guildName}** 출헉을 ${use.used}일 놓쳐서 보호권 ${use.used}개를 썼습니다. 연속 ${use.streak}일은 그대로 이어집니다.`,
    ),
    fields: [{ name: "남은 보호권", value: `**${use.left}개**` }],
    user,
    ephemeral: false,
  };
}

/** 덤을 맞혔을 때. 기록되지 않았다는 것을 제목으로 분명히 한다. */
export function extraSuccessView(user: User): MessageOptions {
  return {
    status: "info",
    title: speak("맞혔습니다 (기록 안 됨)"),
    description: speak(`<@${user.id}> 맞혔어요!`),
    user,
  };
}
