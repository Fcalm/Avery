import type { ResolvedModelConfiguration } from '@avery/agent-sdk';
import type { AgentGoalState } from '@avery/contracts';

export const GoalReviewLimit = 6;
/** 显式续跑须给续跑审核和最终交付各留一次审核额度。 */
export const GoalResumeReviewSlots = 2;
export const GoalTokenLimit = 20_000_000;
export const GoalTimeLimit = 3 * 60 * 60_000;

/** 持久目标保存模型身份、裁决及有限候选内容。凭据和完整证据包只在执行期间使用。 */
export interface SessionGoal extends Omit<AgentGoalState, 'canContinue'> {
  id: string;
  requestId: string;
  previousRequestIds?: string[];
  modelConfiguration: ResolvedModelConfiguration;
  executionTokens: number;
  activeMs: number;
  lastEvidenceHash?: string;
  repeatedReviews: number;
  /** 续跑可带上一次候选供核对，编辑目标时丢弃。 */
  lastCandidate?: string;
  /** 状态未知的写操作需要先核对，不能通过 Goal 的继续入口自动复用。 */
  outcomeUnknown?: boolean;
}

export function GoalBudgetReason(goal: SessionGoal, activeMs: number): string | undefined {
  if (goal.activeMs + activeMs >= GoalTimeLimit) return '目标已达到 3 小时的运行上限。';
  if (goal.executionTokens + goal.reviewTokens >= GoalTokenLimit) return '目标已达到 2,000 万 Token 的累计用量上限。';
  return undefined;
}
