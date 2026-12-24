import { PermissionFlagsBits } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";

import { logger } from "../logger.js";
import { channelMessage, editResponse, response } from "../ui/response.js";
import { MODE_LABEL, type Mode } from "./ids.js";
import { activeRun, beginRun, type ActiveRun } from "./registry.js";
import { applyNickname, memberFetchRetryDelay } from "./runner.js";
import { cancelAllExpiry, cancelExpiry, scheduleExpiry } from "./scheduler.js";
import {
  clearAllStates,
  clearState,
  getState,
  setState,
  statesOf,
  type NicknameState,
} from "./store.js";
import { preparingView, progressView, resultView, type ViewOptions } from "./views.js";
import { speak } from "../ui/tone.js";

export interface RunOptions {
  readonly mode: Mode;
  /** null 이면 별명을 지운다 (바사삭). */
  readonly nickname: string | null;
  readonly expiresAt: number | null;
  /** 비어 있으면 서버 전원. */
  readonly targetIds: readonly string[];
}

async function refuse(
  interaction: ChatInputCommandInteraction,
  title: string,
  description: string,
): Promise<void> {
  await interaction.reply(
    response({ status: "failure", title, description, user: interaction.user }),
  );
}

/** 예약 한 칸. `state` 가 undefined 면 그 칸은 비어 있었다. */
interface Slot {
  readonly targetId: string | null;
  readonly state: NicknameState | undefined;
}

/** 이번 작업이 손댈 칸들의 **지금 모습**. 실패했을 때 되돌리려고 떠 둔다. */
async function slotsBefore(guildId: string, options: RunOptions): Promise<Slot[]> {
  if (options.targetIds.length > 0) {
    return Promise.all(
      options.targetIds.map(async (targetId) => ({ targetId, state: await getState(guildId, targetId) })),
    );
  }

  // 서버 전체 바사삭은 개별 예약까지 지운다.
  if (options.mode === "basasak") {
    return (await statesOf(guildId)).map((state) => ({ targetId: state.targetId ?? null, state }));
  }
  return [{ targetId: null, state: await getState(guildId, null) }];
}

/**
 * 예약을 떠 둔 모습으로 되돌린다. **한 명도 못 바꿨을 때** 쓴다.
 *
 * 안 되돌리면 걸리지도 않은 뚜따이가 끝났다며 서버 전원의 별명을 지운다. 바사삭 쪽은
 * 거꾸로, 별명은 그대로인데 저절로 풀릴 예약만 사라진다.
 */
async function restoreSchedule(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  slots: readonly Slot[],
): Promise<void> {
  for (const { targetId, state } of slots) {
    cancelExpiry(guildId, targetId);

    if (state === undefined) {
      await clearState(guildId, targetId);
      continue;
    }

    await setState(guildId, { ...state, targetId });
    if (state.expiresAt !== null) scheduleExpiry(interaction.client, guildId, targetId, state.expiresAt);
  }
}

/**
 * 저장된 예약을 이번 작업에 맞게 갈아 끼운다.
 *
 * 예약은 대상별로 따로 잡는다 — 전체 대상은 `null` 한 칸, 지목한 사람은 각자 한 칸.
 */
async function updateSchedule(
  interaction: ChatInputCommandInteraction,
  guildId: string,
  options: RunOptions,
  messageId: string | null,
): Promise<void> {
  const wholeServer = options.targetIds.length === 0;
  const slots: (string | null)[] = wholeServer ? [null] : [...options.targetIds];

  if (options.mode === "dduttai" && options.nickname !== null) {
    for (const targetId of slots) {
      await setState(guildId, {
        nickname: options.nickname,
        appliedBy: interaction.user.id,
        appliedAt: Date.now(),
        expiresAt: options.expiresAt,
        channelId: interaction.channelId,
        messageId,
        targetId,
      });

      if (options.expiresAt === null) cancelExpiry(guildId, targetId);
      else scheduleExpiry(interaction.client, guildId, targetId, options.expiresAt);
    }
    return;
  }

  // 서버 전체 바사삭은 모두의 별명을 지우므로 개별 예약까지 전부 정리한다.
  if (wholeServer) {
    cancelAllExpiry(guildId);
    await clearAllStates(guildId);
    return;
  }

  for (const targetId of slots) {
    cancelExpiry(guildId, targetId);
    await clearState(guildId, targetId);
  }
}

/**
 * 뚜따이와 바사삭이 공유하는 실행 흐름.
 *
 * 서버 전원이 대상일 때만 작업 레지스트리를 지난다 — 돌던 작업을 취소하고 멈출 때까지 기다린다.
 * 한 명만 바꾸는 경우는 요청 한 번이면 끝나므로 취소할 새도 없고, 큰 작업을 밀어낼 이유도 없다.
 */
export async function runNicknameChange(
  interaction: ChatInputCommandInteraction,
  options: RunOptions,
): Promise<void> {
  const { guild } = interaction;
  if (guild === null) {
    await refuse(interaction, "서버 전용", speak("이 명령은 서버 안에서만 사용할 수 있어요."));
    return;
  }

  // 봇에게 권한이 없으면 전원 실패한다. 한 명씩 실패시키지 말고 미리 막는다.
  if (guild.members.me?.permissions.has(PermissionFlagsBits.ManageNicknames) !== true) {
    await refuse(
      interaction,
      speak("봇 권한이 없습니다"),
      speak("봇에게 **별명 관리(Manage Nicknames)** 권한을 주세요. 서버 설정 > 역할 에서 봇 역할에 추가할 수 있습니다."),
    );
    return;
  }

  const view: ViewOptions = { ...options, user: interaction.user };
  const label = MODE_LABEL[options.mode];

  const wholeServer = options.targetIds.length === 0;

  // 돌던 작업이 있으면 멈출 때까지 기다려야 하는데, 디스코드는 3초 안에 답하라고 한다.
  // 그때만 「받았다」 고 먼저 답해 둔다.
  if (wholeServer && activeRun(guild.id) !== undefined) await interaction.deferReply({ flags: ["Ephemeral"] });

  const run: ActiveRun | null = wholeServer
    ? await beginRun(guild.id, options.mode, interaction.user.id)
    : null;

  try {
    const preparing = preparingView(view, run);
    if (interaction.deferred) await interaction.editReply(editResponse(preparing));
    else await interaction.reply(response(preparing));

    // 만료 알림을 이 메시지에 답장으로 달기 위해 id 를 챙겨 둔다.
    // 못 가져와도 작업 자체는 계속한다 — 그때는 채널에 그냥 남긴다.
    const messageId = await interaction
      .fetchReply()
      .then((message) => message.id)
      .catch(() => null);

    // 예약을 먼저 저장한다 — 작업 중에 봇이 꺼져도 만료 예약은 남아 있어야 한다.
    const before = await slotsBefore(guild.id, options);
    await updateSchedule(interaction, guild.id, options, messageId);

    let result;
    try {
      result = await applyNickname({
        guild,
        nickname: options.nickname,
        targetIds: options.targetIds,
        reason: `${label} — ${interaction.user.tag}`,
        shouldStop: () => run?.cancelled === true,
        onProgress: async (progress) => {
          await interaction.editReply(editResponse(progressView(view, progress, run)));
        },
      });
    } catch (error) {
      // 멤버를 못 받아 온 것이라 아직 아무도 안 바꿨다.
      await restoreSchedule(interaction, guild.id, before);

      const throttled = memberFetchRetryDelay(error) !== undefined;

      // 요청 제한은 스택 트레이스를 남길 만한 오류가 아니다.
      if (throttled) logger.warn(`${label}: 멤버 목록 요청이 제한되어 포기했습니다.`);
      else logger.error(`${label} 실행 중 오류`, error);

      await interaction.editReply(
        editResponse({
          status: "failure",
          title: `${label} 실패`,
          description: throttled
            ? speak("디스코드가 멤버 목록 요청을 잠시 제한했습니다. 조금 뒤에 다시 시도해 주세요.")
            : wholeServer
              ? speak("멤버 목록을 받아오지 못했습니다. 봇의 **서버 멤버(Server Members)** 특권 인텐트가 켜져 있는지 확인해 주세요.")
              : speak("대상을 찾지 못했습니다. 서버에 없는 사람일 수 있어요."),
          error,
          user: interaction.user,
        }),
      );
      return;
    }

    if (result.changed + result.skipped === 0) await restoreSchedule(interaction, guild.id, before);

    if (result.failures.length > 0) {
      logger.info(`${label} 실패 사유 — ${result.failures.join(" / ")}`);
    }
    if (result.cancelled) {
      logger.info(`${label} 취소됨 — ${result.done}/${result.total}명까지 진행`);
    }

    const final = resultView(view, result, run);

    try {
      await interaction.editReply(editResponse(final));
    } catch (error) {
      // 15분을 넘겨 토큰이 만료된 경우 — 결과를 잃지 않도록 채널에 새로 남긴다.
      logger.warn("결과 표시 실패 — 채널에 새로 보냅니다", error);
      if (interaction.channel?.isSendable() === true) {
        await interaction.channel.send(channelMessage(final));
      }
    }
  } finally {
    // 다음 작업이 이 작업을 기다리고 있을 수 있으므로 반드시 알린다.
    run?.finish();
  }
}
