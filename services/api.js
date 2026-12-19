/**
 * services/api.js —— 统一数据服务层（门面）
 *
 * 设计要点：
 * 1. 页面只通过本文件暴露的方法读写数据，禁止直接调用 wx.cloud / Storage 或写死业务数据。
 * 2. 数据源由 services/config.js 的 CONFIG.PROVIDER 决定：
 *      'cloud' → cloudAdapter（微信云开发数据库 dishes / orders / categories，双机多人实时同步，默认）
 *      'mock'  → mockAdapter（本地 Storage，单机离线演示 / 无云环境回退）
 *    两个适配器方法签名一致，页面零改动即可一键切换。
 * 3. 本机偏好（当前点餐人、购物车、后厨解锁标记）始终保存在本地 Storage。
 * 4. 云开发错误对象只有 errMsg，这里统一翻译成可爱的中文提示；同时保留原始 errMsg / errCode 供控制台排查。
 */
const { CONFIG, ORDER_STATUS } = require('./config.js')
const { storage } = require('./storage.js')
const {
  STORAGE_KEYS,
  USERS,
  DEFAULT_DISH_IMAGE,
} = require('../mock/initData.js')

const adapter = CONFIG.PROVIDER === 'cloud'
  ? require('./cloudAdapter.js')
  : require('./mockAdapter.js')

/* ============================ 基础工具 ============================ */

const clone = (data) => JSON.parse(JSON.stringify(data))

const cartKey = (userId) => `${STORAGE_KEYS.CART_PREFIX}${userId || 'guest'}`

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 包装延迟：保持与旧 Mock 一致的异步节奏 */
function withDelay(fn) {
  return new Promise((resolve, reject) => {
    const run = () => {
      try {
        resolve(fn())
      } catch (err) {
        reject(err)
      }
    }
    if (CONFIG.MOCK_DELAY > 0) setTimeout(run, CONFIG.MOCK_DELAY)
    else run()
  })
}

/** 给翻译后的错误附上原始 errMsg / errCode / raw，页面 toast 用 message，控制台日志可看完整原因 */
function attachRawError(target, err) {
  if (err && typeof err === 'object') {
    if (err.errMsg !== undefined) target.errMsg = err.errMsg
    if (err.errCode !== undefined) target.errCode = err.errCode
    else if (err.code !== undefined) target.errCode = err.code
    if (err.uploadSkipped) target.uploadSkipped = true
  }
  target.raw = err
  return target
}

/** 把云开发 / 网络 / 业务错误翻译成用户看得懂的中文文案 */
function normalizeError(err) {
  if (!err) return new Error('操作失败，请稍后再试')
  // 云函数已返回可读的中文业务提示：保留 message 与 errMsg / errCode，不再被通用规则二次改写
  if (err instanceof Error && err.message && err.isBusinessError) {
    return attachRawError(new Error(err.message), err)
  }
  // 数据层已归一好的中文提示（如上传失败原因、菜品编辑校验）：保留原文与 errCode
  if (err instanceof Error && err.message && err.isUserFacingError) {
    return attachRawError(new Error(err.message), err)
  }

  // 同时纳入 errCode / code，避免 errMsg 文案里没带错误码时漏判
  const rawParts = []
  if (err && typeof err === 'object') {
    if (err.errCode !== undefined) rawParts.push(String(err.errCode))
    if (err.code !== undefined) rawParts.push(String(err.code))
  }
  rawParts.push(String(err.errMsg || err.message || err || ''))
  const raw = rawParts.join(' ')
  const lower = raw.toLowerCase()

  // 业务层自己抛出的中文提示（无 errMsg / errCode）原样保留
  if (err instanceof Error && err.message && !err.errMsg && err.errCode === undefined) return err

  if (/functionname parameter could not be found|function(?:\s+name)?\s*(?:is\s+)?not\s*(?:found|exists)|unknown function|函数不存在|-504002|-501005/.test(lower)) {
    return attachRawError(
      new Error('云函数 updateOrderStatus 未部署或不可用，请先在微信开发者工具上传并部署云函数'),
      err
    )
  }
  // -404011（invalid env / Environment not found / unknown callId）：环境 ID 错误或 AppID 未关联该环境
  if (/-404011|unknown callid|cloud function execution error|environment not found|-501000|invalid env|非法的\s*env/.test(lower)) {
    return attachRawError(
      new Error('云函数调用失败：请检查 CLOUD_ENV_ID 是否与云开发控制台环境 ID 完全一致、小程序已关联该环境，并已在该环境部署 updateOrderStatus'),
      err
    )
  }
  if (/permission|权限|-502003|not authorized/.test(lower)) {
    if (/uploadfile|storage|云存储/.test(lower)) {
      return attachRawError(new Error('云存储上传失败：没有上传权限，请检查云存储安全规则或存储权限配置'), err)
    }
    return attachRawError(new Error('没有操作权限，请检查云数据库安全规则'), err)
  }
  if (/collection.*not exist|not exist.*collection|-502005|collection not found|集合不存在/.test(lower)) {
    return attachRawError(
      new Error('云数据库集合不存在，请先在云开发控制台创建 dishes、orders 和 categories 集合'),
      err
    )
  }
  if (/invalid\s*env|env\s*not\s*(exist|found)|environment\s*not\s*(exist|found)|-501001|环境不可用|环境不存在/.test(lower)) {
    return attachRawError(new Error('云开发环境不可用，请检查 services/config.js 中的环境 ID'), err)
  }
  if (/timeout|超时|network|网络|fail.*request|request:fail/.test(lower)) {
    return attachRawError(new Error('网络开小差了，请稍后再试'), err)
  }
  if (err instanceof Error && err.message) return attachRawError(new Error(err.message), err)
  if (raw) return attachRawError(new Error(raw), err)
  return attachRawError(new Error('操作失败，请稍后再试'), err)
}

/** 统一调用适配器：保证同步异常也变成 rejected Promise，并翻译错误文案 */
function invoke(method, args) {
  try {
    return Promise.resolve(adapter[method].apply(adapter, args || [])).catch((err) => {
      throw normalizeError(err)
    })
  } catch (err) {
    return Promise.reject(normalizeError(err))
  }
}

/* ============================ 本机偏好 ============================ */

/** 若本机保存的点餐人已不在名单中（例如旧版「大厨」），回退到第一位 */
function ensureLocalUser() {
  const saved = storage.get(STORAGE_KEYS.CURRENT_USER)
  if (!saved || !USERS.some((user) => user.id === saved.id)) {
    storage.set(STORAGE_KEYS.CURRENT_USER, clone(USERS[0]))
  }
}

function getLocalUser() {
  const saved = storage.get(STORAGE_KEYS.CURRENT_USER)
  const user = USERS.find((item) => saved && item.id === saved.id)
  return clone(user || USERS[0])
}

/** 菜品被删除后，同步从本机各用户的购物车中清理掉 */
function removeDishFromCarts(dishId) {
  storage
    .keys()
    .filter((key) => key.indexOf(STORAGE_KEYS.CART_PREFIX) === 0)
    .forEach((key) => {
      const cart = storage.get(key, [])
      if (!Array.isArray(cart)) return
      const next = cart.filter((item) => item.dishId !== dishId)
      if (next.length !== cart.length) storage.set(key, next)
    })
}

/* ============================ 实时监听包装 ============================ */

const activeWatchHandles = new Set()

/** 跟踪所有由 API 层创建的监听句柄，确保页面卸载时可一次性关闭并清理轮询定时器 */
function trackWatchHandle(rawHandle) {
  let closed = false
  const tracked = {
    close() {
      if (closed) return
      closed = true
      activeWatchHandles.delete(tracked)
      if (rawHandle && typeof rawHandle.close === 'function') {
        try {
          rawHandle.close()
        } catch (err) {
          /* 关闭失败不阻断页面卸载 */
        }
      }
    },
  }
  activeWatchHandles.add(tracked)
  return tracked
}

function watchWithHandle(method, onChange, onError, onStatus) {
  try {
    const handle = adapter[method](onChange, onError, onStatus)
    if (handle && typeof handle.close === 'function') return trackWatchHandle(handle)
    return trackWatchHandle({ close() {} })
  } catch (err) {
    const normalized = normalizeError(err)
    if (typeof onStatus === 'function') {
      try {
        onStatus({ state: 'polling', reason: normalized.message || '' })
      } catch (e) {
        console.error('[watch onStatus]', e)
      }
    }
    if (typeof onError === 'function') onError(normalized)
    return trackWatchHandle({ close() {} })
  }
}

/* ============================ 对外 API ============================ */

module.exports = {
  PROVIDER: CONFIG.PROVIDER,
  ORDER_STATUS,
  DEFAULT_DISH_IMAGE,

  /**
   * 云开发初始化（由 app.js 调用）：
   * 校验 wx.cloud 与 CLOUD_ENV_ID，环境 ID 为空时监听层会自动降级为轻量轮询
   */
  initCloud() {
    if (CONFIG.PROVIDER !== 'cloud') return false
    if (typeof adapter.initCloud === 'function') return adapter.initCloud()
    return false
  },

  /** 初始化：Mock 模式下首次启动注入初始数据；并校正本机点餐人身份（幂等） */
  initMockData() {
    if (CONFIG.PROVIDER === 'mock') {
      adapter.seedIfNeeded()
    }
    ensureLocalUser()
  },

  /** 重置为初始数据（仅 Mock 模式可用，开发自检用） */
  resetMockData() {
    if (CONFIG.PROVIDER !== 'mock') {
      return Promise.reject(new Error('重置初始数据仅在本地 Mock 模式可用'))
    }
    return invoke('resetData', [])
  },

  // 分类（云端 categories 集合 / Mock Storage；页面只从这里读取，禁止写死分类）
  getCategories: () => invoke('getCategories', []),
  addCategory: (categoryData) => invoke('addCategory', [categoryData]),
  deleteCategory: (categoryId) => invoke('deleteCategory', [categoryId]),

  // 菜品
  getDishes: (categoryId) => invoke('getDishes', [categoryId]),
  addDish: (dishData) => invoke('addDish', [dishData]),
  // 编辑已有菜品：只允许修改 name / categoryId / desc / tag / inStock / image
  updateDish: (dishId, patch) => invoke('updateDish', [dishId, patch]),
  deleteDish: (dishId) =>
    invoke('deleteDish', [dishId]).then((removed) => {
      removeDishFromCarts(dishId)
      return removed
    }),
  toggleDishStock: (dishId, inStock) => invoke('toggleDishStock', [dishId, inStock]),

  // 订单
  getOrders: () => invoke('getOrders', []),
  createOrder: (orderData) => {
    const data = Object.assign({}, orderData || {})
    if (!data.userName) data.userName = getLocalUser().name
    return invoke('createOrder', [data])
  },
  updateOrderStatus: (orderId, status) => invoke('updateOrderStatus', [orderId, status]),
  // 删除历史订单（仅允许删除已完成订单，数据层会再次校验状态）
  deleteOrder: (orderId) => invoke('deleteOrder', [orderId]),
  // 清空全部已完成历史订单，返回 { removed }
  clearDoneOrders: () => invoke('clearDoneOrders', []),

  // 菜品图片上传（云开发：上传云存储返回 fileID；Mock：保存到本机）
  uploadDishImage: (tempFilePath) => invoke('uploadDishImage', [tempFilePath]),

  // 一键导入示例菜品（云开发：向 dishes 集合补齐示例菜；Mock：恢复初始菜单）
  seedInitialDishes: () => invoke('seedInitialDishes', []),

  // 实时监听（页面 onShow / onLoad 订阅，onHide / onUnload 务必 close）
  // onStatus 可选：{ state: 'syncing' | 'reconnecting' | 'polling', reason? }
  watchDishes: (onChange, onError, onStatus) => watchWithHandle('watchDishes', onChange, onError, onStatus),
  watchOrders: (onChange, onError, onStatus) => watchWithHandle('watchOrders', onChange, onError, onStatus),
  watchCategories: (onChange, onError, onStatus) =>
    watchWithHandle('watchCategories', onChange, onError, onStatus),

  // 页面 onHide / onUnload 统一清理：关闭全部活跃 watcher 及轮询 / 重试 / 去抖定时器（幂等）
  closeAllWatchers() {
    Array.from(activeWatchHandles).forEach((handle) => {
      try {
        handle.close()
      } catch (err) {
        /* ignore */
      }
    })
    activeWatchHandles.clear()
    if (adapter && typeof adapter.closeAllWatchers === 'function') {
      try {
        adapter.closeAllWatchers()
      } catch (err) {
        /* ignore */
      }
    }
  },

  // 用户身份（本机）
  getUsers: () => withDelay(() => clone(USERS)),
  getCurrentUser: () => withDelay(() => getLocalUser()),
  setCurrentUser: (userId) =>
    withDelay(() => {
      const user = USERS.find((item) => item.id === userId)
      if (!user) throw new Error('找不到这个身份哦')
      storage.set(STORAGE_KEYS.CURRENT_USER, clone(user))
      return clone(user)
    }),

  // 购物车（按用户分别保存在本机，仅存 dishId + count）
  getCart: (userId) =>
    withDelay(() => {
      const list = storage.get(cartKey(userId), [])
      return Array.isArray(list) ? clone(list) : []
    }),
  saveCart: (userId, items) =>
    withDelay(() => {
      const list = (Array.isArray(items) ? items : [])
        .map((item) => ({ dishId: item.dishId, count: Math.floor(Number(item.count) || 0) }))
        .filter((item) => item.dishId && item.count > 0)
      storage.set(cartKey(userId), list)
      return clone(list)
    }),
  clearCart: (userId) =>
    withDelay(() => {
      storage.remove(cartKey(userId))
      return []
    }),
}
