import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { MessageActionRowComponentBuilder, User } from "discord.js";

import { count } from "../info/format.js";
import { customId } from "../types.js";
import type { MessageOptions, ResponseField } from "../ui/response.js";
import { formatAmount } from "../wish/amount.js";
import { ACTION, AGAIN_LABEL, ATTENDANCE, BUTTON_LABEL, RANK_REWARDS } from "./ids.js";
import type { RewardLine } from "./rewards.js";
import type { AttendanceRecord, ShieldUse } from "./store.js";
import { speak } from "../ui/tone.js";

/** 출헉 이미지 파일 이름. 컨테이너가 `attachment://` 로 가리킨다. */
export const IMAGE_NAME = "attendance.png";

/**
 * 명단에 늘어놓는 최대 인원.
 *
 * 큰 서버는 하루에 수십 명이 찍는다. 멘션을 다 적으면 글자 수 한계에 걸리므로
 * 앞에서부터 이만큼만 적고 나머지는 수로 남긴다.
 */
export const MAX_SHOWN_ATTENDERS = 20;

/** 화면에 그릴 오늘의 판. */
export interface TodayBoard {
  /** 제출많 — 가장 많이 출헉한 사람. 없으면 null. */
  readonly top: AttendanceRecord | null;
  /** 오늘 출헉한 사람. 맞힌 차례 그대로. */
  readonly attenders: readonly string[];
}

/** 아무도 아직 안 한 판 (덤을 올릴 때도 이걸 쓴다). */
export const EMPTY_BOARD: TodayBoard = { top: null, attenders: [] };

function row(...components: MessageActionRowComponentBuilder[]): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
}

/**
 * 오늘 순위 칸 — **1위부터 10위까지 자리를 전부** 늘어놓는다. 빈자리도 보인다.
 *
 * 몇 위에 조각이 얼마 걸려 있는지가 곧 정보다. 아직 비어 있는 자리가 보여야 「지금 하면
 * 몇 개」 를 안다. 10위 밖은 상이 없으니 한 줄로 모으고, 너무 많으면 수로 남긴다.
 *
 * 성공 안내 자체는 여전히 **누른 사람에게만** 간다 — 채널에 하나씩 쌓이면 출헉 메시지가
 * 답글로 묻힌다. 대신 누가 했는지는 이 칸 하나에 모아 둔다.
 */
export function rankField(attenders: readonly string[]): ResponseField {
  const lines = RANK_REWARDS.map((amount, index) => {
    const userId = attenders[index];
    const who = userId === undefined ? "_비어 있음_" : `<@${userId}>`;
    return `${index + 1}위 · ${formatAmount(amount)}개 — ${who}`;
  });

  const rest = attenders.slice(RANK_REWARDS.length);
  if (rest.length > 0) {
    const room = Math.max(MAX_SHOWN_ATTENDERS - RANK_REWARDS.length, 0);
    const shown = rest.slice(0, room).map((userId) => `<@${userId}>`);
    if (rest.length > room) shown.push(`_외 ${count(rest.length - room)}명_`);

    lines.push(`${RANK_REWARDS.length + 1}위부터 — ${shown.join(" ")}`);
  }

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
          rankField(board.attenders),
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
 * 연속 · 누적 · 보호권은 언제나 적는다. 받은 것이 있으면 왜 받았는지 한 줄씩,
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
      ...(summary.rewards.length === 0
        ? []
        : [{ name: "받은 것", value: summary.rewards.map(rewardText).join("\n") }]),
      ...(summary.rank === null ? [] : [rankField(summary.attenders)]),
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
