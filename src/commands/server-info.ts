import { InteractionContextType, SlashCommandBuilder } from "discord.js";

import { serverView } from "../info/views.js";
import { editResponse, response } from "../ui/response.js";
import { defineCommand } from "../types.js";
import { speak } from "../ui/tone.js";

/** `/서ser버ber정jung보bow` — 이 서버에 대해 보여 줄 수 있는 것을 전부 보여 준다. */
export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("서ser버ber정jung보bow")
    .setDescription(speak("이 서버의 정보를 보여줍니다."))
    .setContexts(InteractionContextType.Guild),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) {
      await interaction.reply(
        response({
          status: "failure",
          title: "서버 전용",
          description: speak("이 명령은 서버 안에서만 사용할 수 있어요."),
          user: interaction.user,
        }),
      );
      return;
    }

    // 디스코드에 물어보고 와야 하는 것이 있다. 3초를 넘기면 답할 수 없게 되므로 먼저 받아 둔다.
    // 나만 보기는 이때 정해지고 나중에 못 바꾼다.
    await interaction.deferReply({ flags: ["Ephemeral"] });

    // 스티커는 기본으로 캐시되지 않는다. 없으면 0개로 보이므로 한 번 받아 온다.
    await interaction.guild.stickers.fetch().catch(() => null);

    await interaction.editReply(editResponse(serverView(interaction.guild, interaction.user)));
  },
});
