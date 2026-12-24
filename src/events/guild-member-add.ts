import { Events } from "discord.js";

import { resumeTasalbeo } from "../tasalbeo/scheduler.js";
import { defineEvent } from "../types.js";

/** 타살버가 걸린 채 나갔다 들어온 사람에게 다시 건다. 나가면 역할도 별명도 벗겨진다. */
export default defineEvent({
  name: Events.GuildMemberAdd,
  async execute(member) {
    await resumeTasalbeo(member);
  },
});
