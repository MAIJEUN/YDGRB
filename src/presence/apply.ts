import { ActivityType } from "discord.js";
import type { Client, PresenceData } from "discord.js";

import { logger } from "../logger.js";
import { DEFAULT_STATUS, savedPresence, type SavedPresence } from "./store.js";

/** 아무도 `/상메시지` 를 안 썼을 때. */
const DEFAULT_PRESENCE: PresenceData = {
  status: DEFAULT_STATUS,
  activities: [{ name: "/소원권 패널", type: ActivityType.Listening }],
};

function toPresence(saved: SavedPresence): PresenceData {
  return {
    status: saved.status,
    // Custom 은 「듣는 중」 같은 말 없이 적은 글자만 나온다. 보이는 것은 state 쪽이다.
    activities: [{ name: "Custom Status", type: ActivityType.Custom, state: saved.message }],
  };
}

/** 정해 둔 상태 메시지를 봇에 건다. 정해 둔 것이 없거나 못 읽으면 기본값으로. */
export async function applyPresence(client: Client<true>): Promise<void> {
  let saved: SavedPresence | null = null;
  try {
    saved = await savedPresence();
  } catch (error) {
    logger.error("상태 메시지를 읽지 못해 기본값을 씁니다", error);
  }

  client.user.setPresence(saved === null ? DEFAULT_PRESENCE : toPresence(saved));
}
