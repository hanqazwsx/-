/**
 * services/cloudAdapter.js —— 微信云开发数据库适配器（双机 / 多人实时同步）
 *
 * 集合：dishes（菜品与库存）、orders（订单）、categories（菜品分类）
 * - 对外统一把云数据库的 _id 归一化为 id，页面无需感知
 * - createTime 统一存毫秒数字（与 cloud/seed/dishes.json 保持一致，便于排序与导入）
 * - watchDishes / watchOrders / watchCategories：基于 collection.watch() 实时推送，
 *   onChange 仅作为「有变更」信号，去抖后由页面重新拉取全量数据，保证排序与分页一致
 */
const { CONFIG, ORDER_STATUS } = require('./config.js')
const {
  INIT_CATEGORIES,
  INIT_DISHES,
  DEFAULT_DISH_IMAGE,
  DEFAULT_CATEGORY_ICON,
  USERS,
} = require('../mock/initData.js')
const { toTimestamp, formatDateKey } = require('../utils/format.js')

const DISHES = CONFIG.COLLECTIONS.DISHES
const ORDERS = CONFIG.COLLECTIONS.ORDERS
const CATEGORIES = CONFIG.COLLECTIONS.CATEGORIES

let _db = null
let _cloudReady = false
let _cloudEnv = ''
let _cloudInitError = ''
let _initSignature = null
// 最近一次从云端 orders 集合拉到的 _id 集合；用于拦截本地 Mock / 已失效的订单 ID
let _knownOrderIds = null

const MOCK_ORDER_ID_RE = /^order_\d+_\d+$/
const MOCK_DISH_ID_RE = /^dish_\d+_\d+$/

/** 规范化环境 ID：去首尾空格/引号；占位符或中文说明视作未填写（返回空串） */
function normalizeCloudEnv(value) {
  let env = String(value == null ? '' : value).trim()
  if (
    env.length >= 2 &&
    ((env[0] === '"' && env[env.length - 1] === '"') ||
      (env[0] === "'" && env[env.length - 1] === "'"))
  ) {
    env = env.slice(1, -1).trim()
  }
  if (!env) return ''
  // 云开发环境 ID 形如 cloud1-xxxxxxxx / prod-abc123，只包含字母、数字、连字符
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(env)) return ''
  return env
}

/** 由 app.js 经 services/api.js 调用：统一校验 wx.cloud 并初始化云环境 */
function initCloud() {
  const rawEnv = String(CONFIG.CLOUD_ENV_ID == null ? '' : CONFIG.CLOUD_ENV_ID).trim()
  const env = normalizeCloudEnv(CONFIG.CLOUD_ENV_ID)
  const signature = `cloud|${env}`
  // 相同配置且已就绪时不重复 init，避免冲掉正在使用的数据库实例
  if (_cloudReady && _initSignature === signature) return true

  _db = null
  _cloudReady = false
  _cloudInitError = ''
  _cloudEnv = env
  _initSignature = signature

  if (rawEnv && !env) {
    console.warn('[cloud] CLOUD_ENV_ID 格式不正确，已按未配置处理（跳过 watch，自动使用轻量轮询同步）')
  }

  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.init !== 'function') {
    _cloudInitError = '当前环境不支持云开发，请升级微信基础库'
    console.error('[cloud]', _cloudInitError)
    return false
  }
  try {
    const options = { traceUser: true }
    if (env) options.env = env
    wx.cloud.init(options)
    _cloudReady = true
    if (!env) {
      // 未配置环境 ID 时不强行创建 watch（易触发 -402002 / empty addr），直接走轻量轮询
      if (!rawEnv) {
        console.warn('[cloud] CLOUD_ENV_ID 为空：跳过实时监听，已自动使用轻量轮询同步；后厨云函数 updateOrderStatus 需填写环境 ID 后才能调用')
      }
    } else {
      console.log('[cloud] 云环境已初始化并启用实时监听：', env)
    }
    return true
  } catch (err) {
    _cloudInitError = (err && err.message) || '云开发初始化失败'
    console.error('[cloud] init failed', err)
    return false
  }
}

/**
 * 兜底初始化：页面/数据层在 app.onLaunch 之后才调用时，
 * 若尚未 initCloud 或配置的环境 ID 已变化，这里补做一次
 */
function ensureCloudReady() {
  const signature = `cloud|${normalizeCloudEnv(CONFIG.CLOUD_ENV_ID)}`
  if (_initSignature !== signature) initCloud()
  return _cloudReady
}

/** 建 watch 前的硬校验：wx.cloud 可用、已初始化、env 非空 */
function getWatchPrecondition() {
  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.database !== 'function') {
    return { ok: false, reason: 'wx.cloud unavailable' }
  }
  ensureCloudReady()
  if (!_cloudReady) {
    return { ok: false, reason: _cloudInitError || 'wx.cloud not initialized' }
  }
  if (!_cloudEnv) {
    return { ok: false, reason: 'env empty' }
  }
  return { ok: true, env: _cloudEnv }
}

function getDb() {
  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.database !== 'function') {
    throw new Error('当前环境不支持云开发，请升级微信基础库')
  }
  ensureCloudReady()
  if (!_cloudReady) {
    throw new Error(_cloudInitError || '云开发初始化失败，请检查 services/config.js 中的环境 ID')
  }
  if (!_db) _db = _cloudEnv ? wx.cloud.database({ env: _cloudEnv }) : wx.cloud.database()
  return _db
}

/* ============================ 后厨写操作云函数 ============================ */

const ADMIN_FUNCTION_NAME = CONFIG.CLOUD_ADMIN_FUNCTION || 'updateOrderStatus'

function toDocId(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && isFinite(value)) return String(value)
  return ''
}

function codeError(message, errCode) {
  const err = new Error(message)
  err.errCode = errCode
  err.errMsg = message
  return err
}

/** 校验订单 ID 来自云端 orders 集合（页面传入的 id 即云端 _id），避免把本地数据送进云函数 */
function normalizeCloudOrderId(orderId, emptyMessage) {
  const id = toDocId(orderId)
  if (!id) throw codeError(emptyMessage || '订单不存在', 'ORDER_NOT_FOUND')
  if (MOCK_ORDER_ID_RE.test(id)) {
    throw codeError('这条订单不是云端订单（像是本地演示数据），请刷新订单列表后再试', 'NOT_CLOUD_ORDER')
  }
  if (_knownOrderIds && !_knownOrderIds.has(id)) {
    throw codeError('这条订单不在当前云端订单列表中（可能已被删除或不是云端记录），请刷新后再试', 'NOT_CLOUD_ORDER')
  }
  return id
}

function normalizeCloudDishId(dishId) {
  const id = toDocId(dishId)
  if (!id) throw codeError('菜品不存在或已被删除', 'DISH_NOT_FOUND')
  if (MOCK_DISH_ID_RE.test(id)) {
    throw codeError('这道菜不是云端菜品（像是本地演示数据），请刷新菜单后再试', 'NOT_CLOUD_DISH')
  }
  return id
}

/**
 * 调用云函数 updateOrderStatus（服务端权限）执行后厨写操作
 * 无论 callFunction 自身失败还是云函数返回业务失败，都完整打印 errMsg / errCode / raw
 */
async function callAdminFunction(action, payload) {
  const functionName = ADMIN_FUNCTION_NAME
  const logContext = Object.assign({ functionName, action }, payload || {})

  if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
    const err = new Error('当前环境不支持云函数，请升级微信基础库')
    err.errCode = 'CLOUD_FUNCTION_UNAVAILABLE'
    err.errMsg = err.message
    console.error(`[${action}] 调用云函数失败：当前环境不支持云函数`, {
      errMsg: err.errMsg,
      errCode: err.errCode,
      raw: err,
    })
    throw err
  }

  ensureCloudReady()
  if (!_cloudReady) {
    const err = new Error(_cloudInitError || '云开发初始化失败，请检查 services/config.js 中的环境 ID')
    err.errCode = 'CLOUD_NOT_READY'
    err.errMsg = err.message
    console.error(`[${action}] 调用云函数失败：云开发未就绪`, {
      errMsg: err.errMsg,
      errCode: err.errCode,
      CLOUD_ENV_ID: CONFIG.CLOUD_ENV_ID,
      raw: err,
    })
    throw err
  }

  // 云函数必须显式指定环境：env 为空时继续调用容易触发 -404011（invalid env / Environment not found）
  if (!_cloudEnv) {
    const rawEnv = String(CONFIG.CLOUD_ENV_ID == null ? '' : CONFIG.CLOUD_ENV_ID).trim()
    const reason = rawEnv
      ? 'CLOUD_ENV_ID 格式不正确（应填云开发控制台的环境 ID，形如 cloud1-xxxxxxxx，不要填环境名称）'
      : '尚未填写 CLOUD_ENV_ID'
    const err = new Error(`云函数 ${functionName} 无法调用：${reason}。请先在 services/config.js 配置云环境 ID，并在该环境部署云函数`)
    err.errCode = 'CLOUD_ENV_EMPTY'
    err.errMsg = err.message
    console.error(`[${action}] 云函数调用前检查失败`, {
      errMsg: err.errMsg,
      errCode: err.errCode,
      CLOUD_ENV_ID: rawEnv,
    })
    throw err
  }

  const options = {
    name: functionName,
    data: Object.assign({ action }, payload || {}),
    config: { env: _cloudEnv },
  }

  let res = null
  try {
    res = await wx.cloud.callFunction(options)
  } catch (err) {
    console.error(`[${action}] 云函数调用失败`, Object.assign({}, logContext, {
      requestId: err && err.requestId,
      errMsg: err && err.errMsg,
      errCode: err && err.errCode,
      message: err && err.message,
      raw: err,
    }))
    throw err
  }

  let result = res && res.result
  if (typeof result === 'string') {
    try {
      result = JSON.parse(result)
    } catch (e) {
      // 保留原始字符串，交由下面统一报错
    }
  }
  if (!result || typeof result !== 'object') {
    const err = new Error('云函数返回结果异常，请稍后再试')
    err.errCode = 'FUNCTION_RESULT_INVALID'
    err.errMsg = `callFunction:${functionName}:fail invalid result`
    console.error(`[${action}] 云函数返回结果异常`, Object.assign({}, logContext, {
      requestId: res && res.requestId,
      errMsg: err.errMsg,
      errCode: err.errCode,
      result,
    }))
    throw err
  }
  if (!result.ok) {
    const message = result.errMsg || result.message || '操作失败，请稍后再试'
    const err = new Error(message)
    err.errMsg = message
    err.errCode = result.errCode !== undefined ? result.errCode : 'FUNCTION_ERROR'
    err.isBusinessError = true
    err.rawResult = result
    console.error(`[${action}] 云函数返回失败`, Object.assign({}, logContext, {
      requestId: res && res.requestId,
      errMsg: message,
      errCode: err.errCode,
      rawErrMsg: result.rawErrMsg,
      result,
    }))
    throw err
  }
  return result.data
}

/* ============================ 数据归一化 ============================ */

function normalizeCategory(doc) {
  return {
    id: doc._id,
    name: doc.name || '',
    icon: doc.icon || DEFAULT_CATEGORY_ICON,
    createTime: toTimestamp(doc.createTime),
  }
}

function normalizeDish(doc) {
  return {
    id: doc._id,
    name: doc.name || '',
    categoryId: doc.categoryId || '',
    image: doc.image || DEFAULT_DISH_IMAGE,
    desc: doc.desc || '',
    tag: doc.tag || '',
    inStock: doc.inStock !== false,
    createTime: toTimestamp(doc.createTime),
  }
}

function normalizeOrder(doc) {
  const items = Array.isArray(doc.items)
    ? doc.items.map((item) => ({
        dishId: item.dishId,
        name: item.name || '',
        count: Math.floor(Number(item.count) || 0),
      }))
    : []
  const createTime = toTimestamp(doc.createTime)
  // 兼容旧订单没有 dateKey 的情况：按 createTime 推导本地日期键
  const dateKey = formatDateKey(doc.dateKey) || formatDateKey(createTime)
  return {
    id: doc._id,
    userName: doc.userName || '',
    items,
    remark: doc.remark || '',
    status: doc.status === ORDER_STATUS.DONE ? ORDER_STATUS.DONE : ORDER_STATUS.PREPARING,
    createTime,
    dateKey,
  }
}

/* ============================ 分页拉取全量 ============================ */

async function fetchAll(collectionName, options = {}) {
  const db = getDb()
  const pageSize = CONFIG.PAGE_SIZE
  const max = CONFIG.MAX_FETCH
  const all = []

  while (all.length < max) {
    let query = db.collection(collectionName)
    if (options.where) query = query.where(options.where)
    if (options.orderBy) query = query.orderBy(options.orderBy.field, options.orderBy.direction || 'asc')
    const res = await query.skip(all.length).limit(pageSize).get()
    const batch = (res && res.data) || []
    all.push.apply(all, batch)
    if (batch.length < pageSize) break
  }
  return all
}

function unwrapDoc(res) {
  if (!res) return null
  if (Array.isArray(res.data)) return res.data[0] || null
  return res.data || null
}

async function getDishDoc(dishId) {
  try {
    const res = await getDb().collection(DISHES).doc(dishId).get()
    return unwrapDoc(res)
  } catch (err) {
    return null
  }
}

/* ============================ 实时监听（带轮询降级） ============================ */

function getErrorText(err) {
  if (!err) return ''
  if (typeof err === 'string') return err
  const parts = []
  if (err.errCode !== undefined) parts.push(String(err.errCode))
  if (err.code !== undefined) parts.push(String(err.code))
  if (err.errMsg) parts.push(String(err.errMsg))
  if (err.message) parts.push(String(err.message))
  try {
    parts.push(JSON.stringify(err))
  } catch (e) {
    /* ignore */
  }
  return parts.join(' ')
}

/** -402002 / empty addr 等表示实时监听能力不可用，不能无休止重连 */
function isWatchUnsupportedError(err) {
  const text = getErrorText(err)
  const lower = text.toLowerCase()
  return (
    text.indexOf('-402002') !== -1 ||
    lower.indexOf('empty addr') !== -1 ||
    lower.indexOf('realtime listener init watch fail') !== -1 ||
    lower.indexOf('init watch fail') !== -1
  )
}

function watchCollection(collectionName, onChange, onError, onStatus) {
  const maxRetry = typeof CONFIG.WATCH_MAX_RETRY === 'number' ? CONFIG.WATCH_MAX_RETRY : 5
  const pollInterval = CONFIG.WATCH_POLL_INTERVAL || 4000

  let closed = false
  let mode = 'idle' // 'idle' | 'watch' | 'polling'
  let watcher = null
  let debounceTimer = null
  let retryTimer = null
  let pollTimer = null
  let retryCount = 0
  let unsupportedLogged = false
  let errorLogged = false

  const emitStatus = (state, extra) => {
    if (closed || typeof onStatus !== 'function') return
    try {
      onStatus(Object.assign({ state }, extra || {}))
    } catch (err) {
      console.error('[watch onStatus]', err)
    }
  }

  const fireChange = () => {
    if (closed || typeof onChange !== 'function') return
    try {
      onChange()
    } catch (err) {
      console.error('[watch onChange]', err)
    }
  }

  const emitChange = () => {
    if (closed) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (!closed) fireChange()
    }, CONFIG.WATCH_DEBOUNCE)
  }

  const safeCloseWatcher = () => {
    if (!watcher) return
    const target = watcher
    watcher = null
    try {
      const result = target.close()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch (err) {
      /* 监听已处于失败态时 close 可能抛错，忽略即可 */
    }
  }

  const startPolling = (reason) => {
    if (closed) return
    if (mode === 'polling' && pollTimer) return
    mode = 'polling'
    safeCloseWatcher()
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (pollTimer) clearInterval(pollTimer)
    emitStatus('polling', { reason: reason || '' })
    pollTimer = setInterval(() => {
      if (closed || mode !== 'polling') return
      fireChange()
    }, pollInterval)
  }

  const handleWatchError = (err) => {
    if (closed) return
    // 1) 实时监听能力不可用：立即停止重连，降级为轮询（只提示一次日志，不刷屏）
    if (isWatchUnsupportedError(err)) {
      if (!unsupportedLogged) {
        unsupportedLogged = true
        console.warn(`[watch:${collectionName}] 实时监听不可用，已降级为轻量轮询同步`)
      }
      startPolling('watch-unsupported')
      return
    }
    if (mode === 'polling') return
    if (!errorLogged) {
      errorLogged = true
      console.warn(`[watch:${collectionName}]`, err)
    }
    if (typeof onError === 'function') {
      try {
        onError(err)
      } catch (e) {
        console.error('[watch onError]', e)
      }
    }
    safeCloseWatcher()
    // 2) 其他错误有限重试，重试耗尽后同样降级为轮询
    retryCount += 1
    if (retryCount > maxRetry) {
      startPolling('retry-exhausted')
      return
    }
    emitStatus('reconnecting', { retryCount })
    const wait = Math.min(1000 * Math.pow(2, retryCount - 1), 15000)
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!closed) startWatch()
    }, wait)
  }

  const startWatch = () => {
    if (closed || mode === 'polling') return
    const pre = getWatchPrecondition()
    if (!pre.ok) {
      startPolling(pre.reason)
      return
    }
    safeCloseWatcher()
    mode = 'watch'
    let created = null
    try {
      created = getDb().collection(collectionName).watch({
        onChange: (snapshot) => {
          if (closed) return
          retryCount = 0
          errorLogged = false
          emitStatus('syncing')
          // 初始快照由页面自己的首次全量拉取负责，这里只响应后续增量变更
          if (snapshot && snapshot.type === 'init') return
          emitChange()
        },
        onError: (err) => handleWatchError(err),
      })
    } catch (err) {
      handleWatchError(err)
      return
    }
    // 兜底：watch() 创建期间若已同步触发错误并降级，立即关闭刚返回的实例
    if (closed || mode === 'polling') {
      if (created) {
        try {
          const result = created.close()
          if (result && typeof result.catch === 'function') result.catch(() => {})
        } catch (e) {
          /* ignore */
        }
      }
      return
    }
    watcher = created
  }

  startWatch()

  return {
    close() {
      if (closed) return
      closed = true
      mode = 'idle'
      if (debounceTimer) clearTimeout(debounceTimer)
      if (retryTimer) clearTimeout(retryTimer)
      if (pollTimer) clearInterval(pollTimer)
      debounceTimer = null
      retryTimer = null
      pollTimer = null
      safeCloseWatcher()
    },
  }
}

/* ============================ Adapter 实现 ============================ */

const cloudAdapter = {
  // 云环境初始化（供 app.js 经 api 调用）
  initCloud,

  // ---------- 分类 ----------
  async getCategories() {
    let docs = await fetchAll(CATEGORIES)
    if (!docs.length) {
      // 首次使用 / 新建 categories 集合：写入默认分类种子（固定 _id 与初始菜品 categoryId 对齐）
      const db = getDb()
      const seedBase = Date.now()
      const seeds = INIT_CATEGORIES.map((cat, index) => ({
        _id: cat.id,
        name: cat.name,
        icon: cat.icon || DEFAULT_CATEGORY_ICON,
        createTime: seedBase + index,
      }))
      for (let i = 0; i < seeds.length; i += 1) {
        const seed = seeds[i]
        await db.collection(CATEGORIES).doc(seed._id).set({
          data: {
            name: seed.name,
            icon: seed.icon,
            createTime: seed.createTime,
          },
        })
      }
      docs = seeds
    }
    return docs
      .map(normalizeCategory)
      .sort((a, b) => a.createTime - b.createTime)
  },

  async addCategory(categoryData) {
    const data = categoryData || {}
    const name = String(data.name == null ? '' : data.name).trim()
    if (!name) throw new Error('请输入分类名称')
    if (name.length > 10) throw new Error('分类名称最多 10 个字哦')

    const categories = await this.getCategories()
    if (categories.some((cat) => String(cat.name).toLowerCase() === name.toLowerCase())) {
      throw new Error('这个分类已经有啦～')
    }

    const id = `cat_${Date.now()}_${Math.floor(Math.random() * 1000)}`
    const doc = {
      name,
      icon: String(data.icon || '').trim() || DEFAULT_CATEGORY_ICON,
      createTime: Date.now(),
    }
    const db = getDb()
    try {
      await db.collection(CATEGORIES).doc(id).set({ data: doc })
    } catch (err) {
      console.error('[addCategory] 云数据库写入失败', err)
      throw err
    }

    // 写入后回读校验，避免权限规则导致“假成功”
    let latest = null
    try {
      const verifyRes = await db.collection(CATEGORIES).doc(id).get()
      latest = unwrapDoc(verifyRes)
    } catch (err) {
      console.error('[addCategory] 写入后校验读取失败', err)
      throw new Error('分类保存失败，请检查网络后重试')
    }
    if (!latest || latest.name !== name) {
      console.warn('[addCategory] 分类未落库', { id, latest })
      throw new Error('分类没有保存成功，请检查云数据库 categories 集合写入权限')
    }
    return normalizeCategory(Object.assign({ _id: id }, latest))
  },

  async deleteCategory(categoryId) {
    const id = String(categoryId == null ? '' : categoryId).trim()
    if (!id) throw new Error('分类不存在或已被删除')

    const db = getDb()
    let doc = null
    try {
      const res = await db.collection(CATEGORIES).doc(id).get()
      doc = unwrapDoc(res)
    } catch (err) {
      const text = getErrorText(err).toLowerCase()
      if (
        text.indexOf('not exist') !== -1 ||
        text.indexOf('does not exist') !== -1 ||
        text.indexOf('不存在') !== -1
      ) {
        throw new Error('分类不存在或已被删除')
      }
      console.error('[deleteCategory] 读取分类失败', err)
      throw err
    }
    if (!doc) throw new Error('分类不存在或已被删除')

    const categories = await this.getCategories()
    if (categories.length <= 1) throw new Error('至少保留一个分类哦～')
    const dishes = await fetchAll(DISHES, { where: { categoryId: id } })
    if (dishes.length) {
      throw new Error(`该分类下还有 ${dishes.length} 道菜品，请先移动或删除菜品后再删除分类`)
    }

    let removeRes = null
    try {
      removeRes = await db.collection(CATEGORIES).doc(id).remove()
    } catch (err) {
      console.error('[deleteCategory] 云数据库删除失败', err)
      throw err
    }
    const removedCount =
      removeRes && removeRes.stats && typeof removeRes.stats.removed === 'number'
        ? removeRes.stats.removed
        : -1
    if (removedCount === 0) {
      throw new Error('分类没有删除成功，请检查云数据库 categories 集合写入权限')
    }
    return normalizeCategory(Object.assign({ _id: id }, doc))
  },

  // ---------- 菜品 ----------
  async getDishes(categoryId) {
    const docs = await fetchAll(DISHES, {
      where: categoryId ? { categoryId } : null,
      orderBy: { field: 'createTime', direction: 'asc' },
    })
    return docs.map(normalizeDish).sort((a, b) => a.createTime - b.createTime)
  },

  async addDish(dishData) {
    const data = dishData || {}
    const name = String(data.name || '').trim()
    if (!name) throw new Error('请输入菜品名称')

    const categoryId = String(data.categoryId == null ? '' : data.categoryId).trim()
    if (!categoryId) throw new Error('请选择所属分类')
    const categories = await this.getCategories()
    if (!categories.some((cat) => cat.id === categoryId)) {
      throw new Error('请选择所属分类')
    }

    const doc = {
      name,
      categoryId,
      image: data.image || DEFAULT_DISH_IMAGE,
      desc: String(data.desc || '').trim(),
      tag: String(data.tag || '').trim(),
      inStock: true, // 新增菜品默认有库存
      createTime: Date.now(),
    }
    const res = await getDb().collection(DISHES).add({ data: doc })
    return normalizeDish(Object.assign({ _id: res._id }, doc))
  },

  async deleteDish(dishId) {
    // 通过云函数（服务端权限）删除菜品，避免被「仅创建者可修改」权限拦截
    const id = normalizeCloudDishId(dishId)
    const raw = await callAdminFunction('deleteDish', { dishId: id })
    if (!raw) {
      const err = codeError('菜品不存在或已被删除', 'DISH_NOT_FOUND')
      console.error('[deleteDish] 云函数未返回被删除菜品', { dishId: id, raw })
      throw err
    }
    return normalizeDish(raw)
  },

  async toggleDishStock(dishId, inStock) {
    const existing = await getDishDoc(dishId)
    if (!existing) throw new Error('菜品不存在或已被删除')
    const current = normalizeDish(existing)
    const next = typeof inStock === 'boolean' ? inStock : !current.inStock
    await getDb().collection(DISHES).doc(dishId).update({ data: { inStock: next } })
    return Object.assign({}, current, { inStock: next })
  },

  // ---------- 订单 ----------
  async getOrders() {
    const docs = await fetchAll(ORDERS, {
      orderBy: { field: 'createTime', direction: 'desc' },
    })
    _knownOrderIds = new Set(docs.map((doc) => toDocId(doc && doc._id)).filter(Boolean))
    return docs.map(normalizeOrder).sort((a, b) => b.createTime - a.createTime)
  },

  async createOrder(orderData) {
    const data = orderData || {}
    const rawItems = Array.isArray(data.items) ? data.items : []
    const dishes = await this.getDishes()
    const dishMap = {}
    dishes.forEach((dish) => {
      dishMap[dish.id] = dish
    })

    // 下单前按云端最新菜品数据重新校验：是否下架、是否售罄，名称以最新数据为准
    const items = []
    rawItems.forEach((raw) => {
      const count = Math.floor(Number(raw && raw.count) || 0)
      if (count <= 0) return
      const dish = dishMap[raw.dishId]
      if (!dish) throw new Error(`「${(raw && raw.name) || '这道菜'}」已下架啦，请重新选择`)
      if (!dish.inStock) throw new Error(`「${dish.name}」卖光啦~`)
      const exist = items.find((item) => item.dishId === dish.id)
      if (exist) exist.count += count
      else items.push({ dishId: dish.id, name: dish.name, count })
    })

    if (!items.length) throw new Error('购物车还是空的哦~')

    const createTime = Date.now()
    const doc = {
      userName: String(data.userName || '').trim() || USERS[0].name,
      items,
      remark: String(data.remark || '').trim(),
      status: ORDER_STATUS.PREPARING,
      createTime,
      dateKey: formatDateKey(createTime),
    }
    const res = await getDb().collection(ORDERS).add({ data: doc })
    const newId = toDocId(res && res._id)
    if (_knownOrderIds && newId) _knownOrderIds.add(newId)
    return normalizeOrder(Object.assign({ _id: res._id }, doc))
  },

  /**
   * 更新订单状态：改由云函数 updateOrderStatus 以服务端权限更新并回读校验
   * （客户端直接 doc(id).update() 会被「仅创建者可修改」的 orders 权限拦截）
   */
  async updateOrderStatus(orderId, status) {
    const validStatus = Object.keys(ORDER_STATUS).map((key) => ORDER_STATUS[key])
    if (validStatus.indexOf(status) === -1) throw new Error('订单状态不正确')

    // 云数据库主键是 _id，页面传入的是 normalizeOrder 归一化后的 id（即 _id 字符串）
    const id = normalizeCloudOrderId(orderId)

    const raw = await callAdminFunction('updateOrderStatus', { orderId: id, status })
    if (!raw || raw.status !== status) {
      const err = new Error('订单状态没有保存成功，请稍后重试')
      err.errCode = 'STATUS_NOT_PERSISTED'
      err.errMsg = err.message
      console.error('[updateOrderStatus] 云函数返回状态与预期不一致', {
        orderId: id,
        expected: status,
        actual: raw && raw.status,
        raw,
      })
      throw err
    }
    return normalizeOrder(Object.assign({}, raw, { _id: raw._id || id }))
  },

  // 删除单张「已完成」历史订单（准备中的订单不允许删除；走云函数服务端权限）
  async deleteOrder(orderId) {
    const id = normalizeCloudOrderId(orderId, '订单不存在或已被删除')
    const raw = await callAdminFunction('deleteOrder', { orderId: id })
    if (!raw) {
      const err = codeError('订单不存在或已被删除', 'ORDER_NOT_FOUND')
      console.error('[deleteOrder] 云函数未返回被删除订单', { orderId: id, raw })
      throw err
    }
    if (_knownOrderIds) _knownOrderIds.delete(id)
    return normalizeOrder(Object.assign({}, raw, { _id: raw._id || id }))
  },

  // 清空全部「已完成」历史订单，返回 { removed: 删除数量 }（走云函数服务端权限）
  async clearDoneOrders() {
    const data = await callAdminFunction('clearDoneOrders', {})
    _knownOrderIds = null
    const removed = data && typeof data.removed === 'number' ? data.removed : Number(data && data.removed) || 0
    return { removed }
  },

  // ---------- 菜品图片上传到云存储 ----------
  async uploadDishImage(tempFilePath) {
    if (!tempFilePath) throw new Error('没有选择图片')
    if (typeof wx === 'undefined' || !wx.cloud || typeof wx.cloud.uploadFile !== 'function') {
      const err = new Error('当前环境不支持云开发，请升级微信基础库')
      err.errCode = 'CLOUD_UNAVAILABLE'
      err.errMsg = err.message
      console.error('[uploadDishImage] 当前环境不支持云开发', {
        errMsg: err.errMsg,
        errCode: err.errCode,
        raw: err,
      })
      throw err
    }
    ensureCloudReady()
    if (!_cloudReady) {
      const err = new Error(_cloudInitError || '云开发初始化失败，请检查 services/config.js 中的环境 ID')
      err.errCode = 'CLOUD_NOT_READY'
      err.errMsg = err.message
      console.error('[uploadDishImage] 云开发未就绪', {
        errMsg: err.errMsg,
        errCode: err.errCode,
        CLOUD_ENV_ID: CONFIG.CLOUD_ENV_ID,
        raw: err,
      })
      throw err
    }
    // CLOUD_ENV_ID 为空：不调用云存储，直接交给页面降级为默认可爱图，保证不阻断新增菜品
    if (!_cloudEnv) {
      const err = new Error('CLOUD_ENV_ID 为空，已跳过云存储上传')
      err.errCode = 'CLOUD_ENV_EMPTY'
      err.errMsg = err.message
      console.warn('[uploadDishImage] CLOUD_ENV_ID 为空，跳过云存储上传，将使用默认可爱图兜底', {
        errMsg: err.errMsg,
        errCode: err.errCode,
        tempFilePath,
      })
      throw err
    }

    const match = /\.([a-zA-Z0-9]+)(?:\?.*)?$/.exec(tempFilePath)
    const rawExt = match ? match[1].toLowerCase() : ''
    const ext = ['jpg', 'jpeg', 'png', 'webp', 'gif'].indexOf(rawExt) !== -1 ? rawExt : 'jpg'
    const cloudPath = `${CONFIG.CLOUD_DISH_IMAGE_DIR}${Date.now()}_${Math.floor(Math.random() * 1000)}.${ext}`
    const options = {
      cloudPath,
      filePath: tempFilePath,
      config: { env: _cloudEnv },
    }
    console.log('[uploadDishImage] 开始上传', { cloudPath, tempFilePath, env: _cloudEnv })
    try {
      const res = await wx.cloud.uploadFile(options)
      if (!res || !res.fileID) {
        const err = new Error('图片上传失败：云存储未返回 fileID')
        err.errCode = 'UPLOAD_NO_FILE_ID'
        err.errMsg = err.message
        console.error('[uploadDishImage] 上传返回缺少 fileID', {
          errMsg: err.errMsg,
          errCode: err.errCode,
          cloudPath,
          res,
        })
        throw err
      }
      console.log('[uploadDishImage] 上传成功', { cloudPath, fileID: res.fileID })
      return res.fileID
    } catch (err) {
      console.error('[uploadDishImage] 上传失败', {
        cloudPath,
        errMsg: err && err.errMsg,
        errCode: err && err.errCode,
        message: err && err.message,
        raw: err,
      })
      throw err
    }
  },

  // ---------- 一键导入示例菜品（仅当 dishes 集合为空时生效） ----------
  async seedInitialDishes() {
    const db = getDb()
    // 确保分类集合已初始化默认分类，不覆盖用户已新增 / 删除后的自定义分类
    const categories = await this.getCategories()
    const categoryIds = {}
    categories.forEach((cat) => { categoryIds[cat.id] = true })
    const existing = await fetchAll(DISHES)
    const existingNames = {}
    existing.forEach((dish) => {
      if (dish.name) existingNames[dish.name] = true
    })
    let added = 0
    for (let i = 0; i < INIT_DISHES.length; i += 1) {
      const dish = INIT_DISHES[i]
      if (existingNames[dish.name]) continue
      // 用户可能删除过默认分类，跳过属于已删除分类的示例菜，避免产生孤儿菜品
      if (!categoryIds[dish.categoryId]) continue
      await db.collection(DISHES).add({
        data: {
          name: dish.name,
          categoryId: dish.categoryId,
          image: dish.image,
          desc: dish.desc,
          tag: dish.tag,
          inStock: dish.inStock,
          createTime: dish.createTime,
        },
      })
      added += 1
    }
    return { added, skipped: added === 0 }
  },

  // ---------- 实时监听（失败自动降级为轻量轮询） ----------
  watchDishes: (onChange, onError, onStatus) => watchCollection(DISHES, onChange, onError, onStatus),
  watchOrders: (onChange, onError, onStatus) => watchCollection(ORDERS, onChange, onError, onStatus),
  watchCategories: (onChange, onError, onStatus) =>
    watchCollection(CATEGORIES, onChange, onError, onStatus),
}

module.exports = cloudAdapter
