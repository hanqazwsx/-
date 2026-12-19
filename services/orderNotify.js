/**
 * services/orderNotify.js —— 「后厨做完」状态变化检测与防重复提醒
 *
 * 仅由点菜页 / 订单页（小可爱端）在拉取 orders 后调用，数据仍全部来自 services/api.js：
 *  - seenOrderStatusMap：记录每张订单上一次的 status，只识别 preparing → done
 *  - lastNotifiedDoneOrderIds：已提醒过的 done 订单 ID，切后台/重建页面后不重复弹窗
 *  - 首次见到的 done 历史订单只记录状态，不触发提醒
 *
 * 切出小程序后的提醒说明：
 *  本文件只能在页面处于前台/重新回到前台时补发提醒。若需小程序退到后台或关闭后
 *  仍收到微信「服务通知」：
 *   1. 在点菜成功 / 用户点击按钮时调用 wx.requestSubscribeMessage({ tmplIds: ['订单完成模板ID'] })
 *      获取用户订阅授权；
 *   2. 在爸妈后厨把订单 update 为 done 时，由云函数（或云函数触发的数据库触发器）
 *      通过 cloud.openapi.subscribeMessage.send 向小可爱的 openid 发送模板消息；
 *   3. 需在微信公众平台「订阅消息」中选用或申请可用模板并通过审核；
 *      个人主体小程序可选类目和模板较少，部分模板可能不开放或审核不通过，上线前需确认。
 */
const { storage } = require('./storage.js')
const { ORDER_STATUS } = require('./config.js')

const STORAGE_KEYS = {
  SEEN_STATUS: 'order_seen_status_map',
  NOTIFIED_DONE: 'order_last_notified_done_ids',
}

const MAX_NOTIFIED_IDS = 200

let seenOrderStatusMap = {}
let lastNotifiedDoneOrderIds = []
let loaded = false

function normalizeStatus(status) {
  return status === ORDER_STATUS.DONE ? ORDER_STATUS.DONE : ORDER_STATUS.PREPARING
}

function loadState() {
  if (loaded) return
  loaded = true

  const savedSeen = storage.get(STORAGE_KEYS.SEEN_STATUS, null)
  if (savedSeen && typeof savedSeen === 'object' && !Array.isArray(savedSeen)) {
    const map = {}
    Object.keys(savedSeen).forEach((id) => {
      const status = savedSeen[id]
      if (status === ORDER_STATUS.DONE || status === ORDER_STATUS.PREPARING) {
        map[id] = status
      }
    })
    seenOrderStatusMap = map
  }

  const savedNotified = storage.get(STORAGE_KEYS.NOTIFIED_DONE, null)
  if (Array.isArray(savedNotified)) {
    lastNotifiedDoneOrderIds = savedNotified.filter((id) => typeof id === 'string' && id)
  }
}

function persist() {
  storage.set(STORAGE_KEYS.SEEN_STATUS, Object.assign({}, seenOrderStatusMap))
  storage.set(
    STORAGE_KEYS.NOTIFIED_DONE,
    lastNotifiedDoneOrderIds.slice(-MAX_NOTIFIED_IDS)
  )
}

function isNotified(orderId) {
  return lastNotifiedDoneOrderIds.indexOf(orderId) !== -1
}

/**
 * 传入最新订单列表，返回本次「从 preparing 变为 done」且尚未提醒过的订单数组。
 * 命中后会立即记录到 lastNotifiedDoneOrderIds 并落本地缓存，避免双页重复提醒。
 */
function detectNewlyDoneOrders(orders) {
  loadState()
  const list = Array.isArray(orders) ? orders : []
  const newlyDone = []
  let changed = false

  // 先基于上一次记录的状态判断，再统一写入本次状态
  list.forEach((order) => {
    if (!order || order.id == null) return
    const id = String(order.id)
    const nextStatus = normalizeStatus(order.status)
    const prevStatus = seenOrderStatusMap[id]
    if (
      prevStatus === ORDER_STATUS.PREPARING &&
      nextStatus === ORDER_STATUS.DONE &&
      !isNotified(id)
    ) {
      newlyDone.push(order)
    }
  })

  list.forEach((order) => {
    if (!order || order.id == null) return
    const id = String(order.id)
    const nextStatus = normalizeStatus(order.status)
    if (seenOrderStatusMap[id] !== nextStatus) {
      seenOrderStatusMap[id] = nextStatus
      changed = true
    }
  })

  if (newlyDone.length) {
    newlyDone.forEach((order) => {
      const id = String(order.id)
      if (!isNotified(id)) lastNotifiedDoneOrderIds.push(id)
    })
    if (lastNotifiedDoneOrderIds.length > MAX_NOTIFIED_IDS) {
      lastNotifiedDoneOrderIds = lastNotifiedDoneOrderIds.slice(-MAX_NOTIFIED_IDS)
    }
    changed = true
  }

  if (changed) persist()
  return newlyDone
}

/** 生成订单摘要，如「番茄炒蛋 ×1、可乐鸡翅 ×2」 */
function formatOrderSummary(order) {
  const items = order && Array.isArray(order.items) ? order.items : []
  if (!items.length) return ''
  return items
    .map((item) => `${(item && item.name) || '美味'} ×${Math.floor(Number(item && item.count) || 0)}`)
    .join('、')
}

/** 归一化弹窗 / 横幅展示所需的订单摘要对象 */
function summarizeOrder(order) {
  const items = order && Array.isArray(order.items) ? order.items : []
  let totalCount = 0
  const safeItems = items.map((item) => {
    const count = Math.floor(Number(item && item.count) || 0)
    totalCount += count
    return {
      dishId: (item && item.dishId) || '',
      name: (item && item.name) || '美味',
      count,
    }
  })
  return {
    id: order && order.id != null ? String(order.id) : '',
    items: safeItems,
    totalCount,
    summary: formatOrderSummary({ items: safeItems }),
  }
}

/**
 * 订单被删除后同步清理去重集合：
 *  - 从 seenOrderStatusMap 移除，避免残留旧状态；
 *  - 记入 lastNotifiedDoneOrderIds，防止删除/重连后同一 ID 再次触发做完弹窗。
 */
function forgetOrders(orderIds) {
  loadState()
  const ids = (Array.isArray(orderIds) ? orderIds : [orderIds])
    .filter((id) => id != null && String(id))
    .map((id) => String(id))
  if (!ids.length) return

  let changed = false
  ids.forEach((id) => {
    if (Object.prototype.hasOwnProperty.call(seenOrderStatusMap, id)) {
      delete seenOrderStatusMap[id]
      changed = true
    }
    if (!isNotified(id)) {
      lastNotifiedDoneOrderIds.push(id)
      changed = true
    }
  })

  if (changed) {
    if (lastNotifiedDoneOrderIds.length > MAX_NOTIFIED_IDS) {
      lastNotifiedDoneOrderIds = lastNotifiedDoneOrderIds.slice(-MAX_NOTIFIED_IDS)
    }
    persist()
  }
}

/** 仅供测试使用：清空内存状态，下次调用重新读取本地缓存 */
function _resetForTest() {
  loaded = false
  seenOrderStatusMap = {}
  lastNotifiedDoneOrderIds = []
}

module.exports = {
  detectNewlyDoneOrders,
  formatOrderSummary,
  summarizeOrder,
  forgetOrders,
  STORAGE_KEYS,
  _resetForTest,
}
