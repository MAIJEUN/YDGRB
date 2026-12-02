import type { Client } from "discord.js";

import { logger } from "../logger.js";
import { channelMessage } from "../ui/response.js";
import type { ShieldUse } from "./store.js";
import { shieldUsedView } from "./views.js";

/**
 * 보호권을 쓴 사람들에게 DM 을 보낸다. 하나씩 차례로 — 한꺼번에 쏘면 디스코드가 막는다.
 *
 * DM 이 막혀 있거나 서버를 떠났으면 조용히 넘어간다. 보호권은 이미 쓰였고, 알림은 덤이다.
 */
export async function sendShieldNotices(
  client: Client,
  guildName: string,
  uses: readonly ShieldUse[],
): Promise<void> {
  for (const use of uses) {
    try {
      const target = await client.users.fetch(use.userId);
      await target.send(channelMessage(shieldUsedView(guildName, use, target)));
    } catch (error) {
      logger.debug(`출헉: 보호권 DM 을 보내지 못했습니다 (${use.userId})`, error);
    }
  }
}
