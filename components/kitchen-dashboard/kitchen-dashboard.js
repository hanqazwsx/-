// components/kitchen-dashboard/kitchen-dashboard.js —— 爸妈后厨面板
// 实时订单列表（标记已完成）+ 菜品管理（增删 / 库存开关），数据全部来自 services/api.js
const api = require('../../services/api.js')
const { CONFIG } = require('../../services/config.js')
const {
  formatDateTime,
  formatDateKey,
  formatDateGroupLabel,
  groupOrdersByDate,
  UNKNOWN_DATE_KEY,
} = require('../../utils/format.js')
const { getSyncText, normalizeSyncState } = require('../../utils/sync.js')
const { forgetOrders } = require('../../services/orderNotify.js')

const ORDER_STATUS = api.ORDER_STATUS

const EMPTY_FORM = {
  name: '',
  tag: '',
  desc: '',
  categoryIndex: 0,
  image: '',
  inStock: true,
  imageFallback: false,
  imageFallbackType: '', // '' | 'default' | 'temp' | 'kept'
  imageSource: '', // '' | 'existing' | 'cloud' | 'local' | 'temp' | 'default'
  originalImage: '',
  imageTip: '还没选图，先用小饭碗默认图',
}

const EMPTY_ORDER_TEXT = {
  [ORDER_STATUS.PREPARING]: '暂时没有待处理的订单，歇一会儿吧～',
  [ORDER_STATUS.DONE]: '还没有已完成的订单哦～',
  all: '还没有人点菜哦～',
}

/** 提取错误里的完整字段，便于控制台统一排查 */
function errorInfo(err) {
  return {
    errMsg: err && err.errMsg,
    errCode: err && err.errCode,
    code: err && err.code,
    message: err && err.message,
    raw: err,
  }
}

function errorText(err) {
  if (!err) return ''
  const parts = []
  if (err.errCode !== undefined && err.errCode !== null) parts.push(String(err.errCode))
  if (err.code !== undefined && err.code !== null) parts.push(String(err.code))
  if (err.errMsg) parts.push(String(err.errMsg))
  if (err.message) parts.push(String(err.message))
  if (!parts.length && typeof err === 'string') parts.push(err)
  return parts.join(' ')
}

/** 识别本地临时路径：重启 / 换设备后可能失效，云端菜品不应长期保存这类地址 */
function isTempImagePath(path) {
  const value = String(path || '')
  if (!value) return false
  return (
    /^(wxfile:\/\/tmp|https?:\/\/tmp|file:\/\/.*\/tmp)/i.test(value) ||
    /(?:^|[\\/])tmp(?:[\\/_-]|$)/i.test(value) ||
    /tmp_[a-z0-9]/i.test(value)
  )
}

/** 选图失败：区分用户取消、相册权限未开启与系统异常 */
function describeChooseImageError(err) {
  if (err && err.errCode === 'CHOOSE_API_UNAVAILABLE') {
    return { cancel: false, toast: '当前环境不支持选图，已保留当前图片' }
  }
  if (err && err.errCode === 'NO_TEMP_FILE_PATH') {
    return { cancel: false, toast: '没拿到图片，请再选一次试试～' }
  }
  const lower = errorText(err).toLowerCase()
  if (/cancel|取消/.test(lower)) return { cancel: true, toast: '' }
  if (/auth deny|auth denied|authorize|permission|权限|scope|album|相册/.test(lower)) {
    return { cancel: false, toast: '相册权限未开启，请在设置中允许访问相册' }
  }
  if (/system|系统/.test(lower)) {
    return { cancel: false, toast: '系统暂不支持选图，请稍后重试或先用默认可爱图' }
  }
  return { cancel: false, toast: '选择图片失败，请稍后重试或先用默认可爱图' }
}

/** 上传失败：给出简短明确原因，供 Toast 与表单提示复用 */
function describeUploadError(err, isCloud) {
  const code = err && err.errCode
  const lower = errorText(err).toLowerCase()
  if (code === 'CLOUD_ENV_EMPTY') return '未配置云环境'
  if (code === 'CLOUD_UNAVAILABLE') return '当前微信不支持云开发'
  if (code === 'CLOUD_NOT_READY') return '云开发未就绪'
  if (code === 'UPLOAD_TIMEOUT' || /timeout|超时/.test(lower)) return '图片上传超时'
  if (code === 'CLOUD_STORAGE_RLS_DENIED' || /rls|row[-\s]?level security|policy denied|denied access/.test(lower)) {
    return '云存储上传失败（存储桶 RLS 策略未放行）'
  }
  if (code === 'CLOUD_STORAGE_PERMISSION_DENIED' || /permission|权限|-502003|not authorized|forbidden|403/.test(lower)) {
    return '云存储上传失败（没有上传权限）'
  }
  if (code === 'CLOUD_ENV_UNAVAILABLE' || /invalid env|environment not found|-404011|-501000/.test(lower)) {
    return '云存储上传失败（云环境不可用）'
  }
  if (code === 'UPLOAD_NETWORK_FAILED' || /network|网络|request:fail/.test(lower)) {
    return '云存储上传失败（网络异常）'
  }
  if (code === 'UPLOAD_NO_FILE_ID') return '云存储上传失败（未返回文件地址）'
  if (code === 'LOCAL_IMAGE_SAVE_FAILED') return '本地图片保存失败'
  return isCloud ? '云存储上传失败' : '本地图片保存失败'
}

Component({
  options: {
    styleIsolation: 'apply-shared',
  },

  data: {
    loading: true,
    isCloud: api.PROVIDER === 'cloud',
    defaultImage: api.DEFAULT_DISH_IMAGE,

    // 订单
    orders: [],
    displayOrders: [],
    orderFilters: [],
    activeOrderFilter: ORDER_STATUS.PREPARING,
    orderCounts: { preparing: 0, done: 0, all: 0 },
    emptyOrderText: EMPTY_ORDER_TEXT[ORDER_STATUS.PREPARING],

    // 日期筛选 + 按日期分组（旧订单无 dateKey 时由 createTime 推导）
    dateFilters: [{ key: 'all', label: '全部日期', count: 0 }],
    activeDateKey: 'all',
    displayOrderGroups: [],
    totalDoneCount: 0,

    // 同步状态胶囊：同步中 / 重连中… / 轮询中（不再弹居中 Toast）
    syncState: 'syncing',
    syncText: '同步中',

    // 菜品
    dishes: [],
    categories: [],
    categoryLabels: [],
    stats: { total: 0, inStock: 0, soldOut: 0 },
    seeding: false,

    // 新增 / 编辑菜品表单（复用同一弹窗）
    showForm: false,
    formMode: 'add', // 'add' | 'edit'
    editingDishId: '',
    saving: false,
    uploadingImage: false,
    form: Object.assign({}, EMPTY_FORM),
  },

  lifetimes: {
    attached() {
      this._destroyed = false
      this._userMap = {}
      this._orders = []
      this._dishes = []
      this._knownOrderIds = null // 首次加载不提示新订单
      this._ordersWatcher = null
      this._dishesWatcher = null
      this._categoriesWatcher = null
      this._watchStates = { orders: 'syncing', dishes: 'syncing', categories: 'syncing' }
      this._updatingOrder = false
      this._deletingOrder = false
      this._clearingDone = false
      this._addingCategory = false
      this._deletingCategory = false
      this._uploadSeq = 0
      this._skipNextShow = true // 首次 attached 已经加载过，忽略紧随其后的首次 show
      this.loadAll()
      this.startRealtime()
    },
    detached() {
      this._destroyed = true
      this.stopRealtime()
    },
  },

  pageLifetimes: {
    show() {
      if (this._skipNextShow) {
        this._skipNextShow = false
        return
      }
      if (this._destroyed || !this._userMap) return
      // 从订单 Tab 切回时重新拉取并恢复实时监听
      this.loadAll()
      this.startRealtime()
    },
    hide() {
      this.stopRealtime()
    },
  },

  methods: {
    /* ============================ 实时监听 ============================ */

    startRealtime() {
      if (this._destroyed || this._ordersWatcher || this._dishesWatcher || this._categoriesWatcher) return
      this._watchStates = { orders: 'syncing', dishes: 'syncing', categories: 'syncing' }
      this.applySyncState()
      this._ordersWatcher = api.watchOrders(
        () => {
          if (!this._destroyed) this.loadOrders()
        },
        null,
        (status) => this.handleWatchStatus('orders', status)
      )
      this._dishesWatcher = api.watchDishes(
        () => {
          if (!this._destroyed) this.loadDishes()
        },
        null,
        (status) => this.handleWatchStatus('dishes', status)
      )
      this._categoriesWatcher = api.watchCategories(
        () => {
          // 分类新增 / 删除后，立即同步菜品管理分类条与新增菜品下拉
          if (!this._destroyed) this.loadDishes()
        },
        null,
        (status) => this.handleWatchStatus('categories', status)
      )
    },

    stopRealtime() {
      const ordersWatcher = this._ordersWatcher
      const dishesWatcher = this._dishesWatcher
      const categoriesWatcher = this._categoriesWatcher
      this._ordersWatcher = null
      this._dishesWatcher = null
      this._categoriesWatcher = null
      ;[ordersWatcher, dishesWatcher, categoriesWatcher].forEach((watcher) => {
        if (watcher && typeof watcher.close === 'function') {
          try {
            watcher.close()
          } catch (err) {
            /* 组件销毁 / 页面隐藏时监听可能已关闭，忽略 */
          }
        }
      })
    },

    handleWatchStatus(scope, status) {
      if (this._destroyed) return
      const state = normalizeSyncState(status && status.state)
      if (!this._watchStates) this._watchStates = {}
      this._watchStates[scope] = state
      this.applySyncState()
    },

    /** 合并 orders / dishes / categories 监听的降级状态：轮询中 > 重连中… > 同步中 */
    applySyncState() {
      if (this._destroyed) return
      const states = Object.keys(this._watchStates || {}).map((key) => this._watchStates[key])
      let next = 'syncing'
      if (states.indexOf('polling') !== -1) next = 'polling'
      else if (states.indexOf('reconnecting') !== -1) next = 'reconnecting'
      if (next === this.data.syncState) return
      this.setData({ syncState: next, syncText: getSyncText(next) })
    },

    /* ============================ 数据加载 ============================ */

    async loadAll() {
      if (this._destroyed) return
      try {
        const [users, orders, dishes, categories] = await Promise.all([
          api.getUsers(),
          api.getOrders(),
          api.getDishes(),
          api.getCategories(),
        ])
        if (this._destroyed) return
        const userMap = {}
        users.forEach((user) => {
          userMap[user.name] = user
        })
        this._userMap = userMap
        this.applyOrders(orders)
        this.applyDishes(dishes, categories)
        this.setData({ loading: false })
      } catch (err) {
        if (this._destroyed) return
        this.setData({ loading: false })
        wx.showToast({ title: (err && err.message) || '后厨数据加载失败，请稍后再试', icon: 'none' })
      }
    },

    async loadOrders() {
      if (this._destroyed) return
      try {
        const orders = await api.getOrders()
        if (this._destroyed) return
        this._ordersLoadErrorLogged = false
        this.applyOrders(orders)
      } catch (err) {
        // 轮询期间网络失败只记一次日志，避免刷屏
        if (!this._ordersLoadErrorLogged) {
          this._ordersLoadErrorLogged = true
          console.warn('[kitchen loadOrders]', err)
        }
      }
    },

    async loadDishes(options = {}) {
      if (this._destroyed) return
      try {
        const [categories, dishes] = await Promise.all([api.getCategories(), api.getDishes()])
        if (this._destroyed) return
        this._dishesLoadErrorLogged = false
        this.applyDishes(dishes, categories, options.selectCategoryId || '')
      } catch (err) {
        if (!this._dishesLoadErrorLogged) {
          this._dishesLoadErrorLogged = true
          console.warn('[kitchen loadDishes]', err)
        }
      }
    },

    /* ============================ 订单展示 ============================ */

    applyOrders(orders) {
      const userMap = this._userMap || {}
      const list = (orders || []).map((order) => {
        const user = userMap[order.userName]
        const items = (order.items || []).map((item) => ({
          dishId: item.dishId,
          name: item.name,
          count: item.count,
        }))
        const isDone = order.status === ORDER_STATUS.DONE
        const rawDateKey = formatDateKey(order.dateKey) || formatDateKey(order.createTime)
        const dateKey = rawDateKey || UNKNOWN_DATE_KEY
        return Object.assign({}, order, {
          items,
          isDone,
          statusLabel: isDone ? '已完成' : '准备中',
          dateKey,
          dateLabel: formatDateGroupLabel(dateKey),
          timeText: formatDateTime(order.createTime),
          userEmoji: (user && user.emoji) || '🍽️',
          totalCount: items.reduce((sum, item) => sum + item.count, 0),
        })
      })

      // 新订单提醒：只在首次加载之后出现的新订单才提示
      if (this._knownOrderIds) {
        const hasNewPending = list.some(
          (order) => !order.isDone && !this._knownOrderIds[order.id]
        )
        if (hasNewPending) {
          wx.showToast({ title: '收到新订单啦～', icon: 'none' })
          if (typeof wx.vibrateShort === 'function') wx.vibrateShort({ type: 'light' })
        }
      }
      const known = {}
      list.forEach((order) => {
        known[order.id] = true
      })
      this._knownOrderIds = known
      this._orders = list

      const dateFilters = this.buildDateFilters(list)
      let activeDateKey = this.data.activeDateKey || 'all'
      if (!dateFilters.some((filter) => filter.key === activeDateKey)) activeDateKey = 'all'
      const totalDoneCount = list.filter((order) => order.isDone).length
      const activeOrderFilter = this.data.activeOrderFilter

      this.setData({
        orders: list,
        dateFilters,
        totalDoneCount,
      })
      this.applyOrderFilter(activeOrderFilter, list, activeDateKey)
    },

    buildDateFilters(list) {
      const counts = {}
      ;(list || []).forEach((order) => {
        const key = order.dateKey || UNKNOWN_DATE_KEY
        counts[key] = (counts[key] || 0) + 1
      })
      const keys = Object.keys(counts).sort((a, b) => {
        if (a === UNKNOWN_DATE_KEY) return 1
        if (b === UNKNOWN_DATE_KEY) return -1
        return b.localeCompare(a)
      })
      const filters = [{ key: 'all', label: '全部日期', count: (list || []).length }]
      keys.forEach((key) => {
        filters.push({ key, label: formatDateGroupLabel(key), count: counts[key] })
      })
      return filters
    },

    applyOrderFilter(filterKey, list, dateKey) {
      const source = list || this._orders || []
      const activeOrderFilter = filterKey || 'all'
      const activeDateKey = dateKey || this.data.activeDateKey || 'all'
      const dateFiltered = activeDateKey === 'all'
        ? source
        : source.filter((order) => order.dateKey === activeDateKey)

      let displayOrders = dateFiltered
      if (activeOrderFilter === ORDER_STATUS.PREPARING) {
        displayOrders = dateFiltered.filter((order) => !order.isDone)
      } else if (activeOrderFilter === ORDER_STATUS.DONE) {
        displayOrders = dateFiltered.filter((order) => order.isDone)
      }

      const preparing = dateFiltered.filter((order) => !order.isDone).length
      const done = dateFiltered.length - preparing
      const counts = { preparing, done, all: dateFiltered.length }
      const orderFilters = [
        { key: ORDER_STATUS.PREPARING, label: '待处理', count: preparing },
        { key: ORDER_STATUS.DONE, label: '已完成', count: done },
        { key: 'all', label: '全部', count: dateFiltered.length },
      ]

      this.setData({
        activeOrderFilter,
        activeDateKey,
        displayOrders,
        displayOrderGroups: groupOrdersByDate(displayOrders),
        orderCounts: counts,
        orderFilters,
        emptyOrderText: EMPTY_ORDER_TEXT[activeOrderFilter] || EMPTY_ORDER_TEXT.all,
      })
    },

    onOrderFilterChange(e) {
      const key = e.currentTarget.dataset.key
      if (!key || key === this.data.activeOrderFilter) return
      this.applyOrderFilter(key, null, this.data.activeDateKey)
    },

    onDateFilterChange(e) {
      const key = e.currentTarget.dataset.key || 'all'
      if (key === this.data.activeDateKey) return
      this.applyOrderFilter(this.data.activeOrderFilter, null, key)
    },

    async onMarkDone(e) {
      const rawId = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : ''
      const orderId = rawId == null ? '' : String(rawId)
      if (this._destroyed || !orderId || this._updatingOrder) return
      const order = (this._orders || []).find((item) => String(item.id) === orderId)
      if (!order || order.isDone) return

      this._updatingOrder = true
      try {
        const updated = await api.updateOrderStatus(orderId, ORDER_STATUS.DONE)
        if (this._destroyed) return
        // 数据层必须返回真正落库后的 done 状态，否则不弹成功提示
        if (!updated || updated.status !== ORDER_STATUS.DONE) {
          throw new Error('订单状态没有保存成功，请稍后重试')
        }
        // 已确认落库：先同步内存/界面，再重新拉取最新订单，避免等待期间仍显示准备中
        const confirmed = (this._orders || []).map((item) =>
          String(item.id) === orderId
            ? Object.assign({}, item, updated, { isDone: true, statusLabel: '已完成' })
            : item
        )
        this.applyOrders(confirmed)
        wx.showToast({ title: `「${updated.userName || order.userName || '小可爱'}」的订单完成啦～`, icon: 'none' })
        await this.loadOrders()
      } catch (err) {
        if (this._destroyed) return
        console.error('[kitchen onMarkDone] 标记完成失败', {
          orderId,
          errMsg: err && err.errMsg,
          errCode: err && err.errCode,
          message: err && err.message,
          raw: err,
        })
        // 更新失败 / 未落库：明确报错，并重新拉取真实状态（仍为准备中）
        wx.showToast({ title: (err && err.message) || '标记失败，请稍后再试', icon: 'none' })
        await this.loadOrders()
      } finally {
        this._updatingOrder = false
      }
    },

    /* ============================ 删除历史订单（仅已完成） ============================ */

    onDeleteOrder(e) {
      const orderId = e.currentTarget.dataset.id
      if (this._destroyed || this._deletingOrder || !orderId) return
      const order = (this._orders || []).find((item) => String(item.id) === String(orderId))
      if (!order || !order.isDone) return
      wx.showModal({
        title: '删除历史订单',
        content: `确定要删除 ${order.timeText} 这条已完成订单吗？删除后无法恢复哦～`,
        confirmText: '删除',
        confirmColor: '#E8737A',
        cancelText: '再想想',
        success: (res) => {
          if (res && res.confirm && !this._destroyed) this.confirmDeleteOrder(order)
        },
      })
    },

    async confirmDeleteOrder(order) {
      if (this._destroyed || this._deletingOrder || !order) return
      const id = String(order.id)
      this._deletingOrder = true
      try {
        await api.deleteOrder(id)
        if (this._destroyed) return
        forgetOrders([id])
        if (this._knownOrderIds) delete this._knownOrderIds[id]
        const remaining = (this._orders || []).filter((item) => String(item.id) !== id)
        this.applyOrders(remaining)
        wx.showToast({ title: '已删除', icon: 'none' })
        await this.loadOrders()
      } catch (err) {
        if (this._destroyed) return
        console.error('[kitchen confirmDeleteOrder] 删除订单失败', {
          orderId: id,
          errMsg: err && err.errMsg,
          errCode: err && err.errCode,
          message: err && err.message,
          raw: err,
        })
        wx.showToast({ title: (err && err.message) || '删除失败，请稍后再试', icon: 'none' })
      } finally {
        this._deletingOrder = false
      }
    },

    onClearDoneOrders() {
      if (this._destroyed || this._clearingDone || this._deletingOrder) return
      const doneOrders = (this._orders || []).filter((order) => order.isDone)
      if (!doneOrders.length) return
      wx.showModal({
        title: '清空已完成历史',
        content: `确定要清空 ${doneOrders.length} 条已完成订单吗？准备中的订单不会被删除哦～`,
        confirmText: '清空',
        confirmColor: '#E8737A',
        cancelText: '再想想',
        success: (res) => {
          if (res && res.confirm && !this._destroyed) this.confirmClearDoneOrders(doneOrders)
        },
      })
    },

    async confirmClearDoneOrders(doneOrders) {
      if (this._destroyed || this._clearingDone) return
      this._clearingDone = true
      try {
        const result = await api.clearDoneOrders()
        if (this._destroyed) return
        const ids = (doneOrders || []).map((order) => String(order.id))
        const idSet = {}
        ids.forEach((id) => {
          idSet[id] = true
          if (this._knownOrderIds) delete this._knownOrderIds[id]
        })
        forgetOrders(ids)
        const removed = (result && result.removed) || ids.length
        const remaining = (this._orders || []).filter((item) => !idSet[String(item.id)])
        this.applyOrders(remaining)
        wx.showToast({ title: `已清空 ${removed} 条历史订单`, icon: 'none' })
        await this.loadOrders()
      } catch (err) {
        if (this._destroyed) return
        console.error('[kitchen confirmClearDoneOrders] 清空已完成订单失败', {
          errMsg: err && err.errMsg,
          errCode: err && err.errCode,
          message: err && err.message,
          raw: err,
        })
        wx.showToast({ title: (err && err.message) || '清空失败，请稍后再试', icon: 'none' })
      } finally {
        this._clearingDone = false
      }
    },

    /* ============================ 菜品展示 ============================ */

    applyDishes(dishes, categories, selectCategoryId) {
      const categoryList = categories || this.data.categories
      const catMap = {}
      const categoryLabels = categoryList.map((cat) => {
        catMap[cat.id] = cat
        return `${cat.icon} ${cat.name}`
      })

      // 后厨列表按新菜在前展示
      const list = (dishes || [])
        .map((dish) => {
          const cat = catMap[dish.categoryId]
          return Object.assign({}, dish, {
            categoryName: cat ? cat.name : '未分类',
            categoryIcon: cat ? cat.icon : '🍽️',
          })
        })
        .reverse()

      const stats = this.calcStats(list)

      // 优先选中指定分类（如刚新增的分类），否则尽量保持原选中分类，被删除后回退到第一个
      const oldList = this.data.categories || []
      const oldSelected = oldList[this.data.form.categoryIndex]
      let categoryIndex = 0
      if (selectCategoryId) {
        const targetIndex = categoryList.findIndex((cat) => cat.id === selectCategoryId)
        categoryIndex = targetIndex >= 0 ? targetIndex : 0
      } else if (oldSelected) {
        const keepIndex = categoryList.findIndex((cat) => cat.id === oldSelected.id)
        categoryIndex = keepIndex >= 0 ? keepIndex : 0
      }
      if (categoryIndex < 0 || categoryIndex >= categoryList.length) categoryIndex = 0

      this._dishes = list
      this.setData({
        dishes: list,
        categories: categoryList,
        categoryLabels,
        stats,
        'form.categoryIndex': categoryIndex,
      })
    },

    calcStats(dishes) {
      return {
        total: dishes.length,
        inStock: dishes.filter((dish) => dish.inStock).length,
        soldOut: dishes.filter((dish) => !dish.inStock).length,
      }
    },

    /* ============================ 库存开关 / 删除 ============================ */

    async onToggleStock(e) {
      if (this._destroyed) return
      const dishId = e.currentTarget.dataset.id
      const inStock = e.detail.value
      try {
        const updated = await api.toggleDishStock(dishId, inStock)
        if (this._destroyed || !updated) return
        const dishes = this.data.dishes.map((dish) =>
          dish.id === updated.id ? Object.assign({}, dish, updated) : dish
        )
        this._dishes = dishes
        this.setData({ dishes, stats: this.calcStats(dishes) })
        wx.showToast({
          title: updated.inStock ? `「${updated.name}」有货啦～` : `「${updated.name}」已售罄`,
          icon: 'none',
        })
      } catch (err) {
        if (this._destroyed) return
        wx.showToast({ title: (err && err.message) || '操作失败', icon: 'none' })
        // 失败时重新拉取，把开关状态还原为真实数据
        this.loadDishes()
      }
    },

    onDeleteDish(e) {
      const dishId = e.currentTarget.dataset.id
      const dish = this.data.dishes.find((item) => item.id === dishId)
      if (!dish || this._destroyed) return

      wx.showModal({
        title: '删除菜品',
        content: `确定要删除「${dish.name}」吗？删除后无法恢复哦～`,
        confirmText: '删除',
        confirmColor: '#E8737A',
        cancelText: '再想想',
        success: async (res) => {
          if (!res.confirm || this._destroyed) return
          try {
            await api.deleteDish(dishId)
            if (this._destroyed) return
            wx.showToast({ title: '已删除', icon: 'none' })
          } catch (err) {
            if (this._destroyed) return
            console.error('[kitchen onDeleteDish] 删除菜品失败', {
              dishId,
              errMsg: err && err.errMsg,
              errCode: err && err.errCode,
              message: err && err.message,
              raw: err,
            })
            wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' })
          }
          this.loadDishes()
        },
      })
    },

    /* ============================ 一键导入示例菜单 ============================ */

    async onSeedDishes() {
      if (this._destroyed || this.data.seeding) return
      this.setData({ seeding: true })
      try {
        const result = await api.seedInitialDishes()
        if (this._destroyed) return
        const added = (result && result.added) || 0
        wx.showToast({
          title: added > 0 ? `已导入 ${added} 道示例菜～` : '菜单里已经有菜啦～',
          icon: 'none',
        })
        await this.loadDishes()
      } catch (err) {
        if (this._destroyed) return
        wx.showToast({ title: (err && err.message) || '导入失败，请稍后再试', icon: 'none' })
      }
      if (!this._destroyed) this.setData({ seeding: false })
    },

    /* ============================ 菜品分类管理 ============================ */

    openAddCategoryModal(fromForm) {
      if (this._destroyed || this._addingCategory) return
      wx.showModal({
        title: '新增分类',
        editable: true,
        placeholderText: '输入分类名，如：烧烤、面食、小甜水',
        confirmText: '保存',
        confirmColor: '#FF8FAB',
        cancelText: '再想想',
        success: (res) => {
          if (!res || !res.confirm || this._destroyed) return
          const name = String(res.content == null ? '' : res.content).trim()
          if (!name) {
            wx.showToast({ title: '先输入分类名称哦～', icon: 'none' })
            return
          }
          this.createCategory(name, !!fromForm)
        },
      })
    },

    onAddCategory() {
      this.openAddCategoryModal(false)
    },

    onAddCategoryFromForm() {
      this.openAddCategoryModal(true)
    },

    async createCategory(name, selectInForm) {
      if (this._destroyed || this._addingCategory) return
      this._addingCategory = true
      try {
        const created = await api.addCategory({ name })
        if (this._destroyed) return
        wx.showToast({ title: `已新增「${created.name}」分类～`, icon: 'none' })
        if (selectInForm) await this.loadDishes({ selectCategoryId: created.id })
        else await this.loadDishes()
      } catch (err) {
        if (this._destroyed) return
        console.error('[createCategory]', {
          errMsg: err && err.errMsg,
          errCode: err && err.errCode,
          message: err && err.message,
          raw: err,
        })
        wx.showToast({ title: (err && err.message) || '分类新增失败，请稍后再试', icon: 'none' })
      } finally {
        this._addingCategory = false
      }
    },

    onDeleteCategory(e) {
      const rawId = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : ''
      const categoryId = rawId == null ? '' : String(rawId)
      if (this._destroyed || !categoryId || this._deletingCategory) return
      const categories = this.data.categories || []
      const category = categories.find((cat) => String(cat.id) === categoryId)
      if (!category) return
      if (categories.length <= 1) {
        wx.showToast({ title: '至少保留一个分类哦～', icon: 'none' })
        return
      }

      const dishCount = (this.data.dishes || []).filter(
        (dish) => String(dish.categoryId) === categoryId
      ).length
      if (dishCount > 0) {
        wx.showModal({
          title: '还不能删除这个分类',
          content: `「${category.name}」下还有 ${dishCount} 道菜品，请先移动或删除菜品后再删除分类哦～`,
          showCancel: false,
          confirmText: '知道啦',
          confirmColor: '#FF8FAB',
        })
        return
      }

      wx.showModal({
        title: '删除分类',
        content: `确定要删除「${category.name}」这个分类吗？删除后无法恢复哦～`,
        confirmText: '删除',
        confirmColor: '#E8737A',
        cancelText: '再想想',
        success: (res) => {
          if (res && res.confirm && !this._destroyed) this.confirmDeleteCategory(category)
        },
      })
    },

    async confirmDeleteCategory(category) {
      if (this._destroyed || this._deletingCategory || !category) return
      this._deletingCategory = true
      try {
        await api.deleteCategory(category.id)
        if (this._destroyed) return
        wx.showToast({ title: `已删除「${category.name}」分类`, icon: 'none' })
        await this.loadDishes()
      } catch (err) {
        if (this._destroyed) return
        console.error('[deleteCategory]', {
          errMsg: err && err.errMsg,
          errCode: err && err.errCode,
          message: err && err.message,
          raw: err,
        })
        wx.showToast({ title: (err && err.message) || '分类删除失败，请稍后再试', icon: 'none' })
        await this.loadDishes()
      } finally {
        this._deletingCategory = false
      }
    },

    /* ============================ 新增 / 编辑菜品表单 ============================ */

    buildExistingImageTip(image) {
      const src = String(image || '')
      if (!src) return '还没选图，先用小饭碗默认图'
      if (src === api.DEFAULT_DISH_IMAGE) return '当前使用内置默认可爱图，可重新选图替换～'
      if (isTempImagePath(src)) return '当前图片是本地临时路径，重启/换设备后可能失效，建议重新选图上传～'
      if (/^cloud:\/\//i.test(src)) return '已上传到云端，另一台手机也能看到啦～'
      return this.data.isCloud ? '当前图片是本地路径，重启后可能失效，建议重新选图上传～' : '当前使用本地图片，仅本机可见～'
    },

    openForm() {
      if (this._destroyed || this.data.uploadingImage || this.data.saving) return
      this.setData({
        showForm: true,
        formMode: 'add',
        editingDishId: '',
        form: Object.assign({}, EMPTY_FORM),
      })
    },

    onEditDish(e) {
      if (this._destroyed || this.data.uploadingImage || this.data.saving) return
      const dishId = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : ''
      const dish = (this.data.dishes || []).find((item) => String(item.id) === String(dishId))
      if (!dish) {
        wx.showToast({ title: '菜品不存在或已被删除', icon: 'none' })
        return
      }
      const categories = this.data.categories || []
      let categoryIndex = categories.findIndex((cat) => String(cat.id) === String(dish.categoryId))
      if (categoryIndex < 0) categoryIndex = 0
      const image = dish.image || api.DEFAULT_DISH_IMAGE
      this._uploadSeq += 1 // 忽略可能残留的旧上传回调
      this.setData({
        showForm: true,
        formMode: 'edit',
        editingDishId: dish.id,
        uploadingImage: false,
        form: {
          name: dish.name || '',
          tag: dish.tag || '',
          desc: dish.desc || '',
          categoryIndex,
          image,
          inStock: dish.inStock !== false,
          imageFallback: false,
          imageFallbackType: '',
          imageSource: 'existing',
          originalImage: image,
          imageTip: this.buildExistingImageTip(image),
        },
      })
    },

    closeForm() {
      if (this.data.saving || this.data.uploadingImage) return
      this._uploadSeq += 1
      this.setData({
        showForm: false,
        formMode: 'add',
        editingDishId: '',
        uploadingImage: false,
        form: Object.assign({}, EMPTY_FORM),
      })
    },

    onFormInput(e) {
      const field = e.currentTarget.dataset.field
      if (!field) return
      this.setData({ [`form.${field}`]: e.detail.value })
    },

    onCategoryChange(e) {
      this.setData({ 'form.categoryIndex': Number(e.detail.value) || 0 })
    },

    onFormStockChange(e) {
      this.setData({ 'form.inStock': !!(e && e.detail && e.detail.value) })
    },

    showChooseResult(failInfo) {
      if (this._destroyed) return
      if (failInfo.cancel) {
        console.log('[onChooseImage] 用户取消选择图片', failInfo.raw)
        return
      }
      wx.showToast({ title: failInfo.toast, icon: 'none' })
    },

    onChooseImage() {
      if (this._destroyed || this.data.uploadingImage || !this.data.showForm) return
      const handleChosen = (res) => {
        if (this._destroyed) return
        const file = res && res.tempFiles && res.tempFiles[0]
        const tempFilePath =
          (file && (file.tempFilePath || file.path)) ||
          (res && res.tempFilePaths && res.tempFilePaths[0]) ||
          ''
        if (!tempFilePath) {
          const err = new Error('选择图片成功但未拿到临时文件路径')
          err.errCode = 'NO_TEMP_FILE_PATH'
          err.errMsg = 'chooseMedia/chooseImage 返回缺少 tempFilePath'
          console.error('[onChooseImage] 选择图片成功但未拿到临时文件路径', {
            stage: 'choose',
            errMsg: err.errMsg,
            errCode: err.errCode,
            res,
          })
          wx.showToast({ title: describeChooseImageError(err).toast, icon: 'none' })
          return
        }
        this.uploadChosenImage(tempFilePath)
      }
      const handleFail = (err) => {
        const failInfo = describeChooseImageError(err)
        if (failInfo.cancel) {
          console.log('[onChooseImage] 用户取消选择图片', errorInfo(err))
          return
        }
        console.error('[onChooseImage] 选择图片失败', Object.assign({ stage: 'choose' }, errorInfo(err)))
        this.showChooseResult(Object.assign({ raw: errorInfo(err) }, failInfo))
      }
      try {
        if (typeof wx.chooseMedia === 'function') {
          wx.chooseMedia({
            count: 1,
            mediaType: ['image'],
            sourceType: ['album', 'camera'],
            sizeType: ['compressed'],
            success: handleChosen,
            fail: handleFail,
          })
        } else if (typeof wx.chooseImage === 'function') {
          console.warn('[onChooseImage] 当前基础库不支持 wx.chooseMedia，降级使用 wx.chooseImage')
          wx.chooseImage({
            count: 1,
            sourceType: ['album', 'camera'],
            sizeType: ['compressed'],
            success: handleChosen,
            fail: handleFail,
          })
        } else {
          const err = new Error('当前环境不支持选择图片')
          err.errCode = 'CHOOSE_API_UNAVAILABLE'
          err.errMsg = err.message
          console.error('[onChooseImage] 选择图片 API 不可用', Object.assign({ stage: 'choose' }, errorInfo(err)))
          if (!this._destroyed) {
            if (this.data.formMode === 'edit' && this.data.form.image) {
              // 编辑已有菜品时保留当前图片，不误覆盖为默认图
              this.setData({ 'form.imageTip': '当前环境不支持选图，已保留当前图片～' })
              wx.showToast({ title: '当前环境不支持选图，已保留当前图片', icon: 'none' })
            } else {
              this.setData({
                'form.image': api.DEFAULT_DISH_IMAGE,
                'form.imageFallback': true,
                'form.imageFallbackType': 'default',
                'form.imageSource': 'default',
                'form.imageTip': '当前环境不支持选图，已先用默认可爱图保存，可随时重新选择～',
              })
              wx.showToast({ title: '当前环境不支持选图，已先用默认可爱图保存', icon: 'none' })
            }
          }
        }
      } catch (err) {
        const failInfo = describeChooseImageError(err)
        console.error('[onChooseImage] 调用选择图片接口异常', Object.assign({ stage: 'choose' }, errorInfo(err)))
        if (!this._destroyed) {
          wx.showToast({ title: failInfo.toast || '选择图片失败，请稍后重试', icon: 'none' })
        }
      }
    },

    async uploadChosenImage(tempFilePath) {
      if (this._destroyed || this.data.uploadingImage) return
      const token = ++this._uploadSeq
      const timeoutMs = CONFIG.IMAGE_UPLOAD_TIMEOUT || 15000
      const isCloud = !!this.data.isCloud
      this.setData({
        uploadingImage: true,
        'form.imageFallback': false,
        'form.imageFallbackType': '',
      })

      let timer = null
      try {
        const uploadPromise = Promise.resolve(api.uploadDishImage(tempFilePath))
        const timeoutPromise = new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            const err = new Error('图片上传超时')
            err.errCode = 'UPLOAD_TIMEOUT'
            err.errMsg = `uploadDishImage:fail timeout after ${timeoutMs}ms`
            reject(err)
          }, timeoutMs)
        })
        // 云开发：上传到云存储得到 fileID，另一台手机也能看到这张图
        const image = await Promise.race([uploadPromise, timeoutPromise])
        if (this._destroyed || token !== this._uploadSeq) return
        if (!image) {
          const err = new Error('图片上传失败：未返回图片地址')
          err.errCode = 'UPLOAD_EMPTY_RESULT'
          err.errMsg = err.message
          throw err
        }
        this.setData({
          'form.image': image,
          'form.imageSource': isCloud ? 'cloud' : 'local',
          'form.imageFallback': false,
          'form.imageFallbackType': '',
          'form.imageTip': isCloud
            ? '已上传到云端，另一台手机也能看到啦～'
            : '已保存到本机，仅本机可见～',
        })
        wx.showToast({ title: '图片上传成功～', icon: 'none' })
      } catch (err) {
        const info = Object.assign({ stage: 'upload', tempFilePath, isCloud }, errorInfo(err))
        const reason = describeUploadError(err, isCloud)
        // 首次失败会打印完整原因；同会话 RLS 已拒绝后的跳过不再重复刷 error 日志，降级提示保持不变
        const uploadSkipped = !!(err && (err.uploadSkipped || (err.raw && err.raw.uploadSkipped)))
        if (!uploadSkipped) {
          console.error('[onChooseImage] 图片上传失败，准备降级兜底', info)
        }
        if (this._destroyed || token !== this._uploadSeq) return

        const currentForm = this.data.form || {}
        // 编辑已有菜品且原图仍然有效：保留原图，避免把用户原来的好图覆盖成默认图
        const canKeepOriginal =
          this.data.formMode === 'edit' &&
          currentForm.image &&
          currentForm.image !== api.DEFAULT_DISH_IMAGE &&
          currentForm.imageFallbackType !== 'default' &&
          !isTempImagePath(currentForm.image)

        if (canKeepOriginal) {
          this.setData({
            'form.imageFallback': true,
            'form.imageFallbackType': 'kept',
            'form.imageTip': `${reason}，已保留原图，可稍后再换～`,
          })
          wx.showToast({ title: `${reason}，已保留原图`, icon: 'none' })
        } else if (!isCloud && tempFilePath) {
          // 本地降级模式：保留本次选择的本地临时路径，提示重启后可能失效
          this.setData({
            'form.image': tempFilePath,
            'form.imageSource': 'temp',
            'form.imageFallback': true,
            'form.imageFallbackType': 'temp',
            'form.imageTip': `${reason}，已先用本地临时图保存；重启小程序后可能失效，建议稍后重新选图～`,
          })
          wx.showToast({ title: `${reason}，已先用本地临时图保存（重启后可能失效）`, icon: 'none' })
        } else {
          // 云端模式：临时路径无法同步且重启失效，降级为内置默认可爱图
          this.setData({
            'form.image': api.DEFAULT_DISH_IMAGE,
            'form.imageSource': 'default',
            'form.imageFallback': true,
            'form.imageFallbackType': 'default',
            'form.imageTip': `${reason}，已先用默认可爱图保存，可随时重新选择～`,
          })
          wx.showToast({ title: `${reason}，已先用默认可爱图保存`, icon: 'none' })
        }
      } finally {
        if (timer) clearTimeout(timer)
        if (!this._destroyed && token === this._uploadSeq) {
          this.setData({ uploadingImage: false })
        }
      }
    },

    onRemoveImage() {
      if (this.data.uploadingImage) return
      this.setData({
        'form.image': '',
        'form.imageSource': '',
        'form.imageFallback': false,
        'form.imageFallbackType': '',
        'form.originalImage': '',
        'form.imageTip': '还没选图，先用小饭碗默认图',
      })
    },

    onFormImageError(e) {
      const src = this.data.form && this.data.form.image
      const detail = e && e.detail ? e.detail : {}
      console.warn('[kitchen] 表单预览图片加载失败，已切换为默认图', {
        src,
        errMsg: detail.errMsg,
      })
      if (this._destroyed || !src || src === api.DEFAULT_DISH_IMAGE) return
      this.setData({
        'form.image': api.DEFAULT_DISH_IMAGE,
        'form.imageSource': 'default',
        'form.imageFallback': true,
        'form.imageFallbackType': 'default',
        'form.imageTip': '图片加载失败，已先用默认可爱图保存，可重新选择～',
      })
    },

    onDishImageError(e) {
      const dishId = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : ''
      const detail = e && e.detail ? e.detail : {}
      if (!dishId || this._destroyed) return
      console.warn('[kitchen] 菜品图片加载失败，已切换为默认图', {
        dishId,
        errMsg: detail.errMsg,
      })
      const dishes = (this.data.dishes || []).map((dish) => {
        if (String(dish.id) !== String(dishId) || dish.image === api.DEFAULT_DISH_IMAGE) return dish
        return Object.assign({}, dish, { image: api.DEFAULT_DISH_IMAGE })
      })
      this._dishes = dishes
      this.setData({ dishes })
    },

    async submitForm() {
      if (this._destroyed || this.data.saving) return
      if (this.data.uploadingImage) {
        wx.showToast({ title: '图片还在上传中，稍等一下～', icon: 'none' })
        return
      }
      const { form, categories, formMode, editingDishId } = this.data
      const isEdit = formMode === 'edit'
      const name = String(form.name || '').trim()
      if (!name) {
        wx.showToast({ title: '先给菜品起个名字吧～', icon: 'none' })
        return
      }
      const category = categories[form.categoryIndex]
      if (!category) {
        wx.showToast({ title: '请选择所属分类', icon: 'none' })
        return
      }
      if (isEdit && !editingDishId) {
        wx.showToast({ title: '没找到要编辑的菜品，请刷新后重试', icon: 'none' })
        return
      }

      const payload = {
        name,
        categoryId: category.id,
        tag: String(form.tag || '').trim(),
        desc: String(form.desc || '').trim(),
        image: form.image || api.DEFAULT_DISH_IMAGE,
      }

      this.setData({ saving: true })
      try {
        if (isEdit) {
          payload.inStock = form.inStock !== false
          await api.updateDish(editingDishId, payload)
        } else {
          await api.addDish(payload)
        }
        if (this._destroyed) return
        this.setData({
          saving: false,
          showForm: false,
          formMode: 'add',
          editingDishId: '',
          uploadingImage: false,
          form: Object.assign({}, EMPTY_FORM),
        })
        wx.showToast({ title: isEdit ? '已保存修改～' : '上新成功～', icon: 'none' })
        await this.loadDishes()
      } catch (err) {
        if (this._destroyed) return
        console.error(isEdit ? '[kitchen submitForm] 编辑菜品失败' : '[kitchen submitForm] 新增菜品失败', Object.assign({
          formMode,
          editingDishId,
        }, errorInfo(err)))
        this.setData({ saving: false })
        wx.showToast({
          title: (err && err.message) || (isEdit ? '保存失败，请稍后再试' : '新增失败，请稍后再试'),
          icon: 'none',
        })
      }
    },

    /* ============================ 后厨口令 / 锁定 ============================ */

    onLock() {
      this.triggerEvent('lock')
    },

    onChangePasscode() {
      this.triggerEvent('change-passcode')
    },

    noop() {},
  },
})
