import type { EntryRow, ModuleNotice, NoticeContext } from '@/data/types'
import { availableCompliant } from './medicine'

/**
 * 待补联：移动领用现场找不到合规规格实物时的待补办理。
 * 一张待补联必须保存「确切规格」和「接收资格」，不能只写装备名称。
 */
export const MODULE = 'backorder'
export const ENTITY = '待补联'
export const NAME = '医疗装备待补'
export const OPERATION_TERM = '登记待补'
export const FIELDS = [
  '装备名称', '确切规格', '待补数量', '已到数量', '接收单位', '接收资格',
  '关联申请编号', '申请人', '申请日期', '备注',
]
export const REQUIRED_FIELDS = ['装备名称', '确切规格', '待补数量', '接收单位', '接收资格']
export const STATUS_ORDER = ['待补', '部分到货', '已补齐', '已取消']
export const ACTION_RULES: Record<string, string> = {
  '登记待补': '待补',
  '记录到货': '部分到货',
  '确认补齐': '已补齐',
  '取消待补': '已取消',
}

// 仍在等待到货的状态；已补齐、已取消都不再占用欠付量。
const ACTIVE_STATUSES = ['待补', '部分到货']

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const qty = parseInt(values['待补数量'] || '0')
  if (!isNaN(qty) && qty <= 0) {
    missing.push('待补数量必须大于0')
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 待补联的终态：补齐或取消后不再占待处理；待补、部分到货仍待处理。 */
export function isTerminalStatus(status: string): boolean {
  return status === '已补齐' || status === '已取消'
}

/** 取消待补是正常业务处理，不属于异常记录。 */
export function isAbnormalAction(): boolean {
  return false
}

/**
 * 领域动作对记录字段的附带修改（在通用状态流转之外执行）。
 * - 记录到货：每来一批，已到数量累加 1，并按累计到货量重算状态；
 * - 确认补齐：到货量补齐到申请量，状态转已补齐。
 */
export function applyActionToRow(row: EntryRow, action: string): EntryRow {
  if (action === '记录到货') {
    const need = Number(row['待补数量']) || 0
    const arrived = Math.min(need, (Number(row['已到数量']) || 0) + 1)
    const next: EntryRow = { ...row, 已到数量: arrived }
    next.status = arrivalStatus(next)
    next.pending = !isTerminalStatus(next.status)
    return next
  }
  if (action === '确认补齐') {
    const next: EntryRow = { ...row, 已到数量: Number(row['待补数量']) || 0 }
    next.status = '已补齐'
    next.pending = false
    return next
  }
  return row
}

/** 动作前置校验：未到齐不允许确认补齐。 */
export function guardAction(row: EntryRow, action: string): string | null {
  if (action === '确认补齐' && remainingOf(row) > 0) {
    return `还欠 ${remainingOf(row)} 件未到货，不能确认补齐；请先逐批记录到货或取消待补`
  }
  return null
}

export function isActiveBackorder(row: EntryRow): boolean {
  return ACTIVE_STATUSES.includes(String(row.status))
}

/** 该待补联还差多少件到货。 */
export function remainingOf(row: EntryRow): number {
  const need = Number(row['待补数量']) || 0
  const arrived = Number(row['已到数量']) || 0
  return Math.max(0, need - arrived)
}

/** 按确切规格（可再限定接收单位）找出仍有效的待补联。 */
export function findBackorders(rows: EntryRow[], spec: string, unit?: string): EntryRow[] {
  const wanted = spec.trim()
  return rows.filter(
    (row) =>
      isActiveBackorder(row) &&
      String(row['确切规格'] ?? '') === wanted &&
      (unit === undefined || unit === '' || String(row['接收单位'] ?? '') === unit.trim()),
  )
}

/** 某确切规格当前仍欠付的总数。 */
export function owedQuantity(rows: EntryRow[], spec: string, unit?: string): number {
  return findBackorders(rows, spec, unit).reduce((sum, row) => sum + remainingOf(row), 0)
}

/** 按到货数量推状态：一件未到为待补、部分到为部分到货、到齐为已补齐。 */
export function arrivalStatus(row: EntryRow): string {
  const arrived = Number(row['已到数量']) || 0
  const need = Number(row['待补数量']) || 0
  if (arrived <= 0) return '待补'
  if (arrived >= need) return '已补齐'
  return '部分到货'
}

export type BackorderQuery =
  | { outcome: 'offline-has-backorder'; online: false; owed: number; message: string }
  | { outcome: 'offline-no-record'; online: false; owed: 0; message: string }
  | { outcome: 'in-stock'; online: true; available: number }
  | { outcome: 'backorder-open'; online: true; owed: number; reason: string }
  | { outcome: 'no-compliant-batch'; online: true; reason: string }

/**
 * 领用页查询：
 * - 在线且有合规批次：正常领用；
 * - 在线但无同规格实物：说明原因，若已有待补联则告知欠付量，否则提示登记待补联；
 * - 短时掉线查询失败：只能依据本机待补联区分「已有待补申请」与「本机无记录、无法确认合规批次」，
 *   绝不把离线无记录误报成实际没有合规批次。
 */
export function queryBackorder(
  medicineRows: EntryRow[],
  backorderRows: EntryRow[],
  name: string,
  spec: string,
  online: boolean,
): BackorderQuery {
  const wantedSpec = spec.trim()
  if (!online) {
    const active = findBackorders(backorderRows, wantedSpec)
    const owed = active.reduce((sum, row) => sum + remainingOf(row), 0)
    if (active.length > 0) {
      return {
        outcome: 'offline-has-backorder',
        online: false,
        owed,
        message: `查询失败（短时掉线）：本机已有「${wantedSpec}」待补申请，仍欠 ${owed} 件，网络恢复后重查库存，请勿重复登记`,
      }
    }
    return {
      outcome: 'offline-no-record',
      online: false,
      owed: 0,
      message: `查询失败（短时掉线）：本机没有「${wantedSpec}」待补申请记录，无法确认是否存在合规批次，请网络恢复后重新查询`,
    }
  }

  const available = availableCompliant(medicineRows, name.trim(), wantedSpec)
  if (available > 0) {
    return { outcome: 'in-stock', online: true, available }
  }

  const owed = owedQuantity(backorderRows, wantedSpec)
  if (owed > 0) {
    return {
      outcome: 'backorder-open',
      online: true,
      owed,
      reason: `暂无同规格实物：仓库没有与「${wantedSpec}」完全一致的合规在库批次；该规格已有待补联，尚欠 ${owed} 件，到货后优先配发`,
    }
  }
  return {
    outcome: 'no-compliant-batch',
    online: true,
    reason: `暂无同规格实物：仓库没有与「${wantedSpec}」完全一致的合规批次，可登记待补联，写明确切规格与接收资格`,
  }
}

/** 工作台通用提示钩子：按领用页筛选条件解释为什么领不到货。 */
export function notice(rows: EntryRow[], ctx: NoticeContext): ModuleNotice | null {
  const spec = (ctx.filters['确切规格'] ?? '').trim()
  if (!spec) return null
  const owed = owedQuantity(rows, spec)
  if (owed <= 0) return null
  return { tone: 'info', text: `「${spec}」仍有 ${owed} 件待补未到货，到货后按接收资格配发` }
}

export function domainSnapshot(rows: EntryRow[]) {
  const active = rows.filter((row) => isActiveBackorder(row))
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}台账`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    active: active.length,
    totalOwed: active.reduce((sum, row) => sum + remainingOf(row), 0),
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

/** 工作台统计卡：待补联使用自定义状态机，不能套用通用的「待确认/已确认」计数。 */
export function statCards(rows: EntryRow[]): { label: string; value: number }[] {
  const snapshot = domainSnapshot(rows)
  return [
    { label: '待补联总数', value: snapshot.count },
    { label: '待补处理中', value: snapshot.active },
    { label: '累计欠付件数', value: snapshot.totalOwed },
  ]
}
