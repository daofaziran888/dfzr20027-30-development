/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 工作台通用提示：业务解释（无合规批次原因、掉线区分、核对结论等）。 */
export type ModuleNotice = {
  tone: 'info' | 'warning' | 'offline'
  text: string
}

/** 领域提示钩子的上下文：当前筛选条件、在线状态与全部模块的本机数据。 */
export type NoticeContext = {
  filters: Record<string, string>
  online: boolean
  rows: Record<string, EntryRow[]>
}
