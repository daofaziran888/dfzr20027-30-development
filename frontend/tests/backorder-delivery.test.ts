/**
 * 医疗装备移动领用 — 待补联与交接凭证业务测试
 * 场景：卫生站缺 5 件小号夹板，仓库先到 3 件；手机已为原申请开提货记录，
 * 签收回包丢失。新队伍现场领同规格货，卫生站随后取消未到部分。
 * 重开原留单必须分清：已交到卫生站 / 仅暂留柜台 / 已真实退回；
 * 两种操作顺序（先取消后补签名、先实交后取消）核对结果必须一致，
 * 且未到的 2 件绝不能加进库存。
 */
import { describe, expect, it } from 'vitest'
import * as backorder from '../src/domain/backorder'
import * as delivery from '../src/domain/delivery'
import * as medicine from '../src/domain/medicine'
import { createEntry, resetModule, runAction, listEntries } from '../src/api/local-service'
import type { EntryRow } from '../src/data/types'

const SPEC = '小号150mm×40mm'
const APPLY_NO = 'MED-2026-0901'
const TODAY = new Date('2026-12-08')

function medicineRows(): EntryRow[] {
  return [
    { id: 1, status: '已确认', pending: false, abnormal: false, 装备名称: '医用夹板', 规格: SPEC, 现有数量: 0, 有效期: '2028-06-30' },
    { id: 2, status: '已确认', pending: false, abnormal: false, 装备名称: '医用夹板', 规格: '大号250mm×60mm', 现有数量: 12, 有效期: '2028-06-30' },
    { id: 3, status: '已确认', pending: false, abnormal: false, 装备名称: '医用夹板', 规格: SPEC, 现有数量: 8, 有效期: '2025-01-01' },
    { id: 4, status: '已撤回', pending: false, abnormal: false, 装备名称: '医用夹板', 规格: SPEC, 现有数量: 99, 有效期: '2028-06-30' },
  ]
}

function backorderRows(overrides: Partial<EntryRow> = {}): EntryRow[] {
  return [
    {
      id: 1,
      status: '部分到货',
      pending: true,
      abnormal: false,
      装备名称: '医用夹板',
      确切规格: SPEC,
      待补数量: 5,
      已到数量: 3,
      接收单位: '城东街道卫生站',
      接收资格: '持证医护人员签收',
      关联申请编号: APPLY_NO,
      ...overrides,
    } as EntryRow,
  ]
}

function applyRow(): EntryRow {
  return {
    id: 3,
    status: '已确认',
    pending: false,
    abnormal: false,
    申请编号: APPLY_NO,
    调用装备: '医用夹板',
    调用数量: 5,
    调用单位: '城东街道卫生站',
  }
}

function voucher(
  id: number,
  type: delivery.HandoverType,
  qty: number,
  no: string,
  extra: Partial<EntryRow> = {},
): EntryRow {
  return {
    id,
    status: '已确认',
    pending: false,
    abnormal: false,
    申请编号: APPLY_NO,
    装备名称: '医用夹板',
    规格: SPEC,
    交接类型: type,
    数量: qty,
    交接单位: '城东街道卫生站',
    经手人: '王强',
    交接日期: '2026-09-03',
    凭证编号: no,
    ...extra,
  } as EntryRow
}

describe('待补联 — 确切规格与接收资格', () => {
  it('缺少确切规格或接收资格时不予登记', () => {
    const missing = backorder.validate({
      装备名称: '医用夹板',
      确切规格: '',
      待补数量: '5',
      接收单位: '城东街道卫生站',
      接收资格: '',
    })
    expect(missing).toContain('确切规格')
    expect(missing).toContain('接收资格')
  })

  it('待补数量必须大于 0', () => {
    const missing = backorder.validate({
      装备名称: '医用夹板',
      确切规格: SPEC,
      待补数量: '0',
      接收单位: '城东街道卫生站',
      接收资格: '持证签收',
    })
    expect(missing.some((m) => m.includes('待补数量'))).toBe(true)
  })

  it('部分到货后仍欠 2 件，且只匹配完全一致的确切规格', () => {
    const rows = backorderRows()
    expect(backorder.remainingOf(rows[0])).toBe(2)
    expect(backorder.owedQuantity(rows, SPEC)).toBe(2)
    // 近似规格不得命中
    expect(backorder.findBackorders(rows, '小号夹板')).toHaveLength(0)
    expect(backorder.findBackorders(rows, SPEC)).toHaveLength(1)
  })

  it('已补齐与已取消的待补联不再占用欠付量', () => {
    const rows = backorderRows()
    rows.push({
      ...backorderRows({ id: 2, status: '已补齐', 待补数量: 4, 已到数量: 4 })[0],
    })
    rows.push({
      ...backorderRows({ id: 3, status: '已取消', 待补数量: 2, 已到数量: 0 })[0],
    })
    expect(backorder.owedQuantity(rows, SPEC)).toBe(2)
  })

  it('到货状态按到货数量推导', () => {
    const base = backorderRows()[0]
    expect(backorder.arrivalStatus({ ...base, 已到数量: 0 })).toBe('待补')
    expect(backorder.arrivalStatus({ ...base, 已到数量: 3 })).toBe('部分到货')
    expect(backorder.arrivalStatus({ ...base, 已到数量: 5 })).toBe('已补齐')
  })

  it('记录到货逐批累加已到数量并重算状态，到顶后不再溢出', () => {
    let row = backorderRows({ 已到数量: 0, status: '待补' })[0]
    row = backorder.applyActionToRow(row, '记录到货')
    expect(row['已到数量']).toBe(1)
    expect(row.status).toBe('部分到货')
    row = backorder.applyActionToRow(row, '记录到货')
    expect(row['已到数量']).toBe(2)
    // 连续点到超过申请量也只补齐到 5
    for (let i = 0; i < 5; i++) row = backorder.applyActionToRow(row, '记录到货')
    expect(row['已到数量']).toBe(5)
    expect(row.status).toBe('已补齐')
  })

  it('未到齐时确认补齐会被拦下', () => {
    const row = backorderRows()[0]
    expect(backorder.guardAction(row, '确认补齐')).toContain('还欠 2 件')
    const full = backorder.applyActionToRow(row, '确认补齐')
    expect(full['已到数量']).toBe(5)
    expect(full.status).toBe('已补齐')
    expect(backorder.guardAction(full, '确认补齐')).toBeNull()
  })
})

describe('医疗装备 — 合规批次查询', () => {
  it('只把名称与确切规格一致、未撤回且在有效期内的批次算作合规', () => {
    const rows = medicineRows()
    const batches = medicine.compliantBatches(rows, '医用夹板', SPEC, TODAY)
    expect(batches).toHaveLength(1)
    expect(batches[0].id).toBe(1)
    // 过期批次(id 3)与已撤回批次(id 4)被排除，合规可发为 0
    expect(medicine.availableCompliant(rows, '医用夹板', SPEC, TODAY)).toBe(0)
    // 大号是不同规格，不能替代小号
    expect(medicine.availableCompliant(rows, '医用夹板', '大号250mm×60mm', TODAY)).toBe(12)
  })
})

describe('领用页查询 — 无货原因与掉线区分', () => {
  it('在线且无同规格实物时说明原因，并关联已有待补联的欠付量', () => {
    const result = backorder.queryBackorder(medicineRows(), backorderRows(), '医用夹板', SPEC, true)
    expect(result.online).toBe(true)
    expect(result.outcome).toBe('backorder-open')
    if (result.outcome === 'backorder-open') {
      expect(result.owed).toBe(2)
      expect(result.reason).toContain('暂无同规格实物')
      expect(result.reason).toContain(SPEC)
    }
  })

  it('在线且无待补联时提示可登记待补联，而不是误称已有申请', () => {
    const result = backorder.queryBackorder(medicineRows(), [], '医用夹板', SPEC, true)
    expect(result.outcome).toBe('no-compliant-batch')
    if (result.outcome === 'no-compliant-batch') {
      expect(result.reason).toContain('待补联')
    }
  })

  it('在线有合规批次时正常返回可发数量', () => {
    const rows = medicineRows()
    rows[0] = { ...rows[0], 现有数量: 6 }
    const result = backorder.queryBackorder(rows, backorderRows(), '医用夹板', SPEC, true)
    expect(result.outcome).toBe('in-stock')
    if (result.outcome === 'in-stock') expect(result.available).toBe(6)
  })

  it('掉线且本机有待补申请时，明确告知欠付并提示勿重复登记', () => {
    const result = backorder.queryBackorder(medicineRows(), backorderRows(), '医用夹板', SPEC, false)
    expect(result.outcome).toBe('offline-has-backorder')
    if (result.outcome === 'offline-has-backorder') {
      expect(result.owed).toBe(2)
      expect(result.message).toContain('查询失败')
      expect(result.message).toContain('勿重复登记')
    }
  })

  it('掉线且本机无记录时，只说无法确认，绝不断言实际没有合规批次', () => {
    const result = backorder.queryBackorder(medicineRows(), [], '医用夹板', SPEC, false)
    expect(result.outcome).toBe('offline-no-record')
    if (result.outcome === 'offline-no-record') {
      expect(result.owed).toBe(0)
      expect(result.message).toContain('无法确认是否存在合规批次')
      expect(result.message).not.toContain('没有合规批次')
    }
  })
})

describe('重开原留单 — 三件货的三种去向', () => {
  it('提货记录已开但实物仅暂留柜台：卫生站未签收，欠付仍为 5', () => {
    const rows = [voucher(1, '暂留柜台', 3, 'DV-0903-01')]
    const acc = delivery.reconcileRequisition(applyRow(), rows)
    expect(acc.delivered).toBe(0)
    expect(acc.counterHeld).toBe(3)
    expect(acc.returned).toBe(0)
    expect(acc.owed).toBe(5)
    expect(acc.classification).toBe('仅暂留未交')
  })

  it('补回原签名后 3 件算已交到卫生站，卫生站还欠 2 件', () => {
    const rows = [
      voucher(1, '暂留柜台', 3, 'DV-0903-01'),
      voucher(2, '实交签收', 3, 'DV-0904-02'),
    ]
    const acc = delivery.reconcileRequisition(applyRow(), rows)
    expect(acc.delivered).toBe(3)
    expect(acc.owed).toBe(2)
    expect(acc.classification).toBe('全部实交')
  })

  it('已签收的 3 件真实退回后重新入库，卫生站欠付回到 5', () => {
    const rows = [
      voucher(1, '实交签收', 3, 'DV-0904-02'),
      voucher(2, '真实退回', 3, 'DV-0905-03'),
    ]
    const acc = delivery.reconcileRequisition(applyRow(), rows)
    expect(acc.delivered).toBe(0)
    expect(acc.returned).toBe(3)
    expect(acc.owed).toBe(5)
    expect(acc.classification).toBe('签收后有真实退回')
  })

  it('部分实交、部分暂留时分别计数', () => {
    const rows = [
      voucher(1, '暂留柜台', 3, 'DV-0903-01'),
      voucher(2, '实交签收', 1, 'DV-0904-02'),
    ]
    const acc = delivery.reconcileRequisition(applyRow(), rows)
    expect(acc.delivered).toBe(1)
    // 实交的 1 件来自暂留的 3 件，柜台还剩 2 件（实物守恒：3 = 1 实交 + 2 暂留）
    expect(acc.counterHeld).toBe(2)
    expect(acc.owed).toBe(4)
    expect(acc.classification).toBe('部分实交部分暂留')
  })
})

describe('两种操作顺序 — 核对结果必须一致', () => {
  // 顺序 A：先收取消（取消未到 2 件），再补回原签名（实交 3 件）
  const orderA: EntryRow[] = [
    voucher(1, '暂留柜台', 3, 'DV-0903-01'),
    voucher(2, '取消未到', 2, 'DV-0903-02'),
    voucher(3, '实交签收', 3, 'DV-0904-03'),
  ]
  // 顺序 B：先收实交（实交 3 件），再收取消（取消未到 2 件）
  const orderB: EntryRow[] = [
    voucher(1, '暂留柜台', 3, 'DV-0903-01'),
    voucher(2, '实交签收', 3, 'DV-0904-03'),
    voucher(3, '取消未到', 2, 'DV-0903-02'),
  ]

  it('两种顺序下卫生站欠付、仓库可发量、凭证号完全一致', () => {
    for (const rows of [orderA, orderB]) {
      const acc = delivery.reconcileRequisition(applyRow(), rows)
      expect(acc.delivered).toBe(3)
      expect(acc.cancelled).toBe(2)
      expect(acc.owed).toBe(0)
      expect(acc.vouchers).toContain('DV-0903-02')
      expect(acc.vouchers).toContain('DV-0904-03')

      const pos = delivery.warehousePosition(medicineRows(), rows, SPEC)
      // 账面 0（过期/撤回批次不算），取消的 2 件从未到货，绝不能进库存
      expect(pos.freeIssuable).toBe(0)
    }
  })

  it('取消未到不增加仓库可发库存', () => {
    const withCancel = delivery.warehousePosition(medicineRows(), orderA, SPEC)
    const withoutCancel = delivery.warehousePosition(
      medicineRows(),
      orderA.filter((r) => r['交接类型'] !== '取消未到'),
      SPEC,
    )
    expect(withCancel.freeIssuable).toBe(withoutCancel.freeIssuable)
    expect(withCancel.freeIssuable).toBe(0)
  })

  it('台账校验拒绝把已交实物当作未到货取消', () => {
    const bad: EntryRow[] = [
      voucher(1, '实交签收', 3, 'DV-0904-03'),
      voucher(2, '取消未到', 3, 'DV-0903-02'), // 只剩 2 件未到，取消 3 件越界
    ]
    const result = delivery.checkLedger([applyRow()], medicineRows(), bad)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('cancel-exceeds-arrears')
  })

  it('台账校验拒绝新队伍领取超过仓库实物（未到货不得充库存）', () => {
    const bad: EntryRow[] = [voucher(1, '新队领取', 2, 'DV-0906-04', { 交接单位: '市级应急新队伍' })]
    const result = delivery.checkLedger([applyRow()], medicineRows(), bad)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe('issue-exceeds-free')
  })

  it('合规台账通过校验', () => {
    const result = delivery.checkLedger([applyRow()], medicineRows(), orderA)
    expect(result.ok).toBe(true)
  })
})

describe('新队伍现场领用 — 数量由实物交接决定', () => {
  it('柜台暂留的 3 件被新队伍凭凭证号领走：可发量归零，留单不再压柜台', () => {
    const rows: EntryRow[] = [
      voucher(1, '暂留柜台', 3, 'DV-0903-01'),
      voucher(2, '新队领取', 3, 'DV-0906-04', { 交接单位: '市级应急新队伍' }),
    ]
    const pos = delivery.warehousePosition(medicineRows(), rows, SPEC)
    expect(pos.counterHeld).toBe(0)
    expect(pos.teamPicked).toBe(3)
    expect(pos.freeIssuable).toBe(0)

    const vouchers = delivery.teamVouchers(rows, SPEC)
    expect(vouchers).toHaveLength(1)
    expect(vouchers[0].voucherNo).toBe('DV-0906-04')
    expect(vouchers[0].quantity).toBe(3)
  })

  it('真实退回入库的实物可被新队伍领走，取消未到的部分仍不可发', () => {
    const rows: EntryRow[] = [
      voucher(1, '实交签收', 3, 'DV-0904-02'),
      voucher(2, '真实退回', 3, 'DV-0905-03'),
      voucher(3, '取消未到', 2, 'DV-0903-02'),
      voucher(4, '新队领取', 3, 'DV-0906-04', { 交接单位: '市级应急新队伍' }),
    ]
    const pos = delivery.warehousePosition(medicineRows(), rows, SPEC)
    // 可发 = 账面0 + 柜台0 + 退回3 − 已领3 = 0；取消的 2 件不参与
    expect(pos.returnedIn).toBe(3)
    expect(pos.freeIssuable).toBe(0)
    expect(delivery.teamVouchers(rows, SPEC)[0].quantity).toBe(3)
  })

  it('新队领取同时冲减原申请的实交计数', () => {
    const rows: EntryRow[] = [
      voucher(1, '实交签收', 3, 'DV-0904-02'),
      voucher(2, '新队领取', 2, 'DV-0906-04', { 交接单位: '市级应急新队伍' }),
    ]
    const acc = delivery.reconcileRequisition(applyRow(), rows)
    expect(acc.delivered).toBe(1)
  })
})

describe('交接凭证 — 校验与快照', () => {
  it('交接类型不在枚举内时拒绝', () => {
    const missing = delivery.validate({
      申请编号: APPLY_NO,
      规格: SPEC,
      交接类型: '口头交代',
      数量: '1',
      经手人: '王强',
    })
    expect(missing.some((m) => m.includes('交接类型'))).toBe(true)
  })

  it('快照按交接类型汇总件数', () => {
    const rows: EntryRow[] = [
      voucher(1, '实交签收', 3, 'DV-1'),
      voucher(2, '取消未到', 2, 'DV-2'),
    ]
    const snap = delivery.domainSnapshot(rows)
    expect(snap.byType['实交签收']).toBe(3)
    expect(snap.byType['取消未到']).toBe(2)
    expect(snap.totalVouchers).toBe(2)
  })
})

describe('本地服务 — 待补联动作落盘', () => {
  it('登记待补后记录到货会累加已到数量，取消是正常态不是异常', () => {
    resetModule('backorder')
    const created = createEntry('backorder', {
      装备名称: '医用夹板',
      确切规格: SPEC,
      待补数量: '3',
      已到数量: '',
      接收单位: '城东街道卫生站',
      接收资格: '持证医护人员签收',
    })
    expect(created.ok).toBe(true)
    // 种子里已有待补联，新建行取最大编号，不能用 items[0]
    const id = Math.max(...listEntries('backorder').items.map((r) => Number(r.id)))

    let result = runAction('backorder', id, '记录到货')
    expect(result.ok).toBe(true)
    let row = listEntries('backorder').items.find((r) => r.id === id)!
    expect(row['已到数量']).toBe(1)
    expect(row.status).toBe('部分到货')
    expect(row.pending).toBe(true)

    // 未到齐不允许补齐
    expect(runAction('backorder', id, '确认补齐').ok).toBe(false)

    result = runAction('backorder', id, '取消待补')
    expect(result.ok).toBe(true)
    row = listEntries('backorder').items.find((r) => r.id === id)!
    expect(row.status).toBe('已取消')
    expect(row.pending).toBe(false)
    expect(row.abnormal).toBe(false)
  })

  it('交接凭证非法交接类型在登记校验阶段被拒绝', () => {
    resetModule('delivery')
    const result = createEntry('delivery', {
      申请编号: APPLY_NO,
      装备名称: '医用夹板',
      规格: SPEC,
      交接类型: '微信口头交代',
      数量: '1',
      交接地点: '柜台',
      交接单位: '卫生站',
      经手人: '王强',
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('交接类型')
  })
})
