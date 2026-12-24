import path from "node:path";

import type { PresenceStatusData } from "discord.js";

import { JsonFile } from "../storage/json-file.js";

/**
 * `/상메시지` 로 정한 상태 메시지.
 *
 * 디스코드는 봇의 상태를 기억해 주지 않는다 — 연결이 새로 맺히면 비어 있다. 그래서 적어 두고
 * 켤 때마다 다시 건다.
 *
 * **서버별이 아니다.** 상태는 봇 계정에 하나뿐이라 모든 서버에 똑같이 보인다.
 */
export interface SavedPresence {
  readonly message: string;
  readonly status: Status;
}

export type Status = PresenceStatusData;

/** 고를 수 있는 상태. 디스코드 화면에 적힌 이름 그대로 부른다. */
export const STATUS_LABEL: Readonly<Record<Status, string>> = {
  online: "온라인",
  idle: "자리 비움",
  dnd: "방해 금지",
  invisible: "오프라인 표시",
};

/** 아무것도 안 정했을 때의 상태. */
export const DEFAULT_STATUS: Status = "online";

interface PresenceData {
  current: SavedPresence | null;
}

const file = new JsonFile<PresenceData>(path.resolve(process.cwd(), "data", "presence.json"), () => ({
  current: null,
}));

/** 정해 둔 것. 한 번도 안 정했으면 null. */
export async function savedPresence(): Promise<SavedPresence | null> {
  return (await file.read()).current;
}

/** 새로 적는다. 상태를 안 주면 **쓰던 상태를 그대로** 둔다. 바뀌기 전 상태도 함께 돌려준다. */
export async function savePresence(
  message: string,
  status: Status | null,
): Promise<{ readonly before: Status; readonly now: SavedPresence }> {
  return file.update((data) => {
    const before = data.current?.status ?? DEFAULT_STATUS;
    const now: SavedPresence = { message, status: status ?? before };
    data.current = now;
    return { before, now };
  });
}
