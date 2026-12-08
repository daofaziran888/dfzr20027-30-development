import type { EntryRow } from '@/data/types'

export const MODULE = 'apply'
export const ENTITY = '调用申请'
export const NAME = '装备调用'
export const OPERATION_TERM = "提交确认"
export const FIELDS = ["申请编号", "调用装备", "调用数量", "调用目的", "调用单位", "申请人", "审批人", "调用日期"]
export const REQUIRED_FIELDS = ["调用装备", "调用数量", "调用目的"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交确认": "待确认", "提交调用申请": "已确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const qty = parseInt(values["调用数量"] || "0")
  if (!isNaN(qty) && qty <= 0) {
    missing.push("调用数量必须大于0")
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  const approved = rows.filter((r) => r.status === "已确认")
  return {
    module: MODULE, entity: ENTITY, artifact: `${ENTITY}状态记录`,
    count: rows.length, abnormal: rows.filter((r) => r.abnormal).length,
    approved: approved.length,
    totalQuantity: approved.reduce((sum, r) => sum + (Number(r["调用数量"]) || 0), 0),
    byStatus: Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length])),
  }
}