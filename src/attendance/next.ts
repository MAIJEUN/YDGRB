import { AttachmentBuilder, ButtonStyle, ComponentType } from "discord.js";
import type { Client, MessageEditOptions } from "discord.js";

import { logger } from "../logger.js";
import { componentsEdit } from "../ui/response.js";
import { NEXT_LABEL } from "./ids.js";
import { renderText } from "./image.js";
import type { TodayCheck } from "./store.js";
import { IMAGE_NAME } from "./views.js";

/**
 * 지난 출헉 메시지에 **다음 출헉으로 가는 링크**를 단다.
 *
 *   3일 전 출헉 → 2일 전 출헉
 *   2일 전 출헉 → 1일 전 출헉
 *
 * 새 출헉을 올릴 때마다 바로 앞의 것 하나에만 단다. 그러면 사슬처럼 이어진다.
 *
 * **보이는 것은 그대로 둔다.** 화면을 새로 그리면 그날의 순위를 지금 기록(누적 · 연속)으로
 * 다시 적게 되어 그날과 달라진다. 그래서 받아 온 컴포넌트에 링크 버튼만 끼운다 —
 * [잠금](../ui/lock.ts)과 같은 방식이다. 원래 버튼(안녕난버튼이야)도 그대로다. 누르면
 * 이미 「새 출헉이 올라왔어요」 하고 최신 출헉으로 안내한다.
 *
 * **그림은 다시 올린다.** Components V2 메시지에서는 첨부 목록이 비어 돌아와 id 로 남길 수
 * 없다 ([출헉 다시 그리기](../components/attendance.ts) 와 같은 이유). 같은 글자는 늘 같은
 * 그림이라 다시 올려도 화면은 그대로다.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function linkButton(url: string): Json {
  return { type: ComponentType.Button, style: ButtonStyle.Link, label: NEXT_LABEL, url };
}

/** 이미 단 링크인지 — 두 번 달지 않는다. */
function isNextLink(node: unknown): boolean {
  return isObject(node) && node["type"] === ComponentType.Button && node["label"] === NEXT_LABEL;
}

/**
 * 받아 온 컴포넌트(JSON)에 다음 출헉 링크를 끼운다. 보내지는 않는다 — 검사가 이 모양을 본다.
 *
 *   · 그림은 `attachment://attendance.png` 로 되돌린다 (다시 올릴 것을 가리키게)
 *   · 버튼 줄이 있으면 그 줄 끝에, 없으면 컨테이너 끝에 새 줄로
 *   · 이미 달려 있으면 주소만 바꾼다
 */
export function withNextLink(components: readonly unknown[], url: string): unknown[] {
  let placed = false;

  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isObject(node)) return node;

    const next: Json = {};
    for (const [key, value] of Object.entries(node)) {
      next[key] = key === "media" && isObject(value) ? { url: `attachment://${IMAGE_NAME}` } : walk(value);
    }

    if (!placed && next["type"] === ComponentType.ActionRow && Array.isArray(next["components"])) {
      const buttons = next["components"].filter((child) => !isNextLink(child));
      next["components"] = [...buttons, linkButton(url)];
      placed = true;
    }
    return next;
  };

  const walked = components.map(walk);
  if (placed) return walked;

  // 버튼 줄이 없다 — 컨테이너 끝에 한 줄을 만든다.
  return walked.map((component) =>
    isObject(component) && component["type"] === ComponentType.Container && Array.isArray(component["components"])
      ? {
          ...component,
          components: [...component["components"], { type: ComponentType.ActionRow, components: [linkButton(url)] }],
        }
      : component,
  );
}

/**
 * 지난 출헉 메시지를 찾아 링크를 단다.
 *
 * **무슨 일이 있어도 던지지 않는다** — 새 출헉은 이미 올라갔다. 링크가 안 달리는 것은
 * 아쉬울 뿐이다. 지난 메시지가 지워졌거나 봇이 못 고치면 조용히 넘긴다.
 */
export async function linkToNext(client: Client, previous: TodayCheck, nextUrl: string): Promise<boolean> {
  if (previous.messageId === null) return false;

  try {
    const channel = await client.channels.fetch(previous.channelId).catch(() => null);
    if (channel === null || !channel.isTextBased()) return false;

    const message = await channel.messages.fetch(previous.messageId).catch(() => null);
    if (message === null) return false;

    const components = withNextLink(
      message.components.map((component) => component.toJSON()),
      nextUrl,
    ) as NonNullable<MessageEditOptions["components"]>;

    // 남길 첨부는 없다(빈 목록) — 대신 같은 그림을 새로 올린다. 알림 막기 등은 렌더러가 정한다.
    await message.edit({
      ...componentsEdit(components),
      attachments: [],
      files: [new AttachmentBuilder(renderText(previous.text), { name: IMAGE_NAME })],
    });
    return true;
  } catch (error) {
    logger.debug(`출헉: 지난 출헉에 링크를 달지 못했습니다 (${previous.messageId})`, error);
    return false;
  }
}
