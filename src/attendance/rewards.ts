import {
  MILESTONE_FRAGMENTS,
  RANK_REWARDS,
  SHIELD_EVERY,
  STREAK_REWARD_EVERY,
  TOTAL_REWARD_EVERY,
} from "./ids.js";

/**
 * 출헉 한 번에 받는 것.
 *
 *   순위      1위 1개 · 2위 0.75개 · … · 10위 0.1개 (11위부터는 없음)
 *   연속      5일 · 10일 · 15일 … 마다 조각 1개
 *   누적      10일 · 20일 · 30일 … 마다 조각 1개
 *   보호권    연속 73일 · 146일 … 마다 1개
 *
 * 여기는 **무엇을 받는지 셈만** 한다. 조각은 [컴포넌트](../components/attendance.ts)가
 * 소원권 저장소로 넣고, 보호권은 [출헉 저장소](store.ts)가 출헉과 같은 트랜잭션에서 넣는다
 * (보호권은 연속을 따질 때 바로 써야 해서 출헉 기록 곁에 있다).
 */

export interface RewardLine {
  /** 왜 받는지 — 「3위」 · 「연속 5일」 · 「누적 10일」 · 「연속 73일」. 역사의 사유로도 쓴다. */
  readonly label: string;
  readonly item: "fragment" | "shield";
  readonly amount: number;
}

/** 그 순위의 조각. 10위 밖이거나 순위가 없으면 0. */
export function rankReward(rank: number | null): number {
  return rank === null ? 0 : (RANK_REWARDS[rank - 1] ?? 0);
}

export function rewardsFor(
  rank: number | null,
  record: { readonly streak: number; readonly total: number },
): RewardLine[] {
  const lines: RewardLine[] = [];

  const byRank = rankReward(rank);
  if (byRank > 0 && rank !== null) lines.push({ label: `${rank}위`, item: "fragment", amount: byRank });

  if (record.streak > 0 && record.streak % STREAK_REWARD_EVERY === 0) {
    lines.push({ label: `연속 ${record.streak}일`, item: "fragment", amount: MILESTONE_FRAGMENTS });
  }
  if (record.total > 0 && record.total % TOTAL_REWARD_EVERY === 0) {
    lines.push({ label: `누적 ${record.total}일`, item: "fragment", amount: MILESTONE_FRAGMENTS });
  }
  if (record.streak > 0 && record.streak % SHIELD_EVERY === 0) {
    lines.push({ label: `연속 ${record.streak}일`, item: "shield", amount: 1 });
  }

  return lines;
}

/** 조각만 더한 것. 소원권 저장소에 한 번에 넣는다. */
export function fragmentsOf(lines: readonly RewardLine[]): number {
  return lines.filter((line) => line.item === "fragment").reduce((sum, line) => sum + line.amount, 0);
}
