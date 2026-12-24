import {
  ContainerBuilder,
  FileBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import type { AttachmentBuilder, ButtonBuilder } from "discord.js";
import type {
  ActionRowBuilder,
  InteractionEditReplyOptions,
  InteractionReplyOptions,
  InteractionUpdateOptions,
  MessageActionRowComponentBuilder,
  MessageCreateOptions,
  MessageEditOptions,
  MessageMentionOptions,
  User,
} from "discord.js";

import { describeError } from "../errors.js";

/**
 * 봇의 모든 출력이 지나가는 단일 통로.
 *
 * 규칙 (여기서만 강제한다 — 호출부에서 색이나 순서를 직접 만들지 말 것):
 *
 *   1. 모든 응답은 Components V2 로 그린다. 임베드는 쓰지 않는다.
 *   2. 모든 요소는 Container 하나 안에 들어간다.
 *   3. 색은 네 가지뿐 — 초록(완료) · 노랑(끝나지 않음) · 빨강(실패) · 파랑(정보/알림)
 *      노랑은 **아직 도는 중**이거나 **온전히 끝나지 못한** 것에 쓴다 —
 *      진행 중 · 중간에 취소됨 · 일부만 실패. 전부 실패면 빨강이다.
 *   4. 순서:
 *
 *        제목 (명령어 이름)          ← 고정
 *        내용   — 오류가 있으면 `코드` 형식으로 최대 3줄
 *        변동 (권한, 소원권 갯수 …)
 *        ── 가로줄 (이미지가 있을 때만)
 *        이미지 묶음 / 첨부파일       ← 권장
 *        ── 가로줄 (인터랙션이 있을 때만)
 *        인터랙션                    ← 권장
 *        ── 가로줄
 *        footer (@유저)             ← 고정
 *
 *      **이미지와 인터랙션의 자리는 권장일 뿐이다.** 그 명령·시스템에 더 어울리는 배치가
 *      있으면 마음대로 놓아도 된다 — `order` 로 둘의 순서를 바꾸거나,
 *      `thumbnail`·`accessoryButton` 으로 본문 옆에 붙일 수 있다.
 *      고정인 것은 **제목·내용·변동이 맨 위, footer 가 가로줄 아래 맨 끝**이라는 것뿐이다.
 *
 *   5. 유저와 역할을 가리킬 때는 항상 멘션을 쓴다. 이름을 글자로 적지 않는다.
 *      footer 만 예외 — 규칙이 `@유저` 텍스트다.
 *      멘션 알림은 `NO_PINGS` 로 막는다 — 표시는 되고 알림만 안 간다.
 *
 *   6. 시각과 남은 시간은 반드시 디스코드 타임스탬프 마크다운으로 낸다.
 *      [time.ts](../time.ts) 의 `at()` · `countdown()` · `atWithCountdown()` 만 쓴다.
 *      날짜를 글자로 적으면 보는 사람의 시간대가 반영되지 않고, 남은 시간도 멈춰 버린다.
 *
 *      **날짜가 바뀌지 않으면 남은 시간만 적는다** — 「한 시간 후」.
 *      오늘 안에 끝나는 일에까지 날짜를 붙이면 한 줄이 화면을 가로지르는데, 정작 알고
 *      싶은 것은 얼마나 남았나 하나다. `atWithCountdown()` 이 알아서 가른다.
 *
 *   7. **끝났다는 알림은 그 일을 시작한 메시지에 답장으로 단다.**
 *      나중에 저절로 풀리는 효과(뚜따이 기간, 타임아웃 …)도, 게임 결과도 마찬가지다.
 *      다는 자리는 [end-notice.ts](end-notice.ts) 의 `announceAt` 한곳에서 정한다.
 *
 *      이런 알림은 **아무도 요청하지 않은 순간**에 나가므로 색은 **파랑**이다.
 *      초록은 요청한 일이 끝났을 때의 색이라, 게임 결과나 효과 만료에는 쓰지 않는다.
 *
 *   8. **결과만 적는다.** 명령이 무엇을 하는지, 앞으로 무슨 일이 일어날지 설명하지 않는다.
 *      다른 칸이 이미 말한 것을 다시 적지도 않는다 (환불 금액은 변동 문구가 말한다).
 *      실패한 이유는 그 자체가 결과이므로 적는다.
 *
 *   9. **내용에 이미 나온 대상을 변동 칸에 또 적지 않는다.**
 *      「<@마이즌> 님을 타임아웃했습니다」 밑에 「대상: <@마이즌>」 을 두지 않는다.
 *      내용이 대상을 말하지 않을 때만(실패 이유 등) 칸으로 둔다.
 *
 *  10. **봇은 말끝을 맺지 않는다.** 화면에 나가는 문장은 [tone.ts](tone.ts) 의
 *      `speak()` 를 거친다 — 「끝났습니다」가 아니라 「끝났ㅅ-」이다.
 *
 *      새 문장을 쓸 때 손으로 잘라 두지 말 것. 표는 한 곳에만 있고, 잘린 꼴을 소스에
 *      박아 두면 말투를 바꾸는 날 그 문장만 남는다. 잘라 놓은 문장은 검색도 안 된다.
 *
 *      **유저가 적은 글에는 쓰지 않는다** — 퀴즈의 문제·정답, 별명, 사유, 초성 본보기.
 *      그건 봇의 말이 아니라 데이터라, 말투를 씌우면 뜻이 바뀌거나 사라진다.
 *      로그와 개발자 오류도 사람이 읽는 화면이 아니니 그대로 둔다.
 *
 *  11. **한번 나간 메시지의 색은 나중에 바꾸지 않는다.** 색은 그 메시지가 **무엇인지**를
 *      말하는 것이지, 그 뒤에 무슨 일이 일어났는지를 말하는 것이 아니다.
 *
 *      「누가 소원을 빌었다」 는 수락되든 거절되든 그대로다. 「판이 돌고 있다」 도 그 판이
 *      끝난 뒤에 거짓이 되지 않는다 — 그때 돌고 있었던 것은 사실이다. 그래서 빈 소원도
 *      미니게임 판도 처음 색(노랑)으로 남는다.
 *
 *      무슨 일이 일어났는지는 **다음 메시지**가 말한다 (규칙 7의 답장). 원본에서 바꾸는
 *      것은 색이 아니라 **버튼**이다 — 「수락」이 눌리지 않는 「수락됨」이 되고, 끝난 판에는
 *      버튼이 사라진다. 그래야 위를 훑는 사람은 무엇이 오갔는지를 보고, 방금 온 사람은
 *      맨 아래 답장 하나로 결말을 안다.
 *
 *      **예외는 아직 아무도 못 본 화면뿐이다** — 패널처럼 누른 사람에게만 보이고 그 자리에서
 *      갈아 끼우는 것. 그건 같은 화면의 다음 장이지 지나간 기록이 아니다.
 *
 *  12. **알림은 쓰던 것을 빼앗지 않는다.** 패널에서 무언가를 했으면 그 패널은 자리에
 *      그대로 두고(새 상태로 다시 그리고), 무슨 일이 있었는지는 **따로** 낸다.
 *
 *      드롭다운은 **지금 상태를 비추는 것**이라 알림 화면에 다시 그릴 수가 없다 — 그건
 *      패널 그 자체다. 결과로 덮으면 방금 무엇이 됐는지도, 다음에 무엇을 고를지도 함께
 *      사라져 한 번 쓰고 끝나는 화면이 된다. 여러 번 고쳐야 하는 것일수록 그렇다.
 *
 *      규칙 7·11 과 같은 결이다 — **화면 하나는 한 가지만 말하고, 그 다음에 일어난 일은
 *      다음 메시지가 말한다.** 패널이 누른 사람에게만 보이면 그 알림도 그 사람에게만 간다.
 *
 *      버튼만 있는 패널은 알림 화면에 그 버튼을 다시 그려도 잃는 것이 없다
 *      ([소원권 패널](../wish/views.ts)이 그렇게 되어 있다). 그래도 **새로 만드는 것은
 *      따로 내는 쪽**을 쓴다.
 */

/**
 * 그 메시지로 바로 가는 링크. 아직 보내지지 않았으면 null.
 *
 * 「저기서 도는 판을 보라」 고 말할 때 id 를 적어 봐야 아무도 못 찾아간다.
 */
export function messageLink(
  guildId: string,
  channelId: string,
  messageId: string | null,
): string | null {
  return messageId === null ? null : `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

export type Status = "success" | "failure" | "progress" | "info";

/** 디스코드 공식 팔레트. 다른 색은 쓰지 않는다. */
const COLOR: Record<Status, number> = {
  success: 0x57f287, // 초록 — 모든 작업 완료
  progress: 0xfee75c, // 노랑 — 아직 도는 중이거나 온전히 끝나지 못함 (취소 · 일부 실패)
  failure: 0xed4245, // 빨강 — 작업 실패
  info: 0x5865f2, // 파랑 — 정보 또는 알림성 응답
};

export interface ResponseField {
  readonly name: string;
  readonly value: string;
  /** 컨테이너에는 좌우 배치가 없다. 호출부 호환을 위해 받기만 하고 무시한다. */
  readonly inline?: boolean;
}

export interface MessageOptions {
  readonly status: Status;
  /** 제목 — 명령어 이름을 그대로 쓴다. */
  readonly title: string;
  /** 내용. */
  readonly description?: string;
  /**
   * 오류. 내용 바로 아래에 `코드` 형식으로 최대 3줄 붙는다.
   *
   * 원본 오류를 그대로 넘긴다 — 문구를 다듬는 건 [describeError](../errors.ts) 의 일이다.
   * 스택 트레이스와 요청 URL(인터랙션 토큰이 섞여 있다)은 여기로 새 나가지 않는다.
   */
  readonly error?: unknown;
  /** 변동 — 권한, 보유 수량처럼 이번 동작으로 바뀐 것. */
  readonly fields?: readonly ResponseField[];
  /** 변동 중 소원권/조각 문구 (`formatBalanceChange` 결과). 변동 맨 끝에 붙는다. */
  readonly balance?: string;
  /** footer 에 표기할, 명령어를 사용한 유저. */
  readonly user: User;
  /**
   * 이미지 묶음. 메시지에 첨부한 파일이면 `attachment://<파일명>` 으로 준다.
   *
   * Components V2 메시지에서는 컴포넌트가 가리키지 않은 첨부는 그려지지 않는다.
   * 그래서 임베드 때처럼 이미지가 두 번 보이는 일이 없다.
   */
  readonly images?: readonly string[];
  /** 이미지가 아닌 첨부파일. `attachment://<파일명>` 만 받는다. */
  readonly files?: readonly string[];
  /**
   * **실제로 올릴 파일.** `images`·`files` 가 `attachment://` 로 가리킬 것들이다.
   *
   * 가리키는 것과 올리는 것이 따로인 이유는, 이미 올라가 있는 첨부를 가리키기만 하는
   * 경우(수정할 때)가 있기 때문이다. 올릴 것이 없으면 페이로드에 이 칸을 만들지 않는다 —
   * 빈 배열을 실으면 디스코드가 「첨부를 전부 지우라」로 읽는다.
   */
  readonly uploads?: readonly AttachmentBuilder[];
  readonly rows?: readonly ActionRowBuilder<MessageActionRowComponentBuilder>[];
  /**
   * 제목 **오른쪽 끝**에 붙는 버튼 하나.
   *
   * 액션 로우는 항상 한 줄을 통째로 차지한다. Section 의 액세서리로 넣어야 제목과 같은 줄에 붙는다.
   */
  readonly accessoryButton?: ButtonBuilder;
  /**
   * 본문 **오른쪽**에 붙는 작은 이미지.
   *
   * 이미지를 가로줄 아래에 크게 두는 대신 쓴다 — 정보를 늘어놓는 카드(서버 정보·프로필)는
   * 아이콘·아바타가 본문 옆에 붙어야 카드처럼 읽힌다.
   *
   * 액세서리 자리는 하나뿐이라 `accessoryButton` 과 같이 쓸 수 없다. 버튼이 있으면 버튼이 이긴다.
   */
  readonly thumbnail?: string;
  /**
   * 이미지와 인터랙션을 놓는 순서. 기본은 이미지가 먼저다.
   *
   * 그 명령에 더 어울리는 배치가 있으면 뒤집어도 된다 — 예를 들어 버튼을 먼저 보여 주고
   * 그림을 아래에 깔고 싶으면 `["rows", "images"]`.
   * 적지 않은 것은 뒤에 기본 순서대로 붙으므로 하나만 적어도 된다.
   */
  readonly order?: readonly ("images" | "rows")[];
  /** 기본값 true. 채널에 공개로 남겨야 하는 메시지만 false. */
  readonly ephemeral?: boolean;
}

/** MediaGallery 한 개에 들어갈 수 있는 최대 항목 수. */
const MAX_GALLERY_ITEMS = 10;

/** 권장 순서 — 이미지 다음 인터랙션. `order` 로 바꿀 수 있다. */
const BLOCK_ORDER = ["images", "rows"] as const;

/**
 * footer 표기는 이름만. 프로필 사진은 넣지 않는다.
 *
 * 컨테이너에는 작은 아이콘 자리가 없어서 프로필 사진을 넣으면 본문만큼 커진다.
 */
function footerLine(user: User): string {
  return `-# @${user.username}`;
}

function divider(): SeparatorBuilder {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}

/**
 * 제목 · 내용 · 변동을 텍스트 한 덩어리로 합친다.
 *
 * 세 구역을 각각 TextDisplay 로 나누면 줄간격이 벌어져 가로줄 없이도 칸이 나뉘어 보인다.
 * 가로줄로만 구역을 나눈다는 규칙을 지키려고 하나로 합친다.
 */
/**
 * 오류를 `코드` 형식 최대 3줄로.
 *
 * 코드블록(```) 대신 줄마다 인라인 코드를 쓴다 — 컨테이너에서 코드블록은 위아래 여백이 크고
 * 한 줄짜리 오류에도 큰 덩어리가 생긴다.
 */
function errorLines(error: unknown): string {
  return describeError(error)
    .split("\n")
    .map((line) => `\`${line}\``)
    .join("\n");
}

/**
 * 메시지 하나에 담기는 글자 수. 디스코드는 컨테이너 안의 글자를 **모두 합쳐** 센다.
 *
 * 넘으면 잘라 주지 않고 요청째로 거절한다 — 화면이 아예 안 뜬다.
 */
const MAX_MESSAGE_TEXT = 4000;

/** 잘렸다는 표시. 앞 줄에 이어 붙지 않게 새 줄에 둔다. */
const CUT_MARK = "\n…";

/** 뒤를 잘라 `limit` 자 안에 넣는다. 되도록 줄이 끝나는 자리에서 자르고, 열린 코드블록은 닫는다. */
function cutTail(text: string, limit: number): string {
  if (text.length <= limit) return text;

  const FENCE = "\n```";
  const room = Math.max(limit - CUT_MARK.length - FENCE.length, 0);
  const head = text.slice(0, room);
  const line = head.lastIndexOf("\n");

  // 한 줄이 통째로 긴 글이면 줄 끝을 찾다가 거의 다 버리게 된다. 그때는 그 자리에서 자른다.
  // 이모지 하나가 두 칸이라 가운데서 잘렸으면 반쪽을 버린다.
  const kept = (line > room / 2 ? head.slice(0, line) : head).replace(/[\uD800-\uDBFF]$/u, "");
  const open = kept.split("```").length % 2 === 0;

  return `${kept}${open ? FENCE : ""}${CUT_MARK}`;
}

/**
 * 여러 토막을 합쳐 `limit` 자 안에 넣는다. **가장 긴 토막부터** 자른다.
 *
 * 맨 뒤에서 자르면 긴 목록은 그대로인데 그 아래의 「무엇이 바뀌었나」 가 사라진다.
 * 넘치게 한 것이 줄어야 한다.
 */
function fitParts(parts: readonly string[], limit: number): string {
  const fitted = [...parts];
  const over = (): number => fitted.join("\n\n").length - limit;

  // 한 토막을 잘라도 모자라면 다음으로 긴 것을 자른다. 토막 수만큼이면 충분하다.
  for (let turn = 0; turn < parts.length && over() > 0; turn += 1) {
    const longest = fitted.reduce((best, part, index) => (part.length > (fitted[best]?.length ?? 0) ? index : best), 0);
    const part = fitted[longest] ?? "";
    fitted[longest] = cutTail(part, part.length - over());
  }

  return fitted.join("\n\n");
}

function headerContent(options: MessageOptions): string {
  const parts = [`### ${options.title}`];

  if (options.description !== undefined && options.description !== "") {
    parts.push(options.description);
  }

  if (options.error !== undefined) {
    parts.push(errorLines(options.error));
  }

  for (const field of options.fields ?? []) {
    parts.push(`**${field.name}**\n${field.value}`);
  }

  if (options.balance !== undefined && options.balance !== "") {
    parts.push(options.balance);
  }

  return fitParts(parts, MAX_MESSAGE_TEXT - footerLine(options.user).length);
}

export function buildContainer(options: MessageOptions): ContainerBuilder {
  // 왼쪽 색 띠가 상태를 나타낸다.
  const container = new ContainerBuilder().setAccentColor(COLOR[options.status]);

  const header = new TextDisplayBuilder().setContent(headerContent(options));

  // 액세서리 자리는 하나뿐이다 — 버튼이 있으면 버튼, 없고 썸네일이 있으면 썸네일.
  if (options.accessoryButton !== undefined) {
    container.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(header).setButtonAccessory(options.accessoryButton),
    );
  } else if (options.thumbnail !== undefined) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(header)
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(options.thumbnail)),
    );
  } else {
    container.addTextDisplayComponents(header);
  }

  const images = (options.images ?? []).slice(0, MAX_GALLERY_ITEMS);
  const files = options.files ?? [];
  const rows = options.rows ?? [];

  const block = {
    images: () => {
      if (images.length === 0 && files.length === 0) return;

      container.addSeparatorComponents(divider());

      if (images.length > 0) {
        container.addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(
            images.map((url) => new MediaGalleryItemBuilder().setURL(url)),
          ),
        );
      }

      for (const url of files) container.addFileComponents(new FileBuilder().setURL(url));
    },

    rows: () => {
      if (rows.length === 0) return;

      container.addSeparatorComponents(divider());
      container.addActionRowComponents(...rows);
    },
  };

  // 적지 않은 것은 뒤에 기본 순서대로 붙는다 — 하나만 적어도 나머지가 사라지지 않게.
  for (const name of [...new Set([...(options.order ?? []), ...BLOCK_ORDER])]) block[name]();

  container.addSeparatorComponents(divider());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(footerLine(options.user)),
  );

  return container;
}

// ─────────────────────────────────────────────────────────────
// 페이로드
//
// Components V2 메시지에는 content 도 embeds 도 실을 수 없다.
// 그래서 어느 함수든 components · flags · allowedMentions 만 돌려준다.
// ─────────────────────────────────────────────────────────────

/**
 * 멘션은 **보이기만** 하고 알림은 보내지 않는다.
 *
 * 규칙상 유저와 역할을 가리킬 때는 항상 멘션을 쓴다. 그런데 알림까지 나가면
 * 랭킹 한 번에 열 명이 울리고, `@everyone` 을 적는 순간 서버 전체에 알림이 간다.
 * `allowed_mentions` 를 비우면 표시는 그대로(파란 칩)이고 알림만 빠진다.
 *
 * `repliedUser` 도 꺼야 한다 — 답장은 기본값이 **알림 보냄**이라, 종료 알림처럼
 * 답장으로 다는 메시지가 원본 작성자를 계속 울린다.
 */
const NO_PINGS: MessageMentionOptions = { parse: [], repliedUser: false };

/** `interaction.reply()` / `followUp()` 에 그대로 넘길 수 있는 페이로드. */
/** 올릴 파일이 있을 때만 페이로드에 싣는다. 빈 배열은 「첨부를 전부 지우라」가 된다. */
function uploaded(options: MessageOptions): { files?: AttachmentBuilder[] } {
  const uploads = options.uploads ?? [];
  return uploads.length === 0 ? {} : { files: [...uploads] };
}

export function response(options: MessageOptions): InteractionReplyOptions {
  const flags: (MessageFlags.Ephemeral | MessageFlags.IsComponentsV2)[] = [MessageFlags.IsComponentsV2];
  if (options.ephemeral !== false) flags.push(MessageFlags.Ephemeral);

  return {
    components: [buildContainer(options)],
    flags,
    allowedMentions: NO_PINGS,
    ...uploaded(options),
  };
}

/** `interaction.update()` 용. ephemeral 여부는 메시지를 만들 때 정해지므로 건드리지 않는다. */
export function updateResponse(options: MessageOptions): InteractionUpdateOptions {
  return {
    components: [buildContainer(options)],
    flags: [MessageFlags.IsComponentsV2],
    allowedMentions: NO_PINGS,
  };
}

/** `interaction.editReply()` 용 — 이미 defer/reply 한 응답을 갈아 끼울 때. */
export function editResponse(options: MessageOptions): InteractionEditReplyOptions {
  return {
    components: [buildContainer(options)],
    flags: [MessageFlags.IsComponentsV2],
    allowedMentions: NO_PINGS,
    ...uploaded(options),
  };
}

/**
 * 채널에 이미 보낸 메시지를 갈아 끼울 때.
 *
 * 인터랙션 응답이 아니다 — 게임 모집 패널처럼 봇이 **스스로** 고치는 메시지에 쓴다.
 */
export function messageEdit(options: MessageOptions): MessageEditOptions {
  return {
    components: [buildContainer(options)],
    flags: [MessageFlags.IsComponentsV2],
    allowedMentions: NO_PINGS,
    ...uploaded(options),
  };
}

/**
 * 이미 나간 메시지의 컴포넌트를 **받아 온 그대로** 다시 실을 때 — 버튼만 잠그는 [잠금](lock.ts).
 *
 * 컨테이너를 새로 짓지 않는다. 다시 그리면 게임이 이미 치운 내용이 빠지고 색이 바뀔 수
 * 있다(규칙 11). 붙어 있던 첨부를 남기는 일은 부르는 쪽이 한다 (`keptAttachments`).
 */
export function componentsEdit(
  components: NonNullable<MessageEditOptions["components"]>,
): MessageEditOptions {
  return {
    components,
    flags: [MessageFlags.IsComponentsV2],
    allowedMentions: NO_PINGS,
  };
}

/** 인터랙션 응답이 아니라 채널이나 DM 으로 직접 보낼 때. */
export function channelMessage(options: MessageOptions): MessageCreateOptions {
  return {
    components: [buildContainer(options)],
    flags: [MessageFlags.IsComponentsV2],
    allowedMentions: NO_PINGS,
    ...uploaded(options),
  };
}
