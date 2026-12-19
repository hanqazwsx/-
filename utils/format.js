/** utils/format.js —— 展示层格式化工具（时间 / 日期分组） */

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const UNKNOWN_DATE_KEY = 'unknown'

function pad(num) {
  return num < 10 ? `0${num}` : `${num}`
}

/** 把时间戳 / ISO 字符串 / Date / 云数据库日期对象统一转成毫秒时间戳；无效返回 0 */
function toTimestamp(value) {
  if (value instanceof Date) {
    const t = value.getTime()
    return isNaN(t) ? 0 : t
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0
  }
  if (typeof value === 'string' && value) {
    // 兼容 ISO 日期字符串与纯数字字符串
    const asNum = Number(value)
    if (Number.isFinite(asNum)) return asNum > 0 ? asNum : 0
    const t = new Date(value).getTime()
    return isNaN(t) ? 0 : t
  }
  if (value && typeof value === 'object') {
    if (value.$date != null) {
      const t = new Date(value.$date).getTime()
      return isNaN(t) ? 0 : t
    }
    if (typeof value.getTime === 'function') {
      const t = value.getTime()
      return isNaN(t) ? 0 : t
    }
  }
  return 0
}

/**
 * 格式化为本地日期键 YYYY-MM-DD（用于 dateKey / 按日期分组）。
 * 传入的已经是合法 dateKey 字符串时原样返回；无效返回空串。
 */
function formatDateKey(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (DATE_KEY_PATTERN.test(trimmed)) return trimmed
  }
  const ts = toTimestamp(value)
  if (!ts) return ''
  const date = new Date(ts)
  if (isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 统一展示格式：YYYY-MM-DD HH:mm（时间无效时返回「时间未知」） */
function formatDateTime(value) {
  const ts = toTimestamp(value)
  if (!ts) return '时间未知'
  const date = new Date(ts)
  if (isNaN(date.getTime())) return '时间未知'
  return `${formatDateKey(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 旧的友好时间文案：今天 HH:mm / 昨天 HH:mm / MM月DD日 HH:mm / YYYY年MM月DD日 HH:mm */
function formatTime(timestamp) {
  const ts = toTimestamp(timestamp)
  if (!ts) return ''
  const date = new Date(ts)
  if (isNaN(date.getTime())) return ''
  const now = new Date()
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`

  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86400000)
  if (dayDiff === 0) return `今天 ${hm}`
  if (dayDiff === 1) return `昨天 ${hm}`

  const md = `${pad(date.getMonth() + 1)}月${pad(date.getDate())}日`
  if (date.getFullYear() === now.getFullYear()) return `${md} ${hm}`
  return `${date.getFullYear()}年${md} ${hm}`
}

/** 日期分组标题：今天 / 昨天 / YYYY-MM-DD；未知日期返回「未知日期」 */
function formatDateGroupLabel(dateKey) {
  const key = formatDateKey(dateKey)
  if (!key) return '未知日期'
  const now = Date.now()
  if (key === formatDateKey(now)) return '今天'
  if (key === formatDateKey(now - 86400000)) return '昨天'
  return key
}

/**
 * 把订单列表按日期分组（保持组内原有顺序，日期倒序，未知日期排最后）
 * 返回 [{ dateKey, dateLabel, orders }]
 */
function groupOrdersByDate(orders) {
  const list = Array.isArray(orders) ? orders : []
  const map = {}
  const keys = []

  list.forEach((order) => {
    const rawKey = order && order.dateKey
    const dateKey = formatDateKey(rawKey) || formatDateKey(order && order.createTime) || UNKNOWN_DATE_KEY
    if (!map[dateKey]) {
      map[dateKey] = []
      keys.push(dateKey)
    }
    map[dateKey].push(order)
  })

  keys.sort((a, b) => {
    if (a === UNKNOWN_DATE_KEY) return 1
    if (b === UNKNOWN_DATE_KEY) return -1
    return b.localeCompare(a)
  })

  return keys.map((dateKey) => ({
    dateKey,
    dateLabel: formatDateGroupLabel(dateKey),
    orders: map[dateKey],
  }))
}

module.exports = {
  pad,
  UNKNOWN_DATE_KEY,
  toTimestamp,
  formatDateKey,
  formatDateTime,
  formatTime,
  formatDateGroupLabel,
  groupOrdersByDate,
}
