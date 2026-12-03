import type { Client } from "discord.js";

import { logger } from "../logger.js";
import { OFF_MS, ON_MS } from "./ids.js";

/**
 * 역할을 **2초 붙였다 5초 뺐다** 반복한다.
 *
 * 타이머 하나만 들고 다음 단계를 예약하는 식이라 언제든 끊을 수 있다.
 * 봇이 꺼지면 반복도 멈춘다 — 다시 켜질 때 `restore` 가 되살린다.
 */

/** 연달아 이만큼 실패하면 포기한다 (역할이 지워졌거나 권한을 잃은 경우). */
const MAX_FAILURES = 3;

interface Loop {
  timer: NodeJS.Timeout;
  failures: number;
  /** 끊긴 뒤 늦게 도착한 응답이 다음 단계를 예약하지 못하게 하는 표식. */
  stopped: boolean;
  /**
   * 지금 날아가고 있는 역할 요청. 없으면 이미 끝난 Promise.
   *
   * 멈춘 뒤 뒷정리가 역할을 빼는데, 그보다 **늦게** 「붙이기」 가 도착하면 역할이 영영
   * 남는다 — 채팅이 계속 막힌다. 뒷정리는 이것이 끝나기를 기다린 뒤에 뺀다.
   */
  inFlight: Promise<void>;
}

const loops = new Map<string, Loop>();

function key(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

export function isLooping(guildId: string, userId: string): boolean {
  return loops.has(key(guildId, userId));
}

/**
 * 반복을 멈춘다. 역할을 빼는 것은 호출부(뒷정리)가 한다.
 *
 * 돌려주는 Promise 는 **이미 보낸 역할 요청**이 끝나는 때다 — 뒷정리는 이것을 기다린 뒤에
 * 역할을 빼야 한다. 기다릴 필요가 없으면 버려도 된다.
 */
export function stopLoop(guildId: string, userId: string): Promise<void> {
  const id = key(guildId, userId);
  const loop = loops.get(id);
  if (loop === undefined) return Promise.resolve();

  loop.stopped = true;
  clearTimeout(loop.timer);
  loops.delete(id);
  return loop.inFlight;
}

export function startLoop(client: Client, guildId: string, userId: string, roleId: string): void {
  // 다시 거는 것이라 기다리지 않는다 — 새 반복이 곧 붙였다 뺐다 하며 덮어쓴다.
  void stopLoop(guildId, userId);

  const id = key(guildId, userId);
  const loop: Loop = {
    timer: setTimeout(() => {}, 0),
    failures: 0,
    stopped: false,
    inFlight: Promise.resolve(),
  };
  loops.set(id, loop);

  const step = async (attach: boolean): Promise<void> => {
    if (loop.stopped) return;

    const request = (async (): Promise<void> => {
      const guild = await client.guilds.fetch(guildId);
      const member = await guild.members.fetch(userId);

      // 조회하는 사이에 멈췄으면 보내지 않는다 — 뒷정리가 뺀 역할을 도로 붙이게 된다.
      if (loop.stopped) return;

      if (attach) await member.roles.add(roleId, "타살버 — 채팅 막기");
      else await member.roles.remove(roleId, "타살버 — 잠깐 풀기");
    })();
    loop.inFlight = request.catch(() => undefined);

    try {
      await request;
      loop.failures = 0;
    } catch (error) {
      loop.failures += 1;

      if (loop.failures >= MAX_FAILURES) {
        logger.warn(`타살버: 역할 반복을 포기합니다 (${id}) — ${String(error)}`);
        void stopLoop(guildId, userId);
        return;
      }

      logger.debug(`타살버: 역할 ${attach ? "붙이기" : "빼기"} 실패 (${id})`, error);
    }

    if (loop.stopped) return;

    // 붙였으면 2초 뒤에 빼고, 뺐으면 5초 뒤에 다시 붙인다.
    loop.timer = setTimeout(() => {
      void step(!attach);
    }, attach ? ON_MS : OFF_MS);
  };

  void step(true);
}

/** 디버그용 — 지금 돌고 있는 반복. `failures` 가 쌓이면 곧 포기한다는 뜻이다. */
export function runningLoops(): { guildId: string; userId: string; failures: number }[] {
  return [...loops].map(([id, loop]) => {
    const [guildId = "", userId = ""] = id.split(":");
    return { guildId, userId, failures: loop.failures };
  });
}

/** 모든 반복을 멈춘다 — 종료할 때 타이머를 남기지 않기 위해. */
export function stopAllLoops(): void {
  for (const [id, loop] of loops) {
    loop.stopped = true;
    clearTimeout(loop.timer);
    loops.delete(id);
  }
}
