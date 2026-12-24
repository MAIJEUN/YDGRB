import type { Client, GuildMember } from "discord.js";

import { isUnknownMember } from "../errors.js";
import { logger } from "../logger.js";
import { hasLeft, sendEndNotice } from "../ui/end-notice.js";
import { NICKNAME } from "./ids.js";
import { startLoop, stopLoop } from "./runner.js";
import { allStates, getRoleId, getState, takeState } from "./store.js";

/**
 * 타살버가 끝나면 뒷정리하고 알린다.
 *
 * 뒷정리는 세 가지 —
 *   1. 역할 반복을 멈추고
 *   2. 역할을 빼고
 *   3. 별명을 걸기 전 값으로 되돌린다
 *
 * 예약은 파일에 저장된 시각을 기준으로 하므로 봇을 재시작해도 되살아난다
 * (`restoreTasalbeo` 를 clientReady 에서 호출).
 */

/** setTimeout 이 한 번에 감당하는 최대 지연 (약 24.8일). 더 길면 잘라서 다시 예약한다. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/** 타이머와 **언제 터지는지**를 같이 들고 있는다 — `!y 예약` 이 그 시각을 보여 준다. */
interface Reservation {
  readonly timer: NodeJS.Timeout;
  readonly at: number;
}

const timers = new Map<string, Reservation>();

function key(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

export function cancelEnd(guildId: string, userId: string): void {
  const id = key(guildId, userId);
  const reservation = timers.get(id);
  if (reservation !== undefined) clearTimeout(reservation.timer);
  timers.delete(id);
}

export function scheduleEnd(client: Client, guildId: string, userId: string, until: number): void {
  cancelEnd(guildId, userId);

  const delay = until - Date.now();
  const id = key(guildId, userId);

  if (delay > MAX_DELAY_MS) {
    // 잘라서 다시 예약하더라도 `at` 은 **진짜 끝나는 시각**을 그대로 둔다.
    timers.set(id, {
      at: until,
      timer: setTimeout(() => {
        scheduleEnd(client, guildId, userId, until);
      }, MAX_DELAY_MS),
    });
    return;
  }

  timers.set(id, {
    at: until,
    timer: setTimeout(() => {
      void finish(client, guildId, userId, null);
    }, Math.max(delay, 0)),
  });
}

/** 디버그용 — 지금 걸려 있는 예약. */
export function reservations(): { guildId: string; userId: string; at: number }[] {
  return [...timers].map(([id, reservation]) => {
    const [guildId = "", userId = ""] = id.split(":");
    return { guildId, userId, at: reservation.at };
  });
}

/** 손으로 풀 때. `releasedBy` 는 푼 사람. */
export async function releaseTasalbeo(
  client: Client,
  guildId: string,
  userId: string,
  releasedBy: string,
): Promise<boolean> {
  cancelEnd(guildId, userId);
  return finish(client, guildId, userId, releasedBy);
}

/**
 * 뒷정리 + 알림. 이미 끝난 뒤면 아무것도 하지 않고 false 를 돌려준다.
 *
 * 상태를 **읽으면서 지우므로** 예약과 수동 해제가 겹쳐도 한 번만 실행된다.
 */
async function finish(
  client: Client,
  guildId: string,
  userId: string,
  releasedBy: string | null,
): Promise<boolean> {
  timers.delete(key(guildId, userId));
  // 이미 보낸 「붙이기」 가 뒷정리보다 늦게 도착하지 않게, 끝나기를 기다린다.
  await stopLoop(guildId, userId);

  const state = await takeState(guildId, userId);
  if (state === undefined) return false;

  // 기록을 지우는 사이에 서버로 다시 들어왔으면 반복이 새로 돌고 있다. 한 번 더 멈춘다.
  await stopLoop(guildId, userId);

  await cleanUp(client, guildId, state.userId, state.previousNickname);

  logger.info(
    releasedBy === null
      ? `타살버 기간 만료 (${key(guildId, userId)})`
      : `타살버 해제됨 (${key(guildId, userId)})`,
  );

  const actor = await client.users.fetch(state.appliedBy).catch(() => client.user);
  if (actor === null) return true;

  await sendEndNotice(
    client,
    { channelId: state.channelId, messageId: state.messageId },
    {
      effect: "타살버",
      target: `<@${userId}>`,
      until: new Date(state.until),
      note: state.reason ?? null,
      reason: releasedBy === null ? { kind: "expired" } : { kind: "released", byId: releasedBy },
      targetLeft: await hasLeft(client, guildId, userId),
      user: actor,
    },
  );

  return true;
}

/**
 * 역할을 빼고 별명을 되돌린다. 대상이 이미 나갔으면 할 수 있는 게 없다.
 *
 * 멤버를 먼저 받아 오지 않고 id 로 바로 한다. 받아 오기가 잠깐 막힌 것을 「나갔다」 로 읽으면
 * 기록은 이미 지워졌는데 역할은 남아, 풀어 줄 길이 없어진다.
 */
async function cleanUp(
  client: Client,
  guildId: string,
  userId: string,
  previousNickname: string | null,
): Promise<void> {
  try {
    const guild = await client.guilds.fetch(guildId);
    // 캐시를 보고 거르지 않는다. 반복이 방금 붙인 역할은 게이트웨이 이벤트가 오기 전까지
    // 캐시에 없어서, 거르면 역할이 영영 남는다. 없는 역할을 빼는 요청은 아무 일도 안 한다.
    const roleId = await getRoleId(guildId);
    if (roleId !== null) {
      await guild.members
        .removeRole({ user: userId, role: roleId, reason: "타살버 종료" })
        .catch((error: unknown) => {
          if (!isUnknownMember(error)) logger.warn(`타살버: 역할을 빼지 못했습니다 (${userId})`, error);
        });
    }

    // 별명은 걸기 전 값으로. null 이면 별명을 지워 사용자명으로 되돌린다.
    await guild.members
      .edit(userId, { nick: previousNickname, reason: "타살버 종료" })
      .catch((error: unknown) => {
        if (!isUnknownMember(error)) logger.warn(`타살버: 별명을 되돌리지 못했습니다 (${userId})`, error);
      });
  } catch (error) {
    logger.error(`타살버 뒷정리 실패 (${key(guildId, userId)})`, error);
  }
}

/**
 * 나갔다 들어온 사람에게 **남은 기간만큼** 다시 건다. 걸려 있지 않으면 아무것도 하지 않는다.
 *
 * 끝나는 예약은 나가 있는 동안에도 살아 있으므로 건드리지 않는다. 되돌릴 별명도 처음
 * 걸 때 적어 둔 것 그대로다.
 */
export async function resumeTasalbeo(member: GuildMember): Promise<boolean> {
  const { client, guild, id } = member;

  const roleId = await getRoleId(guild.id);
  const state = await getState(guild.id, id);
  if (state === undefined || state.until <= Date.now()) return false;

  // 여기부터 별명을 보낼 때까지 기다리는 것이 없어야 한다. 그 사이에 타살버가 풀리면
  // 뒷정리가 먼저 지나가고, 뒤늦게 붙인 별명은 되돌릴 사람이 없다.
  if (roleId !== null) startLoop(client, guild.id, id, roleId);

  try {
    await member.setNickname(NICKNAME, "타살버 — 다시 들어옴");
  } catch (error) {
    logger.warn(`타살버: 다시 들어온 사람의 별명을 바꾸지 못했습니다 (${key(guild.id, id)})`, error);
  }

  logger.info(`타살버: 다시 들어온 사람에게 이어서 겁니다 (${key(guild.id, id)})`);
  return true;
}

/** 부팅 시 저장된 타살버를 되살린다. 이미 지난 것은 바로 정리한다. */
export async function restoreTasalbeo(client: Client): Promise<number> {
  const states = await allStates();

  for (const { guildId, state } of states) {
    if (state.until <= Date.now()) {
      // 봇이 꺼져 있는 동안 끝났다 — 뒷정리와 알림을 지금 한다.
      void finish(client, guildId, state.userId, null);
      continue;
    }

    scheduleEnd(client, guildId, state.userId, state.until);

    const roleId = await getRoleId(guildId);
    if (roleId !== null) startLoop(client, guildId, state.userId, roleId);
  }

  return states.length;
}
