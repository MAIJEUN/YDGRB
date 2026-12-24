import { Events } from "discord.js";

import { restoreGames } from "../games/runner.js";
import { logger } from "../logger.js";
import { restoreExpirySchedules } from "../nickname/scheduler.js";
import { applyPresence } from "../presence/apply.js";
import { restoreTasalbeo } from "../tasalbeo/scheduler.js";
import { restoreTimeoutSchedules } from "../timeout/scheduler.js";
import { defineEvent } from "../types.js";

/**
 * 복구 하나를 돌린다. 터져도 **다음 복구는 돈다.**
 *
 * 넷을 그냥 이어 부르면 앞의 것 하나가 던지는 순간(파일이 깨졌다든지) 뒤의 것이 전부
 * 건너뛰어진다 — 타살버 역할이 안 빠지고, 모집 중이던 판의 버튼이 죽는다.
 */
async function attempt<T>(name: string, restore: () => Promise<T>): Promise<T | undefined> {
  try {
    return await restore();
  } catch (error) {
    logger.error(`${name} 복구 실패`, error);
    return undefined;
  }
}

export default defineEvent({
  name: Events.ClientReady,
  once: true,
  async execute(client) {
    logger.info(`로그인 완료 — ${client.user.tag} (서버 ${client.guilds.cache.size}개)`);

    await attempt("상태 메시지", () => applyPresence(client));
    // 연결이 끊겼다가 **새로** 맺히면 디스코드 쪽 상태가 비어 있다. 그때마다 다시 건다.
    client.on(Events.ShardReady, () => void attempt("상태 메시지", () => applyPresence(client)));

    // 뚜따이 기간이 걸려 있던 서버의 자동 바사삭 예약을 되살린다.
    const restored = await attempt("뚜따이 만료 예약", () => restoreExpirySchedules(client));
    if (restored !== undefined && restored > 0) logger.info(`뚜따이 만료 예약 ${restored}건 복구`);

    // 타임아웃 종료 알림 예약도 마찬가지로 되살린다.
    const timeouts = await attempt("타임아웃 종료 알림 예약", () => restoreTimeoutSchedules(client));
    if (timeouts !== undefined && timeouts > 0) logger.info(`타임아웃 종료 알림 예약 ${timeouts}건 복구`);

    // 타살버는 예약뿐 아니라 역할 넣었다 빼는 반복까지 되살린다.
    const tasalbeo = await attempt("타살버", () => restoreTasalbeo(client));
    if (tasalbeo !== undefined && tasalbeo > 0) logger.info(`타살버 ${tasalbeo}건 복구`);

    // 모집 중이던 판은 되살리고, 진행 중이던 판은 접는다.
    const games = await attempt("게임", () => restoreGames(client));
    if (games !== undefined && games.restored > 0) logger.info(`게임 모집 ${games.restored}건 복구`);
    if (games !== undefined && games.aborted > 0) logger.info(`진행 중이던 게임 ${games.aborted}건 정리`);
  },
});
