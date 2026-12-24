import {
  AttachmentBuilder,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

import { ACTION, ATTENDANCE, FIELD, MAX_TEXT_LENGTH, MODAL_ID } from "../attendance/ids.js";
import { renderText } from "../attendance/image.js";
import { sendShieldNotices } from "../attendance/notify.js";
import { fragmentsOf, rewardsFor } from "../attendance/rewards.js";
import { checkIn, daysOf, getExtra, getToday, recordGain, topAttender, type Gain } from "../attendance/store.js";
import {
  EMPTY_BOARD,
  IMAGE_NAME,
  extraSuccessView,
  successView,
  todayView,
} from "../attendance/views.js";
import { logger } from "../logger.js";
import { Repaint } from "../ui/repaint.js";
import { channelMessage, messageEdit, messageLink, response } from "../ui/response.js";
import { customId, defineComponentHandler, type ComponentInteraction } from "../types.js";
import { formatBalanceChange } from "../wish/format.js";
import { applyBalanceChange } from "../wish/store.js";
import { speak } from "../ui/tone.js";

/**
 * 출헉 버튼과 받아쓰기 모달.
 *
 * 버튼은 출헉 메시지에 붙어 있고, 그 메시지는 봇을 재시작해도 그대로 남는다.
 * customId 에 정답을 싣지 않고 저장된 것을 그때그때 읽으므로,
 * 어제 메시지의 버튼을 눌러도 오늘 것으로 판정되지 않는다.
 *
 * 덤(「그래도 계속」으로 올린 것)은 id 를 customId 에 실어 구분한다.
 * 받아쓰기는 똑같이 하지만 출헉으로 세지 않는다.
 */
export default defineComponentHandler({
  namespace: ATTENDANCE,
  async execute(interaction, args) {
    const [action, extraId] = args;

    const guildId = interaction.guildId;
    if (guildId === null) {
      await fail(interaction, "서버 전용", speak("이 기능은 서버 안에서만 쓸 수 있어요."));
      return;
    }

    switch (action) {
      case ACTION.check:
        await openAnswerModal(interaction, guildId, extraId);
        return;

      case ACTION.again:
        await postExtra(interaction, guildId, extraId);
        return;

      case MODAL_ID.answer:
        await submitAnswer(interaction, guildId, extraId);
        return;

      default:
        logger.warn(`출헉: 모르는 customId ${interaction.customId}`);
        await fail(interaction, "처리할 수 없음", speak("알 수 없는 동작입니다."));
    }
  },
});

async function fail(
  interaction: ComponentInteraction,
  title: string,
  description: string,
): Promise<void> {
  if (!interaction.isRepliable()) return;

  await interaction.reply(
    response({ status: "failure", title, description, user: interaction.user }),
  );
}

// ─────────────────────────────────────────────────────────────
// 받아쓰기
// ─────────────────────────────────────────────────────────────

/** 정답은 여기 싣지 않는다 — 모달 내용은 클라이언트가 다 볼 수 있다. */
function answerModal(extraId: string | undefined): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(
      extraId === undefined
        ? customId(ATTENDANCE, MODAL_ID.answer)
        : customId(ATTENDANCE, MODAL_ID.answer, extraId),
    )
    .setTitle("출헉")
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(speak("이미지에 적힌 글자를 그대로 적어 주세요"))
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(FIELD.answer)
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(MAX_TEXT_LENGTH),
        ),
    );
}

/** 받아 적을 글자, 아니면 왜 못 하는지. */
type Target = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly why: string };

/**
 * 이 버튼이 가리키는 글자. 오늘 것이 아니면 왜 안 되는지를 돌려준다.
 *
 * 버튼에는 날짜가 없다 — 어제 메시지의 버튼도 오늘 글자를 읽어 버린다. 그래서 **버튼이
 * 붙은 메시지가 오늘의 출헉 메시지인지** 견준다. 새 출헉이 올라와 있으면 그리로 안내한다.
 * 메시지를 모르면(`messageId` null) 견주지 않는다.
 */
async function targetOf(guildId: string, extraId: string | undefined, messageId: string | null): Promise<Target> {
  if (extraId !== undefined) {
    const extra = await getExtra(guildId, extraId);
    return extra === null
      ? { ok: false, why: speak("오늘 올라온 출헉에서만 참여할 수 있어요.") }
      : { ok: true, text: extra.text };
  }

  const today = await getToday(guildId);
  if (today === null) return { ok: false, why: speak("오늘 출헉은 아직 안 올라왔어요.") };

  if (messageId !== null && messageId !== today.messageId) {
    const link = messageLink(guildId, today.channelId, today.messageId);
    return {
      ok: false,
      why:
        link === null
          ? speak("새 출헉이 올라왔어요. 최신 출헉에서 해 주세요.")
          : speak(`새 출헉이 올라왔어요. [최신 출헉](${link})에서 해 주세요.`),
    };
  }

  return { ok: true, text: today.text };
}

async function openAnswerModal(
  interaction: ComponentInteraction,
  guildId: string,
  extraId: string | undefined,
): Promise<void> {
  if (!interaction.isButton()) return;

  // 어제 메시지의 버튼일 수 있다.
  const target = await targetOf(guildId, extraId, interaction.message.id);
  if (!target.ok) {
    await fail(interaction, speak("지난 출헉입니다"), target.why);
    return;
  }

  await interaction.showModal(answerModal(extraId));
}

/** 받아 적은 글자를 견준다. 앞뒤 공백만 봐 주고 나머지는 그대로 맞아야 한다. */
function matches(answer: string, text: string): boolean {
  return answer.trim() === text.trim();
}

async function submitAnswer(
  interaction: ComponentInteraction,
  guildId: string,
  extraId: string | undefined,
): Promise<void> {
  if (!interaction.isModalSubmit()) return;

  // 모달을 띄운 사이에 새 출헉이 올라왔을 수 있다 — 다시 견준다.
  const target = await targetOf(guildId, extraId, interaction.isFromMessage() ? interaction.message.id : null);
  if (!target.ok) {
    await fail(interaction, speak("지난 출헉입니다"), target.why);
    return;
  }

  if (!matches(interaction.fields.getTextInputValue(FIELD.answer), target.text)) {
    await fail(interaction, "출헉 실패", speak("적은 글자가 이미지와 다릅니다. 다시 확인해 주세요."));
    return;
  }

  // 덤은 맞혀도 출헉으로 세지 않는다.
  if (extraId !== undefined) {
    await interaction.reply(response(extraSuccessView(interaction.user)));
    return;
  }

  const result = await checkIn(guildId, interaction.user.id);
  if (!result.ok) {
    await fail(interaction, speak("이미 했습니다"), speak("오늘은 이미 출헉했어요."));
    return;
  }

  // 순위 · 연속 · 누적 보상을 한 번에 넣는다. 보호권은 출헉 기록에 이미 들어갔다.
  const rewards = rewardsFor(result.rank, result.record);
  const fragments = fragmentsOf(rewards);

  let balance: string | undefined;
  let summary = { record: result.record, attenders: result.attenders, gains: {} as Readonly<Record<string, Gain>> };
  if (fragments > 0) {
    const reason = rewards
      .filter((line) => line.item === "fragment")
      .map((line) => line.label)
      .join(" · ");

    const change = await applyBalanceChange(
      guildId,
      interaction.user.id,
      { fragments },
      // 사람이 사유를 적을 자리가 없는 시스템이라 여기서 대신 남긴다 — 역사에 그대로 나온다.
      { note: { source: "출헉 보상", reason } },
    );
    if (change.ok) {
      balance = formatBalanceChange(change);

      // 「출헉으로 받은 조각」 과 순위 칸의 「100개 → 101개」 — 실제로 들어간 수로 적는다.
      const gained = await recordGain(guildId, interaction.user.id, {
        before: change.before.fragments,
        after: change.after.fragments,
      });
      if (gained !== null) summary = gained;
    } else logger.warn(`출헉: 조각을 주지 못했습니다 (${interaction.user.id})`);
  }

  // 성공은 누른 사람에게만 보인다 (response 기본값이 나만 보기).
  await interaction.reply(
    response(
      successView(
        {
          ...summary,
          days: await daysOf(guildId, summary.attenders),
          rank: result.rank,
          rewards,
          shield: result.shield,
        },
        balance,
        interaction.user,
      ),
    ),
  );

  // 채널의 출헉 메시지에는 명단만 늘려 둔다. 모두가 보는 것이라 DM 보다 먼저다.
  await refreshBoard(interaction, guildId);

  // 이번에 보호권을 썼으면 DM 으로도 남긴다 — 나만 보기 안내는 닫으면 사라진다.
  if (result.shield !== null && interaction.guild !== null) {
    await sendShieldNotices(interaction.client, interaction.guild.name, [result.shield]);
  }
}

/**
 * 출헉 메시지를 다시 그린다 — 오늘 출헉한 사람이 하나 늘었으니.
 *
 * **이미지를 다시 올린다.** 처음에는 붙어 있던 첨부를 id 그대로 넘겨 아끼려 했는데,
 * Components V2 메시지에서는 그 목록이 비어 돌아온다. 빈 목록으로 고치면 컨테이너의
 * `attachment://` 참조가 풀려 디스코드가 요청째로 거절한다
 * (`UNFURLED_MEDIA_ITEM_REFERENCED_ATTACHMENT_NOT_FOUND`).
 *
 * 다시 그려도 화면은 그대로다 — 같은 글자는 [늘 같은 그림](../attendance/image.ts)이다.
 * 그림은 여기서 만들므로 새로 받아 올 것도 없다.
 *
 * 못 고쳐도 조용히 넘긴다 — 출헉은 이미 기록됐고, 명단이 한 박자 늦는 것이 전부다.
 *
 * 출헉은 올라온 직후에 몰린다. 그림을 매번 다시 그려 올리므로 [한 번으로 모은다](../ui/repaint.ts) —
 * 저장된 명단을 통째로 그리니 마지막 한 번에 모두 담긴다.
 */
async function refreshBoard(interaction: ComponentInteraction, guildId: string): Promise<void> {
  await boards.run(guildId, () => drawBoard(interaction, guildId));
}

/** 지금 고치는 중인 출헉 메시지. 서버마다 하나다. */
const boards = new Repaint();

async function drawBoard(interaction: ComponentInteraction, guildId: string): Promise<void> {
  const today = await getToday(guildId);
  if (today === null || today.messageId === null) return;

  const channel = await interaction.client.channels.fetch(today.channelId).catch(() => null);
  if (channel === null || !channel.isTextBased()) return;

  const message = await channel.messages.fetch(today.messageId).catch(() => null);
  if (message === null) return;

  // footer 는 판을 올린 사람 그대로여야 한다 — 명단이 늘었다고 주인이 바뀌지 않는다.
  const poster = await interaction.client.users.fetch(today.by).catch(() => null);
  if (poster === null) return;

  const board = {
    top: await topAttender(guildId),
    attenders: today.attenders,
    gains: today.gains ?? {},
    days: await daysOf(guildId, today.attenders),
  };

  await message
    .edit({
      ...messageEdit(todayView(board, poster)),
      files: [new AttachmentBuilder(renderText(today.text), { name: IMAGE_NAME })],
    })
    .catch((error: unknown) => {
      logger.debug("출헉: 명단을 고치지 못했습니다", error);
    });
}

// ─────────────────────────────────────────────────────────────
// 그래도 계속 — 기록되지 않는 덤을 하나 더
// ─────────────────────────────────────────────────────────────

async function postExtra(
  interaction: ComponentInteraction,
  guildId: string,
  extraId: string | undefined,
): Promise<void> {
  if (!interaction.isButton()) return;

  // 버튼은 관리자에게만 갔지만, 눌린 것을 그대로 믿지 않는다.
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) !== true) {
    await fail(interaction, speak("권한이 없습니다"), speak("출헉은 **관리자** 권한을 가진 사람만 올릴 수 있어요."));
    return;
  }

  const extra = extraId === undefined ? null : await getExtra(guildId, extraId);
  if (extra === null) {
    await fail(interaction, speak("올릴 수 없습니다"), speak("올릴 내용을 찾지 못했어요. 명령을 다시 써 주세요."));
    return;
  }

  const channel = interaction.channel;
  if (channel === null || !channel.isSendable()) {
    await fail(interaction, "출헉 실패", speak("이 채널에 메시지를 보낼 수 없어요."));
    return;
  }

  await interaction.deferUpdate();

  try {
    await channel.send({
      ...channelMessage(todayView(EMPTY_BOARD, interaction.user, extra.id)),
      files: [new AttachmentBuilder(renderText(extra.text), { name: IMAGE_NAME })],
    });
  } catch (error) {
    logger.error("출헉 덤 올리기 실패", error);

    await interaction.followUp(
      response({
        status: "failure",
        title: "출헉 실패",
        description: speak("출헉을 올리지 못했습니다."),
        error,
        user: interaction.user,
      }),
    );
  }
}
