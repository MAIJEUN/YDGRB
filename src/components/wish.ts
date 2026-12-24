import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type { Message, ModalBuilder, ModalSubmitInteraction, User } from "discord.js";

import { logger } from "../logger.js";
import { reasonField, readModalReason } from "../ui/reason.js";
import {
  channelMessage,
  editResponse,
  response,
  updateResponse,
  type MessageOptions,
} from "../ui/response.js";
import { defineComponentHandler, type ComponentInteraction } from "../types.js";
import {
  fromMessage,
  galleryFiles,
  galleryImages,
  keptAttachments,
  prepareUploads,
  shownMedia,
  toUploadFiles,
} from "../ui/attachments.js";
import {
  MAX_DECIMALS,
  MIN_DECIMALS,
  amountError,
  formatAmount,
  maxAmount,
  parseAmount,
  quantize,
} from "../wish/amount.js";
import { formatBalance, formatBalanceChange, formatBalanceChangeFor } from "../wish/format.js";
import {
  ACTION,
  DIRECTION,
  FIELD,
  ITEM,
  ITEM_LABEL,
  ITEM_UNIT,
  MODAL_ID,
  PANEL,
  WISH,
  isDirection,
  isItem,
  isPanelKind,
  type Item,
} from "../wish/ids.js";
import { bloodModal, configModal, grantModal, useModal, wasteModal } from "../wish/modals.js";
import { wishDecidedRows, wishDecisionRows } from "../wish/panels.js";
import {
  MAX_FRAGMENTS_PER_TICKET,
  MIN_FRAGMENTS_PER_TICKET,
  applyBalanceChange,
  applyBalanceChanges,
  attachWishMessage,
  createWish,
  deleteWish,
  getBalance,
  getSettings,
  resolveWish,
  setDecimals,
  updateSettings,
  type BalanceDelta,
  type RankSort,
} from "../wish/store.js";
import type { Balance, WishAttachment, WishRecord } from "../wish/types.js";
import { checkView, historyView, noticeView, panelView, rankView } from "../wish/views.js";
import { speak } from "../ui/tone.js";

/**
 * 소원권 시스템의 모든 버튼 · 셀렉트 메뉴 · 모달을 처리한다.
 * customId 는 `wish:<동작>[:인자…]` 형태다.
 */
export default defineComponentHandler({
  namespace: WISH,
  async execute(interaction, args) {
    const [action, ...rest] = args;

    const guildId = interaction.guildId;
    if (guildId === null) {
      await fail(interaction, "서버 전용", speak("이 기능은 서버 안에서만 쓸 수 있어요."));
      return;
    }

    switch (action) {
      // 비활성 버튼(페이지 표시) — 눌려도 아무 일도 하지 않는다.
      case ACTION.noop:
        await interaction.deferUpdate();
        return;

      case ACTION.panel:
        await switchPanel(interaction, guildId, rest[0]);
        return;

      // ── 확인 · 랭킹 ─────────────────────────────────────────
      // 패널에서 누르면 채널에 공개로 띄우고(패널은 그대로), 그 뒤 드롭다운·페이지 조작은
      // 공개된 그 메시지를 갱신한다. 읽기 전용이라 다른 사람이 눌러도 문제없다.
      case ACTION.check:
        await openPublicView(
          interaction,
          await checkView(guildId, interaction.user.id, interaction.user),
        );
        return;

      case ACTION.checkSelect: {
        if (!interaction.isUserSelectMenu()) return;

        const targetId = interaction.values[0] ?? interaction.user.id;
        // 역사를 펴 둔 채 사람을 바꿨으면 그 사람 역사를 이어서 보여 준다.
        await replaceView(
          interaction,
          await checkView(guildId, targetId, interaction.user, rest[0] === "1"),
        );
        return;
      }

      /**
       * 역사 펼치기·접기. customId 에 **눌렀을 때 갈 상태**가 실려 있다.
       *
       * 「확인으로」 도 같은 자리를 쓴다 — 접힌 확인 화면으로 돌아가는 것이 곧 접기다.
       */
      case ACTION.history: {
        const [targetId = interaction.user.id, open] = rest;
        await replaceView(
          interaction,
          await checkView(guildId, targetId, interaction.user, open === "1"),
        );
        return;
      }

      /** 날짜를 골랐다 — 그날 하루를 통째로 보여 준다. */
      case ACTION.historyDay: {
        if (!interaction.isStringSelectMenu()) return;

        const targetId = rest[0] ?? interaction.user.id;
        const date = interaction.values[0];
        if (date === undefined) return;

        await replaceView(interaction, await historyView(guildId, targetId, date, interaction.user));
        return;
      }

      case ACTION.rank:
        await openPublicView(
          interaction,
          await rankView(guildId, "tickets", 0, interaction.user),
        );
        return;

      case ACTION.rankPage:
        await replaceView(
          interaction,
          await rankView(guildId, parseSort(rest[0]), parsePage(rest[1]), interaction.user),
        );
        return;

      case ACTION.rankSort: {
        if (!interaction.isStringSelectMenu()) return;
        await replaceView(
          interaction,
          await rankView(guildId, parseSort(interaction.values[0]), parsePage(rest[0]), interaction.user),
        );
        return;
      }

      case ACTION.craft:
        await craft(interaction, guildId);
        return;

      case ACTION.use:
        await openWishModal(interaction, guildId);
        return;

      case ACTION.waste:
        await showModal(interaction, wasteModal());
        return;

      case ACTION.grant:
        if (await denyNonAdmin(interaction)) return;
        await showModal(interaction, grantModal((await getSettings(guildId)).decimals));
        return;

      case ACTION.config:
        if (await denyNonAdmin(interaction)) return;
        // 현재 값을 채워서 띄운다 — 한 항목만 바꾸고 싶을 때 나머지를 다시 입력하지 않도록.
        await showModal(interaction, configModal(await getSettings(guildId)));
        return;

      case ACTION.blood:
        if (await denyNonAdmin(interaction)) return;
        await showModal(interaction, bloodModal((await getSettings(guildId)).decimals));
        return;

      case ACTION.accept:
      case ACTION.reject:
        await decideWish(interaction, guildId, rest[0], action === ACTION.accept);
        return;

      // ── 모달 제출 ────────────────────────────────────────────
      case MODAL_ID.waste:
        await submitWaste(interaction, guildId);
        return;

      case MODAL_ID.use:
        await submitWish(interaction, guildId);
        return;

      case MODAL_ID.grant:
        await submitGrant(interaction, guildId);
        return;

      case MODAL_ID.blood:
        await submitBlood(interaction, guildId);
        return;

      case MODAL_ID.config:
        await submitConfig(interaction, guildId);
        return;

      default:
        logger.warn(`소원권: 모르는 customId ${interaction.customId}`);
        await fail(interaction, "처리할 수 없음", speak("알 수 없는 동작입니다."));
    }
  },
});

// ─────────────────────────────────────────────────────────────
// 공통 도우미
// ─────────────────────────────────────────────────────────────

/**
 * 패널 메시지를 그 자리에서 갱신한다.
 * 모달이 패널에서 열렸다면 모달 제출도 같은 메시지를 고친다.
 *
 */
async function replaceView(interaction: ComponentInteraction, view: MessageOptions): Promise<void> {
  // 먼저 「받았다」고만 답해 둔 인터랙션이면(오래 걸리는 일 앞에서 defer 한 것) 그 답을 고친다.
  // 이미 답한 인터랙션에 update/reply 를 또 하면 디스코드가 거절한다.
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(editResponse(view));
    return;
  }

  if (interaction.isMessageComponent()) {
    await interaction.update(updateResponse(view));
    return;
  }

  if (interaction.isModalSubmit() && interaction.isFromMessage()) {
    await interaction.update(updateResponse(view));
    return;
  }

  await interaction.reply(response(view));
}

/**
 * 패널 결과를 채널에 **모두가 보이게** 한 번 더 남긴다.
 *
 * 패널 자체는 누른 사람에게만 보이는(ephemeral) 컨테이너라, 결과가 남지 않는다.
 * 공개본은 기록용이므로 버튼을 뗀다 —
 * 그대로 두면 지나가던 사람이 눌러 자기 계정으로 동작해 버린다.
 */
async function announce(interaction: ComponentInteraction, view: MessageOptions): Promise<void> {
  if (!interaction.isRepliable()) return;

  try {
    await interaction.followUp(
      response({ ...view, rows: [], accessoryButton: undefined, ephemeral: false }),
    );
  } catch (error) {
    // 공개 알림에 실패해도 본 동작은 이미 끝났으므로 로그만 남긴다.
    logger.error("공개 결과 메시지 전송 실패", error);
  }
}

/** 패널을 갱신하고, 같은 결과를 채널에도 공개로 남긴다. */
async function replaceViewAndAnnounce(
  interaction: ComponentInteraction,
  view: MessageOptions,
): Promise<void> {
  await replaceView(interaction, view);
  await announce(interaction, view);
}

/**
 * 패널에서 누른 화면을 채널에 **공개로 띄운다**. 패널 자체는 건드리지 않는다.
 *
 * `announce` 와 달리 버튼·드롭다운을 그대로 싣는다 — 확인/랭킹은 읽기 전용이라
 * 다른 사람이 조작해도 안전하고, 조작 결과는 이 공개 메시지가 갱신된다.
 */
async function openPublicView(
  interaction: ComponentInteraction,
  view: MessageOptions,
): Promise<void> {
  if (!interaction.isMessageComponent()) return;

  // 패널을 그대로 두기 위해 갱신 없이 인터랙션만 종료한다.
  await interaction.deferUpdate();
  await interaction.followUp(response({ ...view, ephemeral: false }));
}

/**
 * 유저 패널 ↔ 관리자 패널 전환.
 *
 * 버튼은 관리자에게만 보이지만, 눌린 것을 그대로 믿지 않고 여기서 다시 확인한다 —
 * customId 는 누구나 흉내 낼 수 있다.
 */
async function switchPanel(
  interaction: ComponentInteraction,
  guildId: string,
  target: string | undefined,
): Promise<void> {
  const admin = isAdmin(interaction);
  const kind = isPanelKind(target) ? target : PANEL.user;

  if (kind === PANEL.admin && !admin) {
    await fail(
      interaction,
      speak("권한이 없습니다"),
      speak("관리자 패널은 **관리자** 권한을 가진 사람만 열 수 있어요."),
    );
    return;
  }

  await replaceView(interaction, await panelView(guildId, kind, interaction.user, admin));
}

/** 패널과 무관한 단발성 오류 안내 (새 임시 메시지). */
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

function isAdmin(interaction: ComponentInteraction): boolean {
  return interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
}

/** 관리자가 아니면 안내하고 true 를 돌려준다. */
async function denyNonAdmin(interaction: ComponentInteraction): Promise<boolean> {
  if (isAdmin(interaction)) return false;

  await fail(interaction, speak("권한이 없습니다"), speak("이 기능은 **관리자** 권한을 가진 사람만 쓸 수 있어요."));
  return true;
}

async function showModal(interaction: ComponentInteraction, modal: ModalBuilder): Promise<void> {
  // showModal 은 아직 응답하지 않은 인터랙션에서만 가능하다.
  if (!interaction.isButton()) return;
  await interaction.showModal(modal);
}

function parseSort(value: string | undefined): RankSort {
  return value === "fragments" ? "fragments" : "tickets";
}

function parsePage(value: string | undefined): number {
  const page = Number.parseInt(value ?? "0", 10);
  return Number.isFinite(page) && page > 0 ? page : 0;
}

// ─────────────────────────────────────────────────────────────
// 제작 — 조각 5개 → 소원권 1장
// ─────────────────────────────────────────────────────────────

async function craft(interaction: ComponentInteraction, guildId: string): Promise<void> {
  // 제작 비용은 서버마다 다르게 정할 수 있다 (관리자 패널 > 설정).
  const { fragmentsPerTicket } = await getSettings(guildId);

  const delta: BalanceDelta = { fragments: -fragmentsPerTicket, tickets: 1 };
  const result = await applyBalanceChange(guildId, interaction.user.id, delta, {
    note: { source: `제작 (조각 ${fragmentsPerTicket}개)` },
  });

  if (!result.ok) {
    await replaceViewAndAnnounce(
      interaction,
      noticeView({
        status: "failure",
        title: "제작 실패",
        description: speak(`조각이 부족합니다. 소원권 1장을 만들려면 조각 **${fragmentsPerTicket}개**가 필요해요.`),
        fields: [{ name: "현재 보유", value: formatBalance(result.before) }],
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  await replaceViewAndAnnounce(
    interaction,
    noticeView({
      status: "success",
      title: "제작 완료",
      description: speak(`조각 ${fragmentsPerTicket}개를 소원권 **1장**으로 바꿨습니다.`),
      balance: formatBalanceChange(result),
      user: interaction.user,
      panel: PANEL.user,
      isAdmin: isAdmin(interaction),
    }),
  );
}

// ─────────────────────────────────────────────────────────────
// 낭비 — 고른 항목 1개 소멸
// ─────────────────────────────────────────────────────────────

async function submitWaste(interaction: ComponentInteraction, guildId: string): Promise<void> {
  if (!interaction.isModalSubmit()) return;

  const picked = interaction.fields.getStringSelectValues(FIELD.wasteItem)[0];
  if (!isItem(picked)) {
    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: "낭비 실패",
        description: speak("항목을 고르지 않았습니다."),
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  const result = await applyBalanceChange(guildId, interaction.user.id, deltaFor(picked, -1), {
    note: { source: `낭비 (${ITEM_LABEL[picked]})` },
  });

  if (!result.ok) {
    await replaceViewAndAnnounce(
      interaction,
      noticeView({
        status: "failure",
        title: "낭비 실패",
        description: speak(`버릴 ${ITEM_LABEL[picked]}이(가) 없습니다.`),
        fields: [{ name: "현재 보유", value: formatBalance(result.before) }],
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  await replaceViewAndAnnounce(
    interaction,
    noticeView({
      status: "success",
      title: "낭비",
      description: "🤸",
      balance: formatBalanceChange(result),
      user: interaction.user,
      panel: PANEL.user,
      isAdmin: isAdmin(interaction),
    }),
  );
}

function deltaFor(item: Item, amount: number): BalanceDelta {
  return item === ITEM.ticket ? { tickets: amount } : { fragments: amount };
}

/** 보유량에서 그 항목의 수 — `deltaFor` 의 반대쪽. */
function heldOf(balance: Balance, item: Item): number {
  return item === ITEM.ticket ? balance.tickets : balance.fragments;
}

// ─────────────────────────────────────────────────────────────
// 사용 — 소원 빌기
// ─────────────────────────────────────────────────────────────

async function openWishModal(interaction: ComponentInteraction, guildId: string): Promise<void> {
  // 모달을 띄우기 전에 막을 수 있는 건 미리 막는다 (모달을 띄우면 다른 응답을 못 한다).
  const settings = await getSettings(guildId);
  if (settings.wishChannelId === null) {
    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: speak("소원을 빌 수 없습니다"),
        description: speak("관리자가 아직 **소원 전달 채널**을 설정하지 않았어요."),
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  const balance = await getBalance(guildId, interaction.user.id);
  if (balance.tickets < 1) {
    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: speak("소원권이 없습니다"),
        description: speak(`조각 ${settings.fragmentsPerTicket}개를 모아 제작하면 소원을 빌 수 있어요.`),
        fields: [{ name: "현재 보유", value: formatBalance(balance) }],
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  await showModal(interaction, useModal());
}

async function submitWish(interaction: ComponentInteraction, guildId: string): Promise<void> {
  if (!interaction.isModalSubmit()) return;

  const content = interaction.fields.getTextInputValue(FIELD.wishContent).trim();
  const attachments = prepareUploads(interaction.fields.getUploadedFiles(FIELD.wishFiles));

  // **먼저 「받았다」고 답해 둔다.** 첨부를 다시 올리는 데(내려받아 올리기) 3초를 넘기기
  // 쉽고, 그러면 디스코드가 인터랙션을 버려 답할 길이 사라진다. 패널에서 연 모달이면 그
  // 패널을, 아니면 누른 사람에게만 보이는 새 답을 받아 둔다.
  if (interaction.isFromMessage()) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channelId = (await getSettings(guildId)).wishChannelId;
  if (channelId === null) {
    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: speak("소원을 빌 수 없습니다"),
        description: speak("관리자가 아직 **소원 전달 채널**을 설정하지 않았어요."),
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  // 소원권을 먼저 차감한다. 전달에 실패하면 아래에서 되돌린다.
  const spent = await applyBalanceChange(guildId, interaction.user.id, { tickets: -1 }, {
    note: { source: "소원 빌기" },
  });
  if (!spent.ok) {
    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: speak("소원권이 없습니다"),
        description: speak("소원을 빌려면 소원권이 1장 필요해요."),
        fields: [{ name: "현재 보유", value: formatBalance(spent.before) }],
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  const wish = await createWish(guildId, {
    userId: interaction.user.id,
    content,
    attachments,
    channelId,
  });

  let message: Message;

  try {
    const channel = await interaction.client.channels.fetch(channelId);
    if (channel === null || !channel.isSendable()) {
      throw new Error(`메시지를 보낼 수 없는 채널입니다: ${channelId}`);
    }

    // 파일을 봇 메시지에 다시 올려 영구 첨부로 만든다.
    // 컨테이너가 그 첨부를 attachment:// 로 가리키므로 파일이 따로 또 그려지지 않는다.
    message = await channel.send({
      ...channelMessage(wishMessage(content, interaction.user, attachments, wish.id)),
      files: toUploadFiles(attachments),
    });
  } catch (error) {
    // **올리지 못했을 때만** 되돌린다. 채널에 아무것도 없으니 기록도 소원권도 없던 일로 한다.
    logger.error("소원 전달 실패 — 소원권을 되돌립니다", error);

    const refund = await applyBalanceChange(guildId, interaction.user.id, { tickets: 1 }, {
      note: { source: "소원 전달 실패 — 환불" },
    });
    await deleteWish(guildId, wish.id);

    await replaceView(
      interaction,
      noticeView({
        status: "failure",
        title: "소원 전달 실패",
        description: speak("설정된 채널에 메시지를 보내지 못했습니다. 관리자에게 알려 주세요."),
        error,
        balance: refund.ok ? formatBalanceChange(refund) : undefined,
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  // ── 여기부터는 소원이 **이미 채널에 올라가 있다.** ─────────────
  //
  // 무엇이 실패해도 되돌리지 않는다. 되돌리면 채널에는 버튼이 살아 있는 소원이 남는데
  // 기록은 사라져, 관리자가 누르는 순간 「소원 정보를 찾지 못했습니다」 가 뜬다.
  // 빈 사람은 소원권을 돌려받고, 소원은 처리할 길 없이 걸려 있게 된다.

  try {
    // 임시 URL 을 메시지에 붙은 영구 URL 로 교체해 둔다. 목록이 비어 돌아오면(V2 메시지가
    // 그렇다) 받아 둔 이름이라도 남기게 건드리지 않는다.
    // 실패해도 수락·거절에는 지장이 없다 — 그쪽은 customId 의 소원 id 로 기록을 찾는다.
    const saved = fromMessage(message);
    await attachWishMessage(guildId, wish.id, message.id, saved.length === 0 ? undefined : saved);
  } catch (error) {
    logger.error(`소원 메시지를 기록에 붙이지 못했습니다 (${wish.id})`, error);
  }

  try {
    await replaceView(
      interaction,
      noticeView({
        status: "success",
        title: speak("소원을 보냈습니다"),
        description: speak(`<#${channelId}> 로 전달했습니다.`),
        fields: [{ name: "소원 내용", value: content.slice(0, 1000) }],
        balance: formatBalanceChange(spent),
        user: interaction.user,
        panel: PANEL.user,
        isAdmin: isAdmin(interaction),
      }),
    );
  } catch (error) {
    // 알려 주지 못했을 뿐, 소원은 갔다.
    logger.warn(`소원을 보냈다는 안내를 띄우지 못했습니다 (${wish.id})`, error);
  }
}

/**
 * 소원 전달 메시지 — **빈 소원 그 자체**. 노랑이고, 처리한 뒤에도 노랑으로 남는다.
 *
 * 색은 이 메시지가 무엇인지를 말한다. 「누가 소원을 빌었다」 는 수락되든 거절되든
 * 그대로다 — 미니게임 판이 끝난 뒤에도 노랑으로 남아 있고 결과는 답장이 말하는 것과 같다.
 * 무엇이 됐는지는 눌리지 않는 버튼(초록/빨강)과 바로 아래 답장이 말한다.
 */
function wishMessage(
  content: string,
  requester: User,
  files: readonly WishAttachment[],
  wishId: string,
): MessageOptions {
  return {
    status: "progress",
    title: "새 소원",
    description: content,
    fields: [{ name: "신청자", value: `<@${requester.id}>` }],
    images: galleryImages(files),
    files: galleryFiles(files),
    user: requester,
    ephemeral: false,
    rows: wishDecisionRows(wishId),
  };
}

// ─────────────────────────────────────────────────────────────
// 소원 수락 / 거절
// ─────────────────────────────────────────────────────────────

async function decideWish(
  interaction: ComponentInteraction,
  guildId: string,
  wishId: string | undefined,
  accepted: boolean,
): Promise<void> {
  if (!interaction.isButton()) return;
  if (await denyNonAdmin(interaction)) return;

  if (wishId === undefined) {
    await fail(interaction, "처리할 수 없음", speak("소원 정보를 찾지 못했습니다."));
    return;
  }

  const resolved = await resolveWish(
    guildId,
    wishId,
    accepted ? "accepted" : "rejected",
    interaction.user.id,
  );

  if (!resolved.ok) {
    await fail(
      interaction,
      "이미 처리된 소원",
      resolved.reason === "missing"
        ? speak("소원 정보를 찾지 못했습니다.")
        : speak("다른 관리자가 먼저 처리했습니다."),
    );
    return;
  }

  const { wish } = resolved;

  // 거절하면 소원권 1장을 돌려준다.
  const refund = accepted
    ? null
    : await applyBalanceChange(guildId, wish.userId, { tickets: 1 }, {
        note: { source: "소원 거절 — 환불", reason: `<@${interaction.user.id}> 님이 거절` },
      });
  const refundText = refund !== null && refund.ok ? formatBalanceChange(refund) : undefined;

  // ① 원본은 **내용도 색도 그대로** 두고 눌리지 않는 버튼으로만 바꾼다.
  //    이미지와 첨부가 여기 붙어 있어서, 결과를 원본에 덮어쓰면 그게 날아간다.
  //    색을 결과 색으로 갈지 않는 이유는 [wishMessage] 에 적어 두었다.
  //
  //    못 고쳐도 멈추지 않는다. 처리는 이미 적혔고 환불도 끝났다 — 여기서 던지면 결과도
  //    DM 도 안 나가고, 다시 눌러도 「이미 처리된 소원」 이라 알릴 길이 없다.
  try {
    if (interaction.message.flags.has(MessageFlags.IsComponentsV2)) {
      // 컨테이너가 곧 메시지 전체라 버튼만 따로 갈아 끼울 수 없다 — 같은 내용으로 다시 그린다.
      // 그림은 기록이 아니라 **지금 이 메시지에 걸린 것**을 이어 건다. 원래 붙어 있던 첨부도
      // id 그대로 다시 넘겨야 참조가 풀리지 않는다.
      const requester = await fetchUser(interaction, wish.userId);

      await interaction.update({
        ...updateResponse({
          ...wishMessage(wish.content, requester, wish.attachments, wish.id),
          ...shownMedia(interaction.message),
          rows: wishDecidedRows(accepted),
        }),
        ...keptAttachments(interaction.message),
      });
    } else {
      // 이 규칙을 정하기 전에 올라간 임베드 메시지 — 메시지의 V2 여부는 나중에 못 바꾼다.
      // embeds / attachments 를 아예 넘기지 않으면 디스코드가 그 필드를 손대지 않는다.
      await interaction.update({ components: wishDecidedRows(accepted) });
    }
  } catch (error) {
    logger.warn(`소원권: 처리한 소원의 버튼을 바꾸지 못했습니다 (${wish.id})`, error);
  }

  // ② 결과는 원본을 덮지 않고 **답글**로 남긴다. 결과 색은 여기가 쓴다.
  //    **거절도 초록이다.** 관리자가 요청한 처리가 끝난 것이지 무언가가 실패한 것이 아니다 —
  //    빨강은 「못 했다」 의 색이다. 수락인지 거절인지는 제목과 눌리지 않는 버튼이 말한다.
  await interaction.message.reply(
    channelMessage({
      status: "success",
      title: accepted ? "소원 수락됨" : "소원 거절됨",
      description: wish.content,
      fields: [
        { name: "신청자", value: `<@${wish.userId}>` },
        { name: "처리한 관리자", value: `<@${interaction.user.id}>` },
      ],
      balance: refundText,
      user: interaction.user,
      ephemeral: false,
    }),
  );

  await notifyWisher(interaction, wish, accepted, refundText, interaction.message.url);
}

/**
 * footer 에 쓸 유저. 캐시에 있으면 바로 돌아온다.
 * 못 찾으면 버튼을 누른 사람으로 대신한다 — footer 하나 때문에 처리를 실패시킬 이유는 없다.
 */
async function fetchUser(interaction: ComponentInteraction, userId: string): Promise<User> {
  try {
    return await interaction.client.users.fetch(userId);
  } catch (error) {
    logger.debug(`유저 조회 실패 ${userId}`, error);
    return interaction.user;
  }
}

/** 신청자에게 DM 으로 알린다. DM 이 막혀 있으면 조용히 넘어간다. */
async function notifyWisher(
  interaction: ComponentInteraction,
  wish: WishRecord,
  accepted: boolean,
  refundText: string | undefined,
  messageUrl: string,
): Promise<void> {
  try {
    const target = await interaction.client.users.fetch(wish.userId);

    await target.send(
      channelMessage({
        // 신청자가 요청하지 않은 순간에 오는 알림이라 파랑이다 (규칙 7). 거절이 실패도 아니다.
        status: "info",
        title: accepted ? speak("소원이 수락되었습니다") : speak("소원이 거절되었습니다"),
        description: wish.content,
        fields: [
          // 첨부파일은 원본 메시지에 붙어 있다. 링크로 안내한다
          // (DM 에 다시 올리면 파일이 두 벌이 되고, 저장된 URL 은 언젠가 만료된다).
          { name: "원본", value: `[소원 보러 가기](${messageUrl})` },
          // 환불은 변동 문구(`소원권: 0장 → 1장`)가 이미 말한다. 따로 적지 않는다.
        ],
        balance: refundText,
        user: target,
        ephemeral: false,
      }),
    );
  } catch (error) {
    logger.debug("소원 결과 DM 전송 실패 (DM 차단 등)", error);
  }
}

// ─────────────────────────────────────────────────────────────
// 수수 — 지급 / 회수
// ─────────────────────────────────────────────────────────────

async function submitGrant(interaction: ComponentInteraction, guildId: string): Promise<void> {
  if (!interaction.isModalSubmit()) return;
  if (await denyNonAdmin(interaction)) return;

  const direction = interaction.fields.getStringSelectValues(FIELD.grantDirection)[0];
  const item = interaction.fields.getStringSelectValues(FIELD.grantItem)[0];
  const targets = interaction.fields.getSelectedUsers(FIELD.grantUsers);
  const rawAmount = interaction.fields.getTextInputValue(FIELD.grantAmount);
  const reason = readModalReason(interaction, FIELD.grantReason);

  if (!isDirection(direction) || !isItem(item)) {
    await replaceView(
      interaction,
      adminFailure(interaction, "수수 실패", speak("지급/회수와 항목을 모두 골라 주세요.")),
    );
    return;
  }

  const { decimals } = await getSettings(guildId);

  const amount = parseAmount(rawAmount, decimals);
  if (amount === undefined) {
    await replaceView(
      interaction,
      adminFailure(interaction, "수수 실패", amountError(rawAmount, decimals)),
    );
    return;
  }

  const userIds = targets === null ? [] : [...targets.keys()];
  if (userIds.length === 0) {
    await replaceView(
      interaction,
      adminFailure(interaction, "수수 실패", speak("대상 유저를 한 명 이상 골라 주세요.")),
    );
    return;
  }

  const taking = direction === DIRECTION.take;
  const sign = taking ? -1 : 1;

  // 회수는 **있는 만큼만** 걷는다. 5장 가진 사람에게 100장을 회수하면 0장이 된다 —
  // 「가진 걸 다 걷는다」 가 회수의 뜻이라, 모자라다고 아무것도 안 하는 게 더 이상하다.
  const results = await applyBalanceChanges(guildId, userIds, deltaFor(item, sign * amount), {
    note: { source: `수수 — ${taking ? "회수" : "지급"}`, reason },
    clamp: taking,
  });

  const changed: string[] = [];
  const rejected: string[] = [];

  for (const [userId, result] of results) {
    if (result.ok) changed.push(formatBalanceChangeFor(userId, result));
    else rejected.push(speak(`<@${userId}> — 보유량이 부족합니다 (현재 ${formatBalance(result.before)})`));
  }

  const label = taking ? "회수" : "지급";
  const status = rejected.length === 0 ? "success" : changed.length === 0 ? "failure" : "progress";

  await replaceViewAndAnnounce(
    interaction,
    noticeView({
      status,
      // 회수는 적은 만큼 다 걷히지 않을 수 있으므로 「최대」 라고 적는다.
      title: `수수 — ${label}`,
      description: `${ITEM_LABEL[item]} **${taking ? "최대 " : ""}${formatAmount(amount)}${ITEM_UNIT[item]}** · 대상 ${userIds.length}명 중 ${changed.length}명 처리`,
      fields: [
        ...(rejected.length > 0 ? [{ name: "처리하지 못함", value: rejected.join("\n") }] : []),
        // 사유는 늘 맨 끝이다 — 패널티 쪽과 같은 자리.
        ...reasonField(reason),
      ],
      balance: changed.length > 0 ? changed.join("\n\n") : undefined,
      user: interaction.user,
      panel: PANEL.admin,
      isAdmin: isAdmin(interaction),
    }),
  );
}

function adminFailure(
  interaction: ComponentInteraction,
  title: string,
  description: string,
): MessageOptions {
  return noticeView({
    status: "failure",
    title,
    description,
    user: interaction.user,
    panel: PANEL.admin,
    isAdmin: isAdmin(interaction),
  });
}

// ─────────────────────────────────────────────────────────────
// 흡혈 — 한 유저에게서 다른 유저에게로 옮기기
// ─────────────────────────────────────────────────────────────

function firstSelectedUser(
  interaction: ModalSubmitInteraction,
  field: string,
): string | undefined {
  const users = interaction.fields.getSelectedUsers(field);
  return users === null ? undefined : [...users.keys()][0];
}

async function submitBlood(interaction: ComponentInteraction, guildId: string): Promise<void> {
  if (!interaction.isModalSubmit()) return;
  if (await denyNonAdmin(interaction)) return;

  const item = interaction.fields.getStringSelectValues(FIELD.bloodItem)[0];
  const from = firstSelectedUser(interaction, FIELD.bloodFrom);
  const to = firstSelectedUser(interaction, FIELD.bloodTo);
  const rawAmount = interaction.fields.getTextInputValue(FIELD.bloodAmount);
  const reason = readModalReason(interaction, FIELD.bloodReason);

  if (!isItem(item) || from === undefined || to === undefined) {
    await replaceView(
      interaction,
      adminFailure(interaction, "흡혈 실패", speak("항목과 두 유저를 모두 골라 주세요.")),
    );
    return;
  }

  if (from === to) {
    await replaceView(
      interaction,
      adminFailure(interaction, "흡혈 실패", speak("같은 사람에게서 흡혈할 수는 없어요.")),
    );
    return;
  }

  const { decimals } = await getSettings(guildId);

  const amount = parseAmount(rawAmount, decimals);
  if (amount === undefined) {
    await replaceView(
      interaction,
      adminFailure(interaction, "흡혈 실패", amountError(rawAmount, decimals)),
    );
    return;
  }

  // 먼저 뺀다. **있는 만큼만** — 3개 가진 사람에게서 10개를 흡혈하면 3개가 옮겨 간다.
  // 회수와 같은 이유다. 「가진 걸 다 빼앗는다」 가 뜻이 통하니, 모자라다고 아무것도 안 하는
  // 게 더 이상하다. 실제로 얼마가 빠졌는지는 뺀 결과(전 → 후)가 말해 준다.
  const drained = await applyBalanceChange(guildId, from, deltaFor(item, -amount), {
    note: { source: `흡혈 — <@${to}> 님에게`, reason },
    clamp: true,
  });
  if (!drained.ok) {
    await replaceView(
      interaction,
      adminFailure(interaction, "흡혈 실패", speak("빼는 중 문제가 생겼습니다.")),
    );
    return;
  }

  const moved = quantize(heldOf(drained.before, item) - heldOf(drained.after, item), decimals);

  // 빼앗을 것이 없었다. 0을 옮기는 것은 흡혈이 아니다 — 역사에도 남지 않는다.
  if (moved === 0) {
    await replaceViewAndAnnounce(
      interaction,
      noticeView({
        status: "failure",
        title: "흡혈 실패",
        description: speak(`<@${from}> 님은 ${ITEM_LABEL[item]}이(가) 없습니다.`),
        fields: [{ name: "현재 보유", value: formatBalance(drained.before) }],
        user: interaction.user,
        panel: PANEL.admin,
        isAdmin: isAdmin(interaction),
      }),
    );
    return;
  }

  // 더하는 것은 **실제로 빠진 만큼**이다. 적은 갯수를 더하면 없는 것이 생겨난다.
  const gained = await applyBalanceChange(guildId, to, deltaFor(item, moved), {
    note: { source: `흡혈 — <@${from}> 님에게서`, reason },
  });
  if (!gained.ok) {
    // 더하는 변경은 음수가 될 수 없어 실패하지 않지만, 만에 하나 실패하면 뺀 것을 되돌린다.
    await applyBalanceChange(guildId, from, deltaFor(item, moved), {
      note: { source: "흡혈 되돌림" },
    });
    await replaceView(
      interaction,
      adminFailure(interaction, "흡혈 실패", speak("옮기는 중 문제가 생겨 되돌렸습니다.")),
    );
    return;
  }

  // 적은 것보다 적게 옮겨 갔으면 그렇다고 적는다 — 적은 사람이 오타로 알면 안 된다.
  const clamped = moved < amount;

  await replaceViewAndAnnounce(
    interaction,
    noticeView({
      status: "success",
      title: "흡혈",
      description: `${ITEM_LABEL[item]} **${formatAmount(moved)}${ITEM_UNIT[item]}**${clamped ? " (가진 것 전부)" : ""} · <@${from}> → <@${to}>`,
      fields: reasonField(reason),
      balance: [formatBalanceChangeFor(from, drained), formatBalanceChangeFor(to, gained)].join("\n\n"),
      user: interaction.user,
      panel: PANEL.admin,
      isAdmin: isAdmin(interaction),
    }),
  );
}

// ─────────────────────────────────────────────────────────────
// 설정 — 소원 전달 채널 · 제작 비용
// ─────────────────────────────────────────────────────────────

async function submitConfig(interaction: ComponentInteraction, guildId: string): Promise<void> {
  if (!interaction.isModalSubmit()) return;
  if (await denyNonAdmin(interaction)) return;

  const rawCost = interaction.fields.getTextInputValue(FIELD.fragmentsPerTicket).trim();
  const cost = Number.parseInt(rawCost, 10);

  if (
    !/^\d+$/.test(rawCost) ||
    cost < MIN_FRAGMENTS_PER_TICKET ||
    cost > MAX_FRAGMENTS_PER_TICKET
  ) {
    await replaceView(
      interaction,
      adminFailure(
        interaction,
        "설정 실패",
        speak(`제작 비용은 ${MIN_FRAGMENTS_PER_TICKET} 이상 ${MAX_FRAGMENTS_PER_TICKET} 이하의 정수여야 해요. (입력: \`${rawCost}\`)`),
      ),
    );
    return;
  }

  const rawDecimals = interaction.fields.getTextInputValue(FIELD.decimals).trim();
  const decimals = Number.parseInt(rawDecimals, 10);

  if (!/^\d+$/.test(rawDecimals) || decimals < MIN_DECIMALS || decimals > MAX_DECIMALS) {
    await replaceView(
      interaction,
      adminFailure(
        interaction,
        "설정 실패",
        speak(`소수점 자릿수는 ${MIN_DECIMALS} 이상 ${MAX_DECIMALS} 이하의 정수여야 해요. (입력: \`${rawDecimals}\`)`),
      ),
    );
    return;
  }

  // 채널은 선택 항목이다. 고르지 않았으면 기존 값을 그대로 둔다.
  const channels = interaction.fields.getSelectedChannels(FIELD.configChannel);
  const channelId = channels === undefined || channels === null ? undefined : [...channels.keys()][0];

  await updateSettings(guildId, {
    fragmentsPerTicket: cost,
    ...(channelId === undefined ? {} : { wishChannelId: channelId }),
  });

  // 자릿수는 따로 간다 — 가지고 있던 수량도 새 눈금에 맞춰야 하기 때문이다.
  const { settings, adjusted } = await setDecimals(guildId, decimals);

  await replaceView(
    interaction,
    noticeView({
      status: "success",
      title: "설정 완료",
      description:
        settings.wishChannelId === null
          ? speak("소원 전달 채널이 아직 없어서 소원 빌기는 쓸 수 없습니다.")
          : speak(`소원은 <#${settings.wishChannelId}> 로 전달됩니다.`),
      fields: [
        {
          name: "제작 비용",
          value: `조각 **${settings.fragmentsPerTicket}개** = 소원권 1장`,
        },
        {
          name: "소수점 자릿수",
          value: `**${settings.decimals}자리** _(최대 ${formatAmount(maxAmount(settings.decimals))}${ITEM_UNIT.ticket})_`,
        },
        // 설정을 만졌을 뿐인데 남의 수량이 조용히 바뀌면 안 된다. 몇 명이 움직였는지 알린다.
        ...(adjusted === 0
          ? []
          : [
              {
                name: "새 눈금에 맞춤",
                value: speak(`${adjusted}명의 보유량을 새 자릿수로 맞췄습니다. 역사에 남아 있어요.`),
              },
            ]),
      ],
      user: interaction.user,
      panel: PANEL.admin,
      isAdmin: isAdmin(interaction),
    }),
  );
}
