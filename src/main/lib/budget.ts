export type BudgetLevel = 'ok' | 'warn' | 'over'

/** 80% of the limit warns, 100% is over. A limit of 0 means no limit. */
export function budgetLevel(costUsd: number | undefined, limitUsd: number | undefined): BudgetLevel {
  if (!limitUsd || limitUsd <= 0 || costUsd === undefined) return 'ok'
  if (costUsd >= limitUsd) return 'over'
  if (costUsd >= limitUsd * 0.8) return 'warn'
  return 'ok'
}
