/**
 * 출헉 — 하루 한 번 관리자가 올리는 출석 체크.
 *
 * 관리자가 정한 텍스트를 **이미지로** 띄우고, 유저는 버튼을 눌러 그 글자를 그대로 받아 적는다.
 * 이미지로 내는 이유는 복사·붙여넣기를 막기 위해서다.
 *
 * customId 규칙: `att:<동작>[:덤 id]` (전체 100자 제한)
 */
export const ATTENDANCE = "att";

export const ACTION = {
  /** 「안녕난버튼이야」 — 누르면 받아쓰기 모달이 뜬다. `att:check[:덤 id]` */
  check: "check",
  /** 오늘 이미 올렸을 때 「그래도 계속」. `att:again:<덤 id>` */
  again: "again",
} as const;

export const MODAL_ID = {
  /** 받아쓰기 — `att:answer[:덤 id]` */
  answer: "answer",
} as const;

export const FIELD = {
  answer: "written",
} as const;

/** 버튼에 적히는 말. */
export const BUTTON_LABEL = "안녕난버튼이야";

/** 오늘 이미 올렸을 때 하나 더 올리는 버튼. */
export const AGAIN_LABEL = "그래도 계속";

/** 지난 출헉 메시지에 붙이는 링크 버튼 — 그다음 날 출헉으로 간다. */
export const NEXT_LABEL = "다음 출헉으로";

/** 출헉 텍스트 길이 한계. 이미지 한 줄에 들어갈 만큼만 받는다. */
export const MAX_TEXT_LENGTH = 24;

/**
 * 오늘 몇 번째로 했는지에 따른 소원권 조각. 1위부터 차례로, 10위 밖은 없다.
 *
 * 소수 조각은 서버의 [눈금](../wish/amount.ts)에 맞춰 들어간다 — 소수 한 자리 서버에서
 * 0.75 는 0.8 이 된다. 그대로 주려면 소원권 설정에서 소수 두 자리로 둔다.
 */
export const RANK_REWARDS: readonly number[] = [1, 0.75, 0.5, 0.4, 0.4, 0.3, 0.3, 0.2, 0.2, 0.1];

/** 연속 일수가 이 수의 배수가 될 때마다 조각을 하나 준다. */
export const STREAK_REWARD_EVERY = 5;

/** 누적 일수가 이 수의 배수가 될 때마다 조각을 하나 준다. */
export const TOTAL_REWARD_EVERY = 10;

/** 위 두 보상에서 한 번에 주는 조각 수. */
export const MILESTONE_FRAGMENTS = 1;

/**
 * **연속** 일수가 이 수의 배수가 될 때마다 **보호권**을 하나 준다 (연속 73일 · 146일 · …).
 *
 * 보호권은 연속이 끊길 날 하루를 대신 메워 준다 — 쓰는 것은 [저장소](store.ts)가 알아서 한다.
 */
export const SHIELD_EVERY = 73;
