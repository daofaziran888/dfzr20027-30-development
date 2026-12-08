import type { EntryRow, ModuleNotice, NoticeContext } from '@/data/types'
import { queryBackorder } from './backorder'

export const MODULE = 'medicine'
export const ENTITY = '医疗装备'
export const NAME = '医疗装备'
export const OPERATION_TERM = "提交确认"
export const FIELDS = ["装备名称", "规格", "现有数量", "有效期", "存放仓库", "上次检查", "检查员"]
export const REQUIRED_FIELDS = ["装备名称", "规格", "现有数量"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交确认": "待确认", "提交医疗装备": "已确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 合规批次：装备名称与确切规格完全一致、记录有效且仍在有效期内。 */
export function compliantBatches(rows: EntryRow[], name: string, spec: string, today = new Date()): EntryRow[] {
  const wantedName = name.trim()
  const wantedSpec = spec.trim()
  return rows.filter((row) => {
    if (row.status === '已撤回') return false
    if (wantedName && String(row['装备名称'] ?? '') !== wantedName) return false
    if (String(row['规格'] ?? '') !== wantedSpec) return false
    const expiry = String(row['有效期'] ?? '').trim()
    if (!expiry || expiry === '/') return true
    const expiryDate = new Date(expiry)
    if (isNaN(expiryDate.getTime())) return true
    return expiryDate.getTime() >= today.getTime()
  })
}

/** 同规格合规实物的可发数量（各合规批次现有数量合计）。 */
export function availableCompliant(rows: EntryRow[], name: string, spec: string, today = new Date()): number {
  return compliantBatches(rows, name, spec, today).reduce(
    (sum, row) => sum + Math.max(0, Number(row['现有数量']) || 0),
    0,
  )
}

/**
 * 领用页提示钩子：
 * - 有合规实物：不打扰；
 * - 暂无同规格实物：说明原因（没有完全一致的合规批次），并关联待补联；
 * - 掉线：区分「本机已有待补申请」和「本机无记录、无法确认合规批次」。
 */
export function notice(rows: EntryRow[], ctx: NoticeContext): ModuleNotice | null {
  const spec = (ctx.filters['规格'] ?? '').trim()
  if (!spec) return null
  const name = (ctx.filters['装备名称'] ?? '').trim()
  const result = queryBackorder(rows, ctx.rows['backorder'] ?? [], name, spec, ctx.online)
  switch (result.outcome) {
    case 'in-stock':
      return null
    case 'offline-has-backorder':
    case 'offline-no-record':
    case 'backorder-open':
    case 'no-compliant-batch':
      return {
        tone: result.online ? 'warning' : 'offline',
        text: result.online ? result.reason : result.message,
      }
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
