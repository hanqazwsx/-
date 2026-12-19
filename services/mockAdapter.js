/**
 * services/mockAdapter.js —— 本地 Mock + Storage 适配器（单机离线演示 / 无云环境回退）
 * 与 cloudAdapter 保持相同的方法签名，页面无感知。
 * 用法：在 services/config.js 把 CONFIG.PROVIDER 设为 'mock'
 */
const { CONFIG, ORDER_STATUS } = require('./config.js')
const { storage } = require('./storage.js')
const {
  STORAGE_KEYS,
  DATA_VERSION,
  INIT_CATEGORIES,
  INIT_DISHES,
  INIT_ORDERS,
  DEFAULT_DISH_IMAGE,
  DEFAULT_CATEGORY_ICON,
} = require('../mock/initData.js')
const { formatDateKey } = require('../utils/format.js')

/* ============================ 基础工具 ============================ */

const clone = (data) => JSON.parse(JSON.stringify(data))

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function withDelay(fn) {
  if (CONFIG.MOCK_DELAY > 0) await delay(CONFIG.MOCK_DELAY)
  return fn()
}

function generateId(prefix, list) {
  let id = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`
  while (list.some((item) => item.id === id)) {
    id = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`
  }
  return id
}

/* ============================ 数据读写 ============================ */

const readCategories = () => storage.get(STORAGE_KEYS.CATEGORIES, [])
const writeCategories = (list) => storage.set(STORAGE_KEYS.CATEGORIES, list)

const readDishes = () => storage.get(STORAGE_KEYS.DISHES, [])
const writeDishes = (list) => storage.set(STORAGE_KEYS.DISHES, list)

const readOrders = () => storage.get(STORAGE_KEYS.ORDERS, [])
const writeOrders = (list) => storage.set(STORAGE_KEYS.ORDERS, list)

/** 兼容旧缓存订单没有 dateKey 的情况：按 createTime 推导本地日期键 */
function withDateKey(order) {
  const next = clone(order)
  next.dateKey = formatDateKey(next.dateKey) || formatDateKey(next.createTime)
  return next
}

/* ============================ 本地变更广播（模拟 watch） ============================ */

const listeners = { dishes: [], orders: [], categories: [] }

function emitChange(name) {
  const list = listeners[name] || []
  list.slice().forEach((fn) => {
    try {
      fn()
    } catch (err) {
      console.error('[mock watch]', err)
    }
  })
}

function watchCollection(name, onChange, onStatus) {
  let closed = false
  let timer = null
  const listener = () => {
    if (closed) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!closed && typeof onChange === 'function') onChange()
    }, 60)
  }
  listeners[name].push(listener)
  if (typeof onStatus === 'function') {
    try {
      onStatus({ state: 'syncing' })
    } catch (err) {
      console.error('[mock watch onStatus]', err)
    }
  }
  return {
    close() {
      if (closed) return
      closed = true
      if (timer) clearTimeout(timer)
      const index = listeners[name].indexOf(listener)
      if (index !== -1) listeners[name].splice(index, 1)
    },
  }
}

/* ============================ 种子数据 ============================ */

function seedIfNeeded() {
  // 仅在本地缓存缺失时注入初始数据，不覆盖用户已有数据
  if (!Array.isArray(storage.get(STORAGE_KEYS.CATEGORIES))) {
    writeCategories(clone(INIT_CATEGORIES))
  }
  if (!Array.isArray(storage.get(STORAGE_KEYS.DISHES))) {
    writeDishes(clone(INIT_DISHES))
  }
  if (!Array.isArray(storage.get(STORAGE_KEYS.ORDERS))) {
    writeOrders(clone(INIT_ORDERS))
  }
  if (!storage.get(STORAGE_KEYS.DATA_VERSION)) {
    storage.set(STORAGE_KEYS.DATA_VERSION, DATA_VERSION)
  }
}

/* ============================ Adapter 实现 ============================ */

const mockAdapter = {
  seedIfNeeded,

  // Mock 模式无云环境，initCloud 空操作
  initCloud() {
    return false
  },

  resetData() {
    return withDelay(() => {
      storage.remove(STORAGE_KEYS.CATEGORIES)
      storage.remove(STORAGE_KEYS.DISHES)
      storage.remove(STORAGE_KEYS.ORDERS)
      storage.remove(STORAGE_KEYS.DATA_VERSION)
      storage
        .keys()
        .filter((key) => key.indexOf(STORAGE_KEYS.CART_PREFIX) === 0)
        .forEach((key) => storage.remove(key))
      seedIfNeeded()
      emitChange('categories')
      emitChange('dishes')
      emitChange('orders')
      return true
    })
  },

  // ---------- 分类 ----------
  getCategories: () =>
    withDelay(() => {
      const list = readCategories()
      const categories = (Array.isArray(list) ? list : []).map((cat) =>
        Object.assign({}, cat, { icon: cat.icon || DEFAULT_CATEGORY_ICON })
      )
      return clone(categories)
    }),

  addCategory: (categoryData) =>
    withDelay(() => {
      const data = categoryData || {}
      const name = String(data.name == null ? '' : data.name).trim()
      if (!name) throw new Error('请输入分类名称')
      if (name.length > 10) throw new Error('分类名称最多 10 个字哦')

      const categories = readCategories()
      if (categories.some((cat) => String(cat.name || '').trim().toLowerCase() === name.toLowerCase())) {
        throw new Error('这个分类已经有啦～')
      }

      const category = {
        id: generateId('cat', categories),
        name,
        icon: String(data.icon || '').trim() || DEFAULT_CATEGORY_ICON,
        createTime: Date.now(),
      }
      categories.push(category)
      if (!writeCategories(categories)) throw new Error('分类保存失败，本地缓存写入失败')
      emitChange('categories')
      return clone(category)
    }),

  deleteCategory: (categoryId) =>
    withDelay(() => {
      const id = String(categoryId == null ? '' : categoryId).trim()
      if (!id) throw new Error('分类不存在或已被删除')
      const categories = readCategories()
      const index = categories.findIndex((cat) => String(cat.id) === id)
      if (index === -1) throw new Error('分类不存在或已被删除')
      if (categories.length <= 1) throw new Error('至少保留一个分类哦～')

      const dishes = readDishes().filter((dish) => String(dish.categoryId) === id)
      if (dishes.length) {
        throw new Error(`该分类下还有 ${dishes.length} 道菜品，请先移动或删除菜品后再删除分类`)
      }

      const [removed] = categories.splice(index, 1)
      if (!writeCategories(categories)) throw new Error('分类删除失败，本地缓存写入失败')
      emitChange('categories')
      return clone(removed)
    }),

  // ---------- 菜品 ----------
  getDishes: (categoryId) =>
    withDelay(() => {
      let list = readDishes()
      if (categoryId) list = list.filter((dish) => dish.categoryId === categoryId)
      list = list.slice().sort((a, b) => (a.createTime || 0) - (b.createTime || 0))
      return clone(list)
    }),

  addDish: (dishData) =>
    withDelay(() => {
      const data = dishData || {}
      const name = String(data.name || '').trim()
      if (!name) throw new Error('请输入菜品名称')

      const categories = readCategories()
      const categoryId = data.categoryId
      if (!categories.some((cat) => cat.id === categoryId)) {
        throw new Error('请选择所属分类')
      }

      const dishes = readDishes()
      const dish = {
        id: generateId('dish', dishes),
        name,
        categoryId,
        image: data.image || DEFAULT_DISH_IMAGE,
        desc: String(data.desc || '').trim(),
        tag: String(data.tag || '').trim(),
        inStock: true, // 新增菜品默认有库存
        createTime: Date.now(),
      }
      dishes.push(dish)
      writeDishes(dishes)
      emitChange('dishes')
      return clone(dish)
    }),

  updateDish: (dishId, rawPatch) =>
    withDelay(() => {
      const id = String(dishId == null ? '' : dishId).trim()
      if (!id) throw new Error('菜品不存在或已被删除')
      const dishes = readDishes()
      const dish = dishes.find((item) => String(item.id) === id)
      if (!dish) throw new Error('菜品不存在或已被删除')

      const input = rawPatch && typeof rawPatch === 'object' ? rawPatch : null
      if (!input) throw new Error('没有需要保存的菜品修改')
      const patch = {}

      if (Object.prototype.hasOwnProperty.call(input, 'name')) {
        const name = String(input.name == null ? '' : input.name).trim()
        if (!name) throw new Error('请输入菜品名称')
        if (name.length > 20) throw new Error('菜品名称最多 20 个字哦')
        patch.name = name
      }
      if (Object.prototype.hasOwnProperty.call(input, 'categoryId')) {
        const categoryId = String(input.categoryId == null ? '' : input.categoryId).trim()
        if (!categoryId) throw new Error('请选择所属分类')
        const categories = readCategories()
        if (!categories.some((cat) => String(cat.id) === categoryId)) {
          throw new Error('所属分类不存在，请刷新后重新选择')
        }
        patch.categoryId = categoryId
      }
      if (Object.prototype.hasOwnProperty.call(input, 'desc')) {
        const desc = String(input.desc == null ? '' : input.desc).trim()
        if (desc.length > 30) throw new Error('菜品简介最多 30 个字哦')
        patch.desc = desc
      }
      if (Object.prototype.hasOwnProperty.call(input, 'tag')) {
        const tag = String(input.tag == null ? '' : input.tag).trim()
        if (tag.length > 6) throw new Error('口味标签最多 6 个字哦')
        patch.tag = tag
      }
      if (Object.prototype.hasOwnProperty.call(input, 'inStock')) {
        if (typeof input.inStock !== 'boolean') throw new Error('库存状态不正确')
        patch.inStock = input.inStock
      }
      if (Object.prototype.hasOwnProperty.call(input, 'image')) {
        const image = String(input.image == null ? '' : input.image).trim()
        if (!image) throw new Error('菜品图片地址不能为空')
        patch.image = image
      }
      if (!Object.keys(patch).length) throw new Error('没有需要保存的菜品修改')

      Object.assign(dish, patch)
      if (!writeDishes(dishes)) throw new Error('菜品保存失败，本地缓存写入失败')
      // 写后回读，确保 Storage 与内存列表一致
      const latest = readDishes().find((item) => String(item.id) === id)
      if (!latest) throw new Error('菜品修改没有保存成功，请稍后重试')
      emitChange('dishes')
      return clone(latest)
    }),

  deleteDish: (dishId) =>
    withDelay(() => {
      const dishes = readDishes()
      const index = dishes.findIndex((dish) => dish.id === dishId)
      if (index === -1) throw new Error('菜品不存在或已被删除')
      const [removed] = dishes.splice(index, 1)
      writeDishes(dishes)
      emitChange('dishes')
      return clone(removed)
    }),

  toggleDishStock: (dishId, inStock) =>
    withDelay(() => {
      const dishes = readDishes()
      const dish = dishes.find((item) => item.id === dishId)
      if (!dish) throw new Error('菜品不存在或已被删除')
      dish.inStock = typeof inStock === 'boolean' ? inStock : !dish.inStock
      writeDishes(dishes)
      emitChange('dishes')
      return clone(dish)
    }),

  // ---------- 订单 ----------
  getOrders: () =>
    withDelay(() => {
      const list = readOrders()
        .slice()
        .map(withDateKey)
        .sort((a, b) => (b.createTime || 0) - (a.createTime || 0))
      return list
    }),

  createOrder: (orderData) =>
    withDelay(() => {
      const data = orderData || {}
      const rawItems = Array.isArray(data.items) ? data.items : []
      const dishes = readDishes()

      // 下单前按当前菜品数据重新校验：菜还在不在、有没有卖光，名称以最新数据为准
      const items = []
      rawItems.forEach((raw) => {
        const count = Math.floor(Number(raw && raw.count) || 0)
        if (count <= 0) return
        const dish = dishes.find((item) => item.id === raw.dishId)
        if (!dish) throw new Error(`「${(raw && raw.name) || '这道菜'}」已下架啦，请重新选择`)
        if (!dish.inStock) throw new Error(`「${dish.name}」卖光啦~`)
        const exist = items.find((item) => item.dishId === dish.id)
        if (exist) exist.count += count
        else items.push({ dishId: dish.id, name: dish.name, count })
      })

      if (!items.length) throw new Error('购物车还是空的哦~')

      const orders = readOrders()
      const createTime = Date.now()
      const order = {
        id: generateId('order', orders),
        userName: String(data.userName || '').trim() || '小可爱',
        items,
        remark: String(data.remark || '').trim(),
        status: ORDER_STATUS.PREPARING,
        createTime,
        dateKey: formatDateKey(createTime),
      }
      orders.push(order)
      writeOrders(orders)
      emitChange('orders')
      return clone(order)
    }),

  updateOrderStatus: (orderId, status) =>
    withDelay(() => {
      const validStatus = Object.keys(ORDER_STATUS).map((key) => ORDER_STATUS[key])
      if (validStatus.indexOf(status) === -1) throw new Error('订单状态不正确')
      const id = String(orderId == null ? '' : orderId).trim()
      if (!id) throw new Error('订单不存在')
      const orders = readOrders()
      const order = orders.find((item) => String(item.id) === id)
      if (!order) throw new Error('订单不存在')

      const changed = order.status !== status
      if (changed) {
        order.status = status
        // 本地缓存写入失败（如存储空间不足）时必须明确报错，不能假装已完成
        if (!writeOrders(orders)) throw new Error('订单状态保存失败，请稍后重试')
      }

      // 写后回读校验，确保下一轮轮询 / 重载读到的是 done 而不是旧状态
      const latest = readOrders().find((item) => String(item.id) === id)
      if (!latest || latest.status !== status) {
        console.error('[mock updateOrderStatus] 状态未落库', { orderId: id, expected: status, latest })
        throw new Error('订单状态没有保存成功，请稍后重试')
      }
      if (changed) emitChange('orders')
      return withDateKey(latest)
    }),

  // 删除单张「已完成」历史订单（准备中的订单不允许删除）
  deleteOrder: (orderId) =>
    withDelay(() => {
      const orders = readOrders()
      const index = orders.findIndex((item) => String(item.id) === String(orderId))
      if (index === -1) throw new Error('订单不存在或已被删除')
      const order = orders[index]
      if (order.status !== ORDER_STATUS.DONE) throw new Error('只能删除已完成的订单哦')
      orders.splice(index, 1)
      if (!writeOrders(orders)) throw new Error('删除失败，本地缓存写入失败')
      emitChange('orders')
      return withDateKey(order)
    }),

  // 清空全部「已完成」历史订单，返回 { removed: 删除数量 }
  clearDoneOrders: () =>
    withDelay(() => {
      const orders = readOrders()
      const remaining = orders.filter((item) => item.status !== ORDER_STATUS.DONE)
      const removed = orders.length - remaining.length
      if (removed > 0) {
        if (!writeOrders(remaining)) throw new Error('清空失败，本地缓存写入失败')
        emitChange('orders')
      }
      return { removed }
    }),

  // ---------- 菜品图片（Mock：保存到本地用户目录；失败明确报错并打印完整日志，由页面降级临时图/默认图） ----------
  uploadDishImage: (tempFilePath) =>
    withDelay(
      () =>
        new Promise((resolve, reject) => {
          if (!tempFilePath) {
            const err = new Error('没有选择图片')
            err.errCode = 'UPLOAD_NO_FILE'
            err.errMsg = err.message
            err.isUserFacingError = true
            reject(err)
            return
          }
          const failWithLog = (label, err) => {
            console.error(label, {
              errMsg: err && err.errMsg,
              errCode: err && err.errCode,
              message: err && err.message,
              raw: err,
              tempFilePath,
            })
            const failErr = new Error('本地图片保存失败，请重试')
            failErr.errCode = 'LOCAL_IMAGE_SAVE_FAILED'
            failErr.errMsg = (err && err.errMsg) || failErr.message
            failErr.isUserFacingError = true
            reject(failErr)
          }
          try {
            wx.getFileSystemManager().saveFile({
              tempFilePath,
              success: (saved) => {
                if (!saved || !saved.savedFilePath) {
                  failWithLog('[mock uploadDishImage] 保存成功但缺少文件路径', saved)
                  return
                }
                resolve(saved.savedFilePath)
              },
              fail: (err) => failWithLog('[mock uploadDishImage] 保存图片失败', err),
            })
          } catch (err) {
            failWithLog('[mock uploadDishImage] 调用保存接口异常', err)
          }
        })
    ),

  // ---------- 一键导入示例菜品 ----------
  seedInitialDishes: () =>
    withDelay(() => {
      // 仅在分类为空时补齐默认分类；绝不覆盖用户已新增 / 删除后的分类
      let categories = readCategories()
      if (!Array.isArray(categories) || !categories.length) {
        const defaults = clone(INIT_CATEGORIES)
        if (!writeCategories(defaults)) throw new Error('导入失败，本地缓存写入失败')
        categories = defaults
        emitChange('categories')
      }
      const dishes = readDishes()
      if (dishes.length) return { added: 0, skipped: true }
      const categoryIds = {}
      categories.forEach((cat) => { categoryIds[cat.id] = true })
      // 用户可能删除过默认分类，跳过属于已删除分类的示例菜，避免产生孤儿菜品
      const seeded = clone(INIT_DISHES).filter((dish) => categoryIds[dish.categoryId])
      if (!seeded.length) return { added: 0, skipped: true }
      if (!writeDishes(seeded)) throw new Error('导入失败，本地缓存写入失败')
      emitChange('dishes')
      return { added: seeded.length, skipped: false }
    }),

  // ---------- 实时监听（Mock：同机事件广播） ----------
  watchDishes: (onChange, onError, onStatus) => watchCollection('dishes', onChange, onStatus),
  watchOrders: (onChange, onError, onStatus) => watchCollection('orders', onChange, onStatus),
  watchCategories: (onChange, onError, onStatus) =>
    watchCollection('categories', onChange, onStatus),
}

module.exports = mockAdapter
