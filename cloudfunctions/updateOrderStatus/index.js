/**
 * 云函数 updateOrderStatus —— 爸妈后厨写操作（服务端权限）
 *
 * 支持 action：
 *   - updateOrderStatus：更新 orders 文档的 status（preparing / done），写后回读校验
 *   - deleteOrder：删除单张「已完成」订单
 *   - clearDoneOrders：清空全部「已完成」订单，返回 { removed }
 *   - updateDish：编辑 dishes 文档（名称 / 分类 / 简介 / 标签 / 库存 / 图片），写后回读校验
 *   - deleteDish：删除 dishes 文档（删菜）
 *
 * 为什么要走云函数：orders / dishes 若使用「仅创建者可修改」类权限，
 * 后厨（另一位家长）直接在小程序端 update/remove 他人的文档会被拦截；
 * 云函数使用服务端权限读写数据库，不受客户端安全规则限制。
 *
 * 可选安全加固：在云函数环境变量配置 KITCHEN_OPENIDS=openid1,openid2
 * （爸爸、妈妈的 openid，逗号分隔），配置后仅白名单内微信可调用。
 */
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const ORDERS = 'orders'
const DISHES = 'dishes'
const CATEGORIES = 'categories'
const ALLOWED_STATUSES = ['preparing', 'done']
const ALLOWED_DISH_FIELDS = ['name', 'categoryId', 'desc', 'tag', 'inStock', 'image']
const CLEAR_PAGE_SIZE = 100
const CLEAR_MAX_ROUNDS = 20 // 单次最多清空 2000 条，足够家庭使用

function success(data) {
  return { ok: true, code: 0, data }
}

function failure(errCode, errMsg, extra) {
  return Object.assign(
    {
      ok: false,
      code: -1,
      errCode,
      errMsg,
      message: errMsg,
    },
    extra || {}
  )
}

function normalizeId(value) {
  return String(value == null ? '' : value).trim()
}

/** 兼容不同版本 wx-server-sdk 的写操作返回结构 */
function getUpdatedCount(res) {
  if (!res) return -1
  if (res.stats && typeof res.stats.updated === 'number') return res.stats.updated
  if (typeof res.updated === 'number') return res.updated
  return -1
}

function getRemovedCount(res) {
  if (!res) return -1
  if (res.stats && typeof res.stats.removed === 'number') return res.stats.removed
  if (typeof res.deleted === 'number') return res.deleted
  if (typeof res.removed === 'number') return res.removed
  return -1
}

function getErrorText(err) {
  if (!err) return ''
  if (typeof err === 'string') return err
  const parts = []
  if (err.errCode !== undefined) parts.push(String(err.errCode))
  if (err.code !== undefined) parts.push(String(err.code))
  if (err.errMsg !== undefined) parts.push(String(err.errMsg))
  if (err.message !== undefined) parts.push(String(err.message))
  return parts.join(' ')
}

function rawErrorInfo(err) {
  const errMsg = err && err.errMsg !== undefined
    ? String(err.errMsg)
    : String((err && err.message) || err || '')
  const errCode = err && err.errCode !== undefined
    ? err.errCode
    : (err && err.code !== undefined ? err.code : '')
  return {
    errMsg,
    errCode,
    message: err && err.message ? String(err.message) : '',
  }
}

function logFailure(tag, context, err) {
  const info = rawErrorInfo(err)
  console.error(tag, Object.assign({}, context || {}, {
    errMsg: info.errMsg,
    errCode: info.errCode,
    message: info.message,
    raw: err,
  }))
}

function isCollectionMissing(text) {
  return /collection.*not exist|collection.*not found|-502005/.test(text)
}

function isDocMissing(text) {
  return /not exist|does not exist|不存在|cannot find document/.test(text)
}

function isPermissionError(text) {
  return /permission|权限|-502003|not authorized/.test(text)
}

/** 把数据库异常转成前端可读的失败结果，同时保留原始 errCode / errMsg 便于排查 */
function dbFailure(err, fallbackMessage, fallbackCode) {
  const info = rawErrorInfo(err)
  const text = getErrorText(err).toLowerCase()
  const fallbackErrCode = info.errCode !== '' && info.errCode !== undefined
    ? info.errCode
    : fallbackCode

  if (isCollectionMissing(text)) {
    return failure(
      fallbackErrCode,
      '云数据库集合不存在，请先在云开发控制台创建 dishes、orders 和 categories 集合',
      { rawErrMsg: info.errMsg }
    )
  }
  if (isPermissionError(text)) {
    return failure(
      info.errCode !== '' && info.errCode !== undefined ? info.errCode : -502003,
      '没有操作权限，请检查云数据库安全规则',
      { rawErrMsg: info.errMsg }
    )
  }
  return failure(fallbackErrCode, fallbackMessage, { rawErrMsg: info.errMsg })
}

async function fetchDoc(collectionName, id) {
  const res = await db.collection(collectionName).doc(id).get()
  if (!res) return null
  if (Array.isArray(res.data)) return res.data[0] || null
  return res.data || null
}

/** 可选调用者白名单：未配置 KITCHEN_OPENIDS 时不做限制（便于开发联调） */
function checkCaller() {
  const allowed = String(process.env.KITCHEN_OPENIDS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (!allowed.length) return null

  let openid = ''
  try {
    const ctx = cloud.getWXContext()
    openid = ctx && ctx.OPENID ? String(ctx.OPENID) : ''
  } catch (err) {
    openid = ''
  }
  if (!openid || allowed.indexOf(openid) === -1) {
    console.warn('[updateOrderStatus] 调用者不在后厨 openid 白名单内', {
      hasOpenid: Boolean(openid),
      allowCount: allowed.length,
    })
    return failure('FORBIDDEN', '没有操作权限，请确认是爸爸/妈妈本人微信')
  }
  return null
}

async function handleUpdateOrderStatus(event) {
  const status = normalizeId(event.status)
  if (ALLOWED_STATUSES.indexOf(status) === -1) {
    return failure('INVALID_STATUS', '订单状态不正确')
  }
  const orderId = normalizeId(event.orderId)
  if (!orderId) return failure('INVALID_ORDER_ID', '订单编号为空，无法更新订单')

  let doc = null
  try {
    doc = await fetchDoc(ORDERS, orderId)
  } catch (err) {
    const text = getErrorText(err).toLowerCase()
    if (isDocMissing(text) && !isCollectionMissing(text)) {
      return failure('ORDER_NOT_FOUND', '订单不存在或已被删除')
    }
    logFailure('[updateOrderStatus] 读取订单失败', { action: 'updateOrderStatus', orderId }, err)
    return dbFailure(err, '订单读取失败，请稍后再试', 'ORDER_READ_FAILED')
  }
  if (!doc) return failure('ORDER_NOT_FOUND', '订单不存在或已被删除')

  if (doc.status === status) {
    return success(Object.assign({}, doc, { _id: doc._id || orderId }))
  }

  let updateRes = null
  try {
    updateRes = await db.collection(ORDERS).doc(orderId).update({ data: { status } })
  } catch (err) {
    logFailure('[updateOrderStatus] 更新订单失败', { action: 'updateOrderStatus', orderId, status }, err)
    return dbFailure(err, '订单状态没有保存成功，请稍后再试', 'ORDER_UPDATE_FAILED')
  }
  const updatedCount = getUpdatedCount(updateRes)

  // 写后回读校验，防止被安全规则拦截时返回 updated: 0 却被当成成功
  let latest = null
  try {
    latest = await fetchDoc(ORDERS, orderId)
  } catch (err) {
    logFailure('[updateOrderStatus] 更新后校验读取失败', { action: 'updateOrderStatus', orderId }, err)
    const info = rawErrorInfo(err)
    return failure(
      info.errCode !== '' && info.errCode !== undefined ? info.errCode : 'ORDER_VERIFY_FAILED',
      '订单状态确认失败，请检查网络后刷新重试',
      { rawErrMsg: info.errMsg }
    )
  }
  if (!latest || latest.status !== status) {
    console.warn('[updateOrderStatus] 状态未落库', {
      orderId,
      expected: status,
      latestStatus: latest && latest.status,
      updatedCount,
    })
    if (updatedCount === 0) {
      return failure(
        'UPDATE_NO_EFFECT',
        '订单状态没有保存成功：请检查云数据库 orders 集合写入权限（需允许后厨修改订单）'
      )
    }
    return failure('STATUS_NOT_PERSISTED', '订单状态没有保存成功，请稍后重试')
  }
  return success(Object.assign({}, latest, { _id: latest._id || orderId }))
}

async function handleDeleteOrder(event) {
  const orderId = normalizeId(event.orderId)
  if (!orderId) return failure('INVALID_ORDER_ID', '订单编号为空，无法删除订单')

  let doc = null
  try {
    doc = await fetchDoc(ORDERS, orderId)
  } catch (err) {
    const text = getErrorText(err).toLowerCase()
    if (isDocMissing(text) && !isCollectionMissing(text)) {
      return failure('ORDER_NOT_FOUND', '订单不存在或已被删除')
    }
    logFailure('[updateOrderStatus] 删除前读取订单失败', { action: 'deleteOrder', orderId }, err)
    return dbFailure(err, '删除失败，请稍后再试', 'ORDER_READ_FAILED')
  }
  if (!doc) return failure('ORDER_NOT_FOUND', '订单不存在或已被删除')
  if (doc.status !== 'done') {
    return failure('ORDER_NOT_DONE', '只能删除已完成的订单哦')
  }

  try {
    const removeRes = await db.collection(ORDERS).doc(orderId).remove()
    const removedCount = getRemovedCount(removeRes)
    if (removedCount === 0) {
      return failure('ORDER_NOT_FOUND', '订单不存在或已被删除')
    }
  } catch (err) {
    logFailure('[updateOrderStatus] 删除订单失败', { action: 'deleteOrder', orderId }, err)
    return dbFailure(err, '删除失败，请稍后再试', 'ORDER_DELETE_FAILED')
  }
  return success(Object.assign({}, doc, { _id: doc._id || orderId }))
}

async function handleClearDoneOrders() {
  let removed = 0
  try {
    for (let round = 0; round < CLEAR_MAX_ROUNDS; round += 1) {
      const res = await db
        .collection(ORDERS)
        .where({ status: 'done' })
        .skip(0)
        .limit(CLEAR_PAGE_SIZE)
        .get()
      const batch = (res && res.data) || []
      if (!batch.length) break
      for (let i = 0; i < batch.length; i += 1) {
        const doc = batch[i]
        if (!doc || doc._id == null) continue
        await db.collection(ORDERS).doc(doc._id).remove()
        removed += 1
      }
      if (batch.length < CLEAR_PAGE_SIZE) break
    }
  } catch (err) {
    logFailure('[updateOrderStatus] 清空已完成订单失败', { action: 'clearDoneOrders', removed }, err)
    return dbFailure(err, '清空失败，请稍后再试', 'CLEAR_DONE_FAILED')
  }
  return success({ removed })
}

/** 校验并清洗菜品编辑 patch：只允许白名单字段，避免写入 _openid / createTime 等系统字段 */
function buildDishPatch(rawPatch) {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    return { error: failure('INVALID_DISH_PATCH', '没有需要保存的菜品修改') }
  }
  const patch = {}
  const keys = Object.keys(rawPatch)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    if (ALLOWED_DISH_FIELDS.indexOf(key) === -1) {
      return { error: failure('INVALID_DISH_PATCH', `不支持修改菜品字段：${key}`) }
    }
  }

  if (Object.prototype.hasOwnProperty.call(rawPatch, 'name')) {
    const name = normalizeId(rawPatch.name)
    if (!name) return { error: failure('INVALID_DISH_PATCH', '菜品名称不能为空') }
    if (name.length > 20) return { error: failure('INVALID_DISH_PATCH', '菜品名称最多 20 个字哦') }
    patch.name = name
  }
  if (Object.prototype.hasOwnProperty.call(rawPatch, 'categoryId')) {
    const categoryId = normalizeId(rawPatch.categoryId)
    if (!categoryId) return { error: failure('INVALID_DISH_PATCH', '请选择所属分类') }
    patch.categoryId = categoryId
  }
  if (Object.prototype.hasOwnProperty.call(rawPatch, 'desc')) {
    const desc = String(rawPatch.desc == null ? '' : rawPatch.desc).trim()
    if (desc.length > 30) return { error: failure('INVALID_DISH_PATCH', '菜品简介最多 30 个字哦') }
    patch.desc = desc
  }
  if (Object.prototype.hasOwnProperty.call(rawPatch, 'tag')) {
    const tag = String(rawPatch.tag == null ? '' : rawPatch.tag).trim()
    if (tag.length > 6) return { error: failure('INVALID_DISH_PATCH', '口味标签最多 6 个字哦') }
    patch.tag = tag
  }
  if (Object.prototype.hasOwnProperty.call(rawPatch, 'inStock')) {
    if (typeof rawPatch.inStock !== 'boolean') {
      return { error: failure('INVALID_DISH_PATCH', '库存状态不正确') }
    }
    patch.inStock = rawPatch.inStock
  }
  if (Object.prototype.hasOwnProperty.call(rawPatch, 'image')) {
    const image = normalizeId(rawPatch.image)
    if (!image) return { error: failure('INVALID_DISH_PATCH', '菜品图片地址不能为空') }
    patch.image = image
  }
  if (!Object.keys(patch).length) {
    return { error: failure('INVALID_DISH_PATCH', '没有需要保存的菜品修改') }
  }
  return { patch }
}

async function handleUpdateDish(event) {
  const dishId = normalizeId(event.dishId)
  if (!dishId) return failure('INVALID_DISH_ID', '菜品编号为空，无法保存菜品')

  const built = buildDishPatch(event.patch)
  if (built.error) return built.error
  const patch = built.patch

  // 先校验菜品存在
  let doc = null
  try {
    doc = await fetchDoc(DISHES, dishId)
  } catch (err) {
    const text = getErrorText(err).toLowerCase()
    if (isDocMissing(text) && !isCollectionMissing(text)) {
      return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')
    }
    logFailure('[updateOrderStatus] 编辑前读取菜品失败', { action: 'updateDish', dishId }, err)
    return dbFailure(err, '菜品读取失败，请稍后再试', 'DISH_READ_FAILED')
  }
  if (!doc) return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')

  // 所属分类必须存在，避免产生孤儿菜品
  if (Object.prototype.hasOwnProperty.call(patch, 'categoryId')) {
    let categoryDoc = null
    try {
      categoryDoc = await fetchDoc(CATEGORIES, patch.categoryId)
    } catch (err) {
      const text = getErrorText(err).toLowerCase()
      if (isDocMissing(text) && !isCollectionMissing(text)) {
        return failure('CATEGORY_NOT_FOUND', '所属分类不存在，请刷新后重新选择')
      }
      logFailure('[updateOrderStatus] 读取分类失败', {
        action: 'updateDish',
        dishId,
        categoryId: patch.categoryId,
      }, err)
      return dbFailure(err, '分类读取失败，请稍后再试', 'CATEGORY_READ_FAILED')
    }
    if (!categoryDoc) return failure('CATEGORY_NOT_FOUND', '所属分类不存在，请刷新后重新选择')
  }

  // 只提交真正发生变化的字段，避免同值 update 返回 updated: 0 被误判为失败
  const changed = {}
  Object.keys(patch).forEach((key) => {
    if (doc[key] !== patch[key]) changed[key] = patch[key]
  })
  if (!Object.keys(changed).length) {
    return success(Object.assign({}, doc, { _id: doc._id || dishId }))
  }

  let updateRes = null
  try {
    updateRes = await db.collection(DISHES).doc(dishId).update({ data: changed })
  } catch (err) {
    logFailure('[updateOrderStatus] 编辑菜品失败', { action: 'updateDish', dishId, patch: changed }, err)
    return dbFailure(err, '菜品修改没有保存成功，请稍后再试', 'DISH_UPDATE_FAILED')
  }
  const updatedCount = getUpdatedCount(updateRes)

  // 写后回读校验，防止权限规则拦截时 updated: 0 却被当成成功
  let latest = null
  try {
    latest = await fetchDoc(DISHES, dishId)
  } catch (err) {
    logFailure('[updateOrderStatus] 编辑后校验读取失败', { action: 'updateDish', dishId }, err)
    const info = rawErrorInfo(err)
    return failure(
      info.errCode !== '' && info.errCode !== undefined ? info.errCode : 'DISH_VERIFY_FAILED',
      '菜品修改确认失败，请检查网络后刷新重试',
      { rawErrMsg: info.errMsg }
    )
  }
  if (!latest) return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')

  const mismatched = Object.keys(changed).filter((key) => latest[key] !== changed[key])
  if (mismatched.length) {
    console.warn('[updateOrderStatus] 菜品修改未落库', {
      dishId,
      changed,
      mismatched,
      updatedCount,
    })
    if (updatedCount === 0) {
      return failure(
        'UPDATE_NO_EFFECT',
        '菜品没有保存成功：请检查云数据库 dishes 集合写入权限（后厨修改需通过云函数）'
      )
    }
    return failure('DISH_NOT_PERSISTED', '菜品修改没有保存成功，请稍后重试')
  }
  return success(Object.assign({}, latest, { _id: latest._id || dishId }))
}

async function handleDeleteDish(event) {
  const dishId = normalizeId(event.dishId)
  if (!dishId) return failure('INVALID_DISH_ID', '菜品编号为空，无法删除菜品')

  let doc = null
  try {
    doc = await fetchDoc(DISHES, dishId)
  } catch (err) {
    const text = getErrorText(err).toLowerCase()
    if (isDocMissing(text) && !isCollectionMissing(text)) {
      return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')
    }
    logFailure('[updateOrderStatus] 删菜前读取菜品失败', { action: 'deleteDish', dishId }, err)
    return dbFailure(err, '删除失败，请稍后再试', 'DISH_READ_FAILED')
  }
  if (!doc) return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')

  try {
    const removeRes = await db.collection(DISHES).doc(dishId).remove()
    const removedCount = getRemovedCount(removeRes)
    if (removedCount === 0) {
      return failure('DISH_NOT_FOUND', '菜品不存在或已被删除')
    }
  } catch (err) {
    logFailure('[updateOrderStatus] 删除菜品失败', { action: 'deleteDish', dishId }, err)
    return dbFailure(err, '删除失败，请稍后再试', 'DISH_DELETE_FAILED')
  }
  return success(Object.assign({}, doc, { _id: doc._id || dishId }))
}

exports.main = async (event) => {
  const payload = event && typeof event === 'object' ? event : {}
  const action = normalizeId(payload.action)

  try {
    const denied = checkCaller()
    if (denied) return denied

    switch (action) {
      case 'updateOrderStatus':
        return await handleUpdateOrderStatus(payload)
      case 'deleteOrder':
        return await handleDeleteOrder(payload)
      case 'clearDoneOrders':
        return await handleClearDoneOrders(payload)
      case 'updateDish':
        return await handleUpdateDish(payload)
      case 'deleteDish':
        return await handleDeleteDish(payload)
      default:
        console.warn('[updateOrderStatus] 不支持的操作类型', { action })
        return failure('INVALID_ACTION', '不支持的操作类型')
    }
  } catch (err) {
    logFailure('[updateOrderStatus] 未捕获异常', { action }, err)
    return failure('INTERNAL_ERROR', '服务开小差了，请稍后再试')
  }
}
