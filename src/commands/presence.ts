import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";

import { applyPresence } from "../presence/apply.js";
import { STATUS_LABEL, savePresence, type Status } from "../presence/store.js";
import { defineCommand } from "../types.js";
import { response } from "../ui/response.js";
import { speak } from "../ui/tone.js";

/**
 * `/상메시지 [메시지] [상태]` — 봇의 상태 메시지를 정한다. 관리자만.
 *
 * 상태를 비우면 쓰던 상태를 그대로 둔다. 정한 것은 저장해서 봇을 껐다 켜도 남는다.
 */

const OPTION = { message: "메시지", status: "상태" } as const;

/** 디스코드가 받는 상태 메시지 길이. */
export const MAX_MESSAGE_LENGTH = 128;

function isStatus(value: string | null): value is Status {
  return value !== null && Object.hasOwn(STATUS_LABEL, value);
}

/** 상태 메시지에서는 마크다운이 안 먹는다. 여기서도 적은 글자 그대로 보이게 코드로 감싼다. */
function verbatim(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
}

export default defineCommand({
  data: new SlashCommandBuilder()
    .setName("상메시지")
    .setDescription(speak("봇의 상태 메시지를 정합니다."))
    .setContexts(InteractionContextType.Guild)
    // 디스코드 쪽에서도 권한 없는 사람에게는 아예 안 보이게 한다.
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addStringOption((option) =>
      option
        .setName(OPTION.message)
        .setDescription("상태 메시지에 띄울 글자")
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(MAX_MESSAGE_LENGTH),
    )
    .addStringOption((option) =>
      option
        .setName(OPTION.status)
        .setDescription("비우면 지금 상태 그대로")
        .setChoices(Object.entries(STATUS_LABEL).map(([value, name]) => ({ name, value }))),
    ),

  async execute(interaction) {
    // 서버 설정에서 이 명령을 다른 역할에게 열어 줄 수 있다. 상태는 모든 서버에 보이므로 한 번 더 본다.
    if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) !== true) {
      await interaction.reply(
        response({
          status: "failure",
          title: "상메시지 실패",
          description: speak("서버 관리자만 바꿀 수 있습니다."),
          user: interaction.user,
        }),
      );
      return;
    }

    const message = interaction.options.getString(OPTION.message, true).trim();
    if (message === "") {
      await interaction.reply(
        response({
          status: "failure",
          title: "상메시지 실패",
          description: speak("상태 메시지에 띄울 글자를 적어 주세요."),
          user: interaction.user,
        }),
      );
      return;
    }

    const picked = interaction.options.getString(OPTION.status);
    const { before, now } = await savePresence(message, isStatus(picked) ? picked : null);
    await applyPresence(interaction.client);

    const label = `**${STATUS_LABEL[now.status]}**`;

    await interaction.reply(
      response({
        status: "success",
        title: speak("상태 메시지를 바꿨습니다"),
        fields: [
          { name: "메시지", value: verbatim(now.message) },
          { name: "상태", value: before === now.status ? label : `${STATUS_LABEL[before]} → ${label}` },
        ],
        user: interaction.user,
      }),
    );
  },
});
