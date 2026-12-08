import type { EntryRow, ModuleNotice, NoticeContext } from '@/data/types'
import { availableCompliant } from './medicine'

/**
 * 交接凭证：移动领用的实物交接凭据。
 * 重开原留单时，必须凭凭证区分三件货的三种去向：
 * 已交到卫生站、仅暂留柜台、已真实退回；新队伍能领多少由实物交接决定。
 */
export const MODULE = 'delivery'
export const ENTITY = '交接凭证'
export const NAME = '交接凭证'
export const OPERATION_TERM = '登记凭证'
export const FIELDS = [
  '申请编号', '装备名称', '规格', '交接类型', '数量', '交接地点',
  '交接单位', '经手人', '交接日期', '凭证编号', '备注',
]
export const REQUIRED_FIELDS = ['申请编号', '规格', '交接类型', '数量', '经手人']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  '提交确认': '待确认',
  '提交交接凭证': '已确认',
  '撤回记录': '已撤回',
}

/**
 * 交接类型是台账核对的唯一依据：
 * - 实交签收：实物已交到申请单位并签收（离开仓库）；
 * - 暂留柜台：提货记录已开但实物还在仓库柜台，未完成交接；
 * - 真实退回：申请单位把已签收的实物退回仓库并重新入库；
 * - 新队领取：新队伍凭自己的凭证号从仓库可发实物中领走；
 * - 取消未到：取消从未到货的欠付部分，只动欠付量，永远不增加仓库可发库存。
 */
export const HANDOVER_TYPES = ['实交签收', '暂留柜台', '真实退回', '新队领取', '取消未到'] as const
export type HandoverType = (typeof HANDOVER_TYPES)[number]

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const qty = parseInt(values['数量'] || '0')
  if (!isNaN(qty) && qty <= 0) {
    missing.push('数量必须大于0')
  }
  const type = values['交接类型']?.trim() ?? ''
  if (type && !HANDOVER_TYPES.includes(type as HandoverType)) {
    missing.push(`交接类型必须是：${HANDOVER_TYPES.join('、')}`)
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

function confirmed(rows: EntryRow[]): EntryRow[] {
  return rows.filter((row) => row.status === '已确认')
}

function ofApply(rows: EntryRow[], applyNo: string): EntryRow[] {
  const key = applyNo.trim()
  return confirmed(rows).filter((row) => String(row['申请编号'] ?? '') === key)
}

function sumByType(rows: EntryRow[], type: HandoverType): number {
  return rows
    .filter((row) => String(row['交接类型'] ?? '') === type)
    .reduce((sum, row) => sum + (Number(row['数量']) || 0), 0)
}

export type RequisitionAccounting = {
  applyNo: string
  /** 申请总量 */
  requested: number
  /** 已真实交到申请单位并签收的数量（真实退回会冲减） */
  delivered: number
  /** 已开提货记录但实物只暂留在柜台、尚未交到申请单位的数量 */
  heldAtCounter: number
  /** 申请单位已签收后真实退回仓库的数量 */
  returned: number
  /** 取消的从未到货部分 */
  cancelled: number
  /** 卫生站（申请单位）还欠多少未交：申请量 − 实交净额 − 取消量，不为负 */
  owed: number
  /** 仓库为该申请仍压在柜台的实物（可恢复为可发库存） */
  counterHeld: number
  /** 该申请已生成的全部凭证号 */
  vouchers: string[]
  classification:
    | '全部实交'
    | '部分实交部分暂留'
    | '仅暂留未交'
    | '签收后有真实退回'
    | '欠付已取消'
    | '未发生交接'
}

/**
 * 重开原留单：以已确认交接凭证为唯一依据，逐张核对申请的实物去向。
 * 不读取任何「应发/待发」账面数字——没有凭证的两件未到货绝不计入库存。
 */
export function reconcileRequisition(
  applyRow: EntryRow,
  deliveryRows: EntryRow[],
): RequisitionAccounting {
  const applyNo = String(applyRow['申请编号'] ?? applyRow['调用编号'] ?? '')
  const related = ofApply(deliveryRows, applyNo)
  const requested = Number(applyRow['调用数量'] ?? applyRow['待补数量']) || 0

  const signed = sumByType(related, '实交签收')
  const returned = sumByType(related, '真实退回')
  const pickedByTeam = sumByType(related, '新队领取')
  const held = sumByType(related, '暂留柜台')
  const cancelled = sumByType(related, '取消未到')

  // 已交到卫生站 = 实交签收 − 真实退回 − 新队伍从该单领走；不能为负。
  const delivered = Math.max(0, signed - returned - pickedByTeam)
  // 补回的签名先消化柜台暂留量：已被实交/新队领取覆盖的暂留凭证不再压在柜台。
  const counterHeld = Math.max(0, held - Math.max(signed, pickedByTeam))
  const owed = Math.max(0, requested - delivered - cancelled)

  let classification: RequisitionAccounting['classification']
  if (related.length === 0) {
    classification = '未发生交接'
  } else if (returned > 0 && delivered < signed) {
    classification = '签收后有真实退回'
  } else if (delivered > 0 && counterHeld > 0) {
    classification = '部分实交部分暂留'
  } else if (delivered > 0) {
    classification = '全部实交'
  } else if (counterHeld > 0) {
    classification = '仅暂留未交'
  } else {
    classification = '欠付已取消'
  }

  return {
    applyNo,
    requested,
    delivered,
    heldAtCounter: counterHeld,
    returned,
    cancelled,
    owed,
    counterHeld,
    vouchers: related.map((row) => String(row['凭证编号'] ?? '')).filter(Boolean),
    classification,
  }
}

export type WarehousePosition = {
  spec: string
  /** 医疗装备台账里的现有数量 */
  bookStock: number
  /** 暂留柜台、尚未交到申请单位的实物（仍在仓库内） */
  counterHeld: number
  /** 已签收后真实退回、重新入库的实物 */
  returnedIn: number
  /** 新队伍已经凭凭证领走的实物 */
  teamPicked: number
  /**
   * 仓库当前还能发的同规格实物。
   * 关键约束：取消未到（从未到货）不参与计算，不能把未到的两件加进库存。
   */
  freeIssuable: number
}

/**
 * 仓库还能发多少：只由实物交接决定。
 * 可发 = 账面现有 + 柜台暂留 + 真实退回 − 新队已领；取消未到不计入。
 */
export function warehousePosition(
  medicineRows: EntryRow[],
  deliveryRows: EntryRow[],
  spec: string,
): WarehousePosition {
  const wanted = spec.trim()
  const sameSpec = confirmed(deliveryRows).filter((row) => String(row['规格'] ?? '') === wanted)
  // 账面库存同样只认真实合规批次：过期、已撤回的记录不能作为可发实物。
  const bookStock = medicineRows.length
    ? availableCompliant(medicineRows, String(medicineRows[0]?.['装备名称'] ?? ''), wanted)
    : 0
  const heldAll = sumByType(sameSpec, '暂留柜台')
  const signedAll = sumByType(sameSpec, '实交签收')
  const pickedByTeam = sumByType(sameSpec, '新队领取')
  // 柜台暂留一旦补回签名（实交）或被新队伍领走，实物即离开柜台。
  const counterHeld = Math.max(0, heldAll - Math.max(signedAll, pickedByTeam))
  const returnedIn = sumByType(sameSpec, '真实退回')
  const freeIssuable = Math.max(0, bookStock + counterHeld + returnedIn - pickedByTeam)
  return { spec: wanted, bookStock, counterHeld, returnedIn, teamPicked: pickedByTeam, freeIssuable }
}

export type TeamVoucher = {
  voucherNo: string
  applyNo: string
  quantity: number
  unit: string
  date: string
}

/** 新队伍现场能凭哪些凭证号领同规格货；能领的数量就是「新队领取」凭证记录的实际交接量。 */
export function teamVouchers(deliveryRows: EntryRow[], spec: string): TeamVoucher[] {
  const wanted = spec.trim()
  return confirmed(deliveryRows)
    .filter((row) => String(row['规格'] ?? '') === wanted && String(row['交接类型']) === '新队领取')
    .map((row) => ({
      voucherNo: String(row['凭证编号'] ?? ''),
      applyNo: String(row['申请编号'] ?? ''),
      quantity: Number(row['数量']) || 0,
      unit: String(row['交接单位'] ?? ''),
      date: String(row['交接日期'] ?? ''),
    }))
}

export type LedgerIssue =
  | { ok: false; code: 'unknown-type'; message: string }
  | { ok: false; code: 'cancel-exceeds-arrears'; message: string }
  | { ok: false; code: 'issue-exceeds-free'; message: string }
  | { ok: true; message: string }

/**
 * 台账一致性校验：
 * 1. 取消未到的数量不能超过该申请实际还欠的数量（不能取消已经交到卫生站的货）；
 * 2. 新队领取不能超过仓库当时可发实物；
 * 3. 未到货部分即使被取消，也不得作为库存发出。
 */
export function checkLedger(
  applyRows: EntryRow[],
  medicineRows: EntryRow[],
  deliveryRows: EntryRow[],
): LedgerIssue {
  const valid = confirmed(deliveryRows)
  for (const row of valid) {
    const type = String(row['交接类型'] ?? '')
    if (!HANDOVER_TYPES.includes(type as HandoverType)) {
      return { ok: false, code: 'unknown-type', message: `凭证 ${row['凭证编号'] ?? row.id} 的交接类型「${type}」无法识别` }
    }
  }

  for (const apply of applyRows) {
    const acc = reconcileRequisition(apply, deliveryRows)
    const cancelled = sumByType(ofApply(deliveryRows, acc.applyNo), '取消未到')
    // 取消量只能落在从未到货的欠付里：取消后欠付不得为负。
    if (cancelled > acc.requested - acc.delivered) {
      return {
        ok: false,
        code: 'cancel-exceeds-arrears',
        message: `申请 ${acc.applyNo} 取消 ${cancelled} 件，但未到货欠付只有 ${acc.requested - acc.delivered} 件，不能取消已交到卫生站的实物`,
      }
    }
  }

  const specs = new Set(valid.map((row) => String(row['规格'] ?? '')).filter(Boolean))
  for (const spec of specs) {
    const pos = warehousePosition(medicineRows, deliveryRows, spec)
    if (pos.teamPicked > pos.bookStock + pos.counterHeld + pos.returnedIn) {
      return {
        ok: false,
        code: 'issue-exceeds-free',
        message: `规格「${spec}」新队伍已领 ${pos.teamPicked} 件，超过仓库实物（账面 ${pos.bookStock} + 柜台暂留 ${pos.counterHeld} + 退回 ${pos.returnedIn}），未到货部分不得充作库存`,
      }
    }
  }

  return { ok: true, message: '台账一致：库存只由实物交接凭证驱动，未到货部分未计入可发库存' }
}

/** 工作台通用提示钩子：在凭证页直接提示当前筛选申请的核对结论。 */
export function notice(rows: EntryRow[], ctx: NoticeContext): ModuleNotice | null {
  const applyNo = (ctx.filters['申请编号'] ?? '').trim()
  if (!applyNo) return null
  const related = ofApply(rows, applyNo)
  if (!related.length) return null
  const signed = sumByType(related, '实交签收')
  const held = sumByType(related, '暂留柜台')
  const returned = sumByType(related, '真实退回')
  const cancelled = sumByType(related, '取消未到')
  const parts: string[] = []
  if (signed) parts.push(`实交签收 ${signed}`)
  if (held) parts.push(`暂留柜台 ${held}`)
  if (returned) parts.push(`真实退回 ${returned}`)
  if (cancelled) parts.push(`取消未到 ${cancelled}（不计入库存）`)
  return { tone: 'info', text: `申请 ${applyNo}：${parts.join('、')} 件` }
}

export function domainSnapshot(rows: EntryRow[]) {
  const confirmedRows = confirmed(rows)
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}台账`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byType: Object.fromEntries(
      HANDOVER_TYPES.map((type) => [type, sumByType(confirmedRows, type)]),
    ),
    totalVouchers: confirmedRows.length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
