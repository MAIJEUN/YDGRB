import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import type { MessageActionRowComponentBuilder } from "discord.js";

import { customId } from "../../types.js";
import type { Attached } from "../../ui/attachments.js";
import type { ResponseField } from "../../ui/response.js";
import { defineGame } from "../types.js";
import type { GameSession } from "../types.js";
import { speak } from "../../ui/tone.js";

/**
 * 선착순 — **즉시 시작** 형식. 버튼으로 겨룬다.
 *
 * 두 방식이 있지만 장치는 하나다 — **N번째 누름이 나올 때까지 센다.**
 * 다른 것은 그 N을 채웠을 때 **누구를 이긴 것으로 보느냐** 뿐이다.
 *
 *   n명    — 먼저 누른 N명이 다 가져간다 (기본 1명)
 *   n번째  — 딱 N번째로 누른 한 사람이 가져간다 (기본 5번째)
 *
 * 한 사람은 한 번만 누를 수 있다. 연타로 자리를 쓸어 담을 수는 없다.
 */

export const FIRSTCOME = "firstcome";

/** customId: `firstcome:press:<판 id>` */
export const ACTION = { press: "press" } as const;

export const MODE = { count: "count", nth: "nth" } as const;
export type RaceMode = (typeof MODE)[keyof typeof MODE];

export const MODE_LABEL: Record<RaceMode, string> = {
  count: "n명",
  nth: "n번째",
};

/** 방식마다 기본값이 다르다. */
export const DEFAULT_TARGET: Record<RaceMode, number> = {
  count: 1,
  nth: 5,
};

export const MIN_TARGET = 1;
/** 판 하나에 받을 사람 수의 상한. 이보다 크면 아무도 못 채운다. */
export const MAX_TARGET = 100;

/**
 * 순위에 늘어놓는 최대 인원. 넘치면 이긴 사람 쪽 열 줄만 남긴다.
 *
 * **끝났을 때만** 보여 준다 — 도는 동안 순위표를 띄우면 남이 누른 것을 보고 눈치를 본다.
 */
export const MAX_SHOWN_PRESSES = 10;

/**
 * 판이 방치되지 않게 두는 시계.
 *
 * 한 채널에 한 판이라, 아무도 안 누르면 그 채널이 영영 묶인다.
 * 모집 형식의 마감과 같은 5분으로 맞춘다.
 */
export const RACE_SECONDS = 5 * 60;

export function isRaceMode(value: string | undefined): value is RaceMode {
  return value === MODE.count || value === MODE.nth;
}

interface Race {
  readonly mode: RaceMode;
  readonly target: number;
  /** 누른 순서대로. 앞이 1번째다. */
  readonly pressed: string[];
  /** 판에 붙인 그림 — 경품 사진 같은 것. 시작 화면에 걸린다. */
  readonly media: readonly Attached[];
  done: boolean;
}

const races = new Map<string, Race>();

/** 판을 열 때 방식과 목표(그리고 붙일 그림)를 맡겨 둔다. */
export function keepRace(
  sessionId: string,
  mode: RaceMode,
  target: number,
  media: readonly Attached[] = [],
): void {
  races.set(sessionId, { mode, target, pressed: [], media, done: false });
}

export function raceOf(sessionId: string): Race | undefined {
  return races.get(sessionId);
}

export function dropRace(sessionId: string): void {
  races.delete(sessionId);
}

export type PressResult =
  | { readonly ok: true; readonly order: number; readonly filled: boolean }
  | { readonly ok: false; readonly reason: "gone" | "closed" | "already" };

/**
 * 눌렀다.
 *
 * **동기로 끝낸다.** 자리를 잡는 것과 다 찼는지 보는 것 사이에 await 가 끼면, 그 틈에
 * 들어온 다음 사람이 같은 자리를 가져갈 수 있다.
 */
export function press(sessionId: string, userId: string): PressResult {
  const race = races.get(sessionId);

  if (race === undefined) return { ok: false, reason: "gone" };
  if (race.done) return { ok: false, reason: "closed" };
  if (race.pressed.includes(userId)) return { ok: false, reason: "already" };

  race.pressed.push(userId);
  const order = race.pressed.length;

  if (order >= race.target) race.done = true;

  return { ok: true, order, filled: race.done };
}

/** 이긴 사람 — n명이면 앞에서부터 N명, n번째면 그 자리 한 사람. */
export function winnersOf(race: Race): string[] {
  if (race.mode === MODE.count) return race.pressed.slice(0, race.target);

  const nth = race.pressed[race.target - 1];
  return nth === undefined ? [] : [nth];
}

/**
 * 순위 — **먼저 누른 사람이 위**로 최대 10명.
 *
 *   `1위` @…
 *   `2위` @…
 *
 * 순위에 인라인 코드를 씌워 칸처럼 보이게 한다. 코드블록으로 통째로 감싸면 한 덩어리로
 * 보기는 좋지만 **그 안에서는 멘션이 `<@123…>` 날것으로 나온다** — 유저는 언제나
 * 멘션이라는 규칙과 부딪히므로 쓸 수 없다.
 *
 * 열 명을 넘으면 **이긴 사람이 보이는 쪽**을 남긴다 — n명은 앞의 열 명(그 뒤는 수로),
 * n번째는 끝의 열 명(그 앞은 수로). 50번째 판에서 1~10위만 보이면 정작 당첨자가 빠진다.
 * 판이 끝난 뒤 결과 화면에만 나간다.
 */
export function pressBoard(race: Race): string {
  if (race.pressed.length === 0) return "아직 없음";

  const lines = race.pressed.map((userId, index) => `\`${index + 1}위\` <@${userId}>`);
  const hidden = lines.length - MAX_SHOWN_PRESSES;
  if (hidden <= 0) return lines.join("\n");

  return race.mode === MODE.count
    ? [...lines.slice(0, MAX_SHOWN_PRESSES), `_외 ${hidden}명_`].join("\n")
    : [`_앞 ${hidden}명_`, ...lines.slice(-MAX_SHOWN_PRESSES)].join("\n");
}

/**
 * 이 판의 이름 — `선착순 3명` · `선착순 5번째`.
 *
 * 목표를 **제목에** 싣는다. 화면 맨 위에 늘 보이고 결과 화면까지 그대로 이어지므로,
 * 본문에 또 적으면 같은 말을 두 번 하는 셈이다.
 */
export function raceName(mode: RaceMode, target: number): string {
  return mode === MODE.count ? `선착순 ${target}명` : `선착순 ${target}번째`;
}

/**
 * 결과에 붙일 「순위」 칸. 누가 몇 번째로 눌렀는지 두 방식 모두 남긴다.
 *
 * **한 사람만 눌렀으면 내지 않는다** — 내용이 이미 그 사람을 말하고 있어, 한 줄짜리
 * 순위는 같은 말을 두 번 하는 셈이다.
 */
export function pressField(race: Race): ResponseField[] {
  if (race.pressed.length < 2) return [];
  return [{ name: "순위", value: pressBoard(race) }];
}

export default defineGame({
  id: FIRSTCOME,
  name: "선착순",
  description: speak("버튼을 눌러 자리를 잡습니다."),
  mode: "instant",
  forget: dropRace,

  start(context) {
    // 목표는 판을 열 때 맡겨져 있다. 여기서 따로 할 일이 없다.
    if (!races.has(context.session.id)) {
      void context.end({ status: "failure", description: speak("판을 잃어버렸습니다.") });
    }
  },

  /**
   * 판에 붙인 그림. 다 차서 화면을 갈아 끼울 때도 같은 것을 가리킨다 — 이미 올라간
   * 첨부는 그대로 남으므로 다시 올리지 않는다.
   */
  media(session) {
    return races.get(session.id)?.media ?? [];
  },

  /** 끝난 판에는 버튼을 남기지 않는다 — 눌러도 아무 일이 없으면 헷갈린다. */
  buttons(session: GameSession): ActionRowBuilder<MessageActionRowComponentBuilder>[] {
    const race = races.get(session.id);
    if (race === undefined || race.done) return [];

    return [
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(customId(FIRSTCOME, ACTION.press, session.id))
          .setLabel("누르기")
          .setStyle(ButtonStyle.Success),
      ),
    ];
  },

  async onTimeout(context) {
    const race = races.get(context.session.id);
    if (race === undefined) {
      await context.end();
      return;
    }

    race.done = true;
    const winners = winnersOf(race);
    dropRace(context.session.id);

    // n번째는 그 자리에 아무도 못 닿으면 이긴 사람이 없다.
    // n명은 덜 찼어도 누른 사람들이 가져간다.
    await context.end({
      description:
        winners.length === 0
          ? speak("시간이 다 되도록 아무도 채우지 못했습니다.")
          : speak(`시간이 다 되어 ${winners.map((id) => `<@${id}>`).join(" ")} 님이 가져갑니다.`),
      fields: pressField(race),
    });
  },
});
