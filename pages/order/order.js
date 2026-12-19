// pages/order/order.js —— 订单页：实时查看已点菜单与状态
// 所有订单、身份数据均通过 services/api.js 动态获取，页面不写死任何订单数据
// 实时同步：监听 orders 集合，另一台手机下单或爸妈后厨标记完成后本机自动刷新
const api = require('../../services/api.js')
const {
  formatDateTime,
  formatDateKey,
  formatDateGroupLabel,
  groupOrdersByDate,
  UNKNOWN_DATE_KEY,
} = require('../../utils/format.js')
const { getSyncText, normalizeSyncState } = require('../../utils/sync.js')
const {
  detectNewlyDoneOrders,
  summarizeOrder,
  forgetOrders,
} = require('../../services/orderNotify.js')

Page({
  data: {
    loading: true,
    orders: [], // 全部订单（已附加展示字段）
    displayOrders: [], // 当前筛选下要展示的订单
    filters: [],
    counts: { all: 0, preparing: 0, done: 0 },
    activeFilter: 'all',

    // 日期筛选 + 按日期分组（旧订单无 dateKey 时由 createTime 推导）
    dateFilters: [{ key: 'all', label: '全部日期', count: 0 }],
    activeDateKey: 'all',
    orderGroups: [],
    totalDoneCount: 0,

    // 顶部轻量同步状态胶囊：同步中 / 重连中… / 轮询中（不再弹居中 Toast）
    syncState: 'syncing',
    syncText: '同步中',

    // 后厨做好啦：顶部横幅 + 弹窗 + 刚做好的订单卡片高亮
    doneBannerVisible: false,
    doneBannerSummary: '',
    doneModalVisible: false,
    doneModalOrder: null,
  },

  onLoad() {
    api.initMockData()
    this._unloaded = false
    this._navigating = false
    this._orders = []
    this._refreshSeq = 0
    this._ordersWatcher = null
    this._highlightDoneIds = {}
    this._doneAlertQueue = []
    this._doneModalActive = false
    this._deletingOrder = false
    this._clearingDone = false
    this.setData({
      filters: [
        { key: 'all', label: '全部', count: 0 },
        { key: api.ORDER_STATUS.PREPARING, label: '准备中', count: 0 },
        { key: api.ORDER_STATUS.DONE, label: '已完成', count: 0 },
      ],
    })
  },

  onShow() {
    this._unloaded = false
    this._navigating = false
    // 每次进入 / 切回订单页都实时从 api.getOrders() 刷新，并订阅实时变更
    this.startOrdersWatch()
    this.loadOrders()
  },

  onHide() {
    this._navigating = false
    this.stopOrdersWatch()
    // 统一清理所有活跃 watcher 与轮询 / 重试 / 去抖定时器
    api.closeAllWatchers()
  },

  onUnload() {
    this._unloaded = true
    this._navigating = false
    this._doneAlertQueue = []
    this._doneModalActive = false
    this.stopOrdersWatch()
    api.closeAllWatchers()
  },

  /* ============================ 实时同步 ============================ */

  startOrdersWatch() {
    if (this._unloaded || this._ordersWatcher) return
    this._ordersWatcher = api.watchOrders(
      () => {
        // 另一台手机下单 / 爸妈后厨标记完成：自动刷新订单列表
        if (!this._unloaded) this.loadOrders({ silent: true })
      },
      null,
      (status) => this.handleWatchStatus(status)
    )
  },

  stopOrdersWatch() {
    const watcher = this._ordersWatcher
    this._ordersWatcher = null
    if (watcher && typeof watcher.close === 'function') {
      try {
        watcher.close()
      } catch (err) {
        /* 页面隐藏/卸载时监听可能已关闭，忽略 */
      }
    }
  },

  handleWatchStatus(status) {
    if (this._unloaded) return
    const state = normalizeSyncState(status && status.state)
    if (state === this.data.syncState) return
    this.setData({ syncState: state, syncText: getSyncText(state) })
  },

  /* ============================ 数据加载 ============================ */

  async loadOrders(options = {}) {
    if (this._unloaded) return
    const seq = ++this._refreshSeq
    try {
      const [orders, users] = await Promise.all([api.getOrders(), api.getUsers()])
      if (seq !== this._refreshSeq || this._unloaded) return
      const userMap = {}
      users.forEach((user) => {
        userMap[user.name] = user
      })

      // 检测本次拉取中 preparing → done 的订单（首次历史 done 不弹；已提醒过的不重复弹）
      const newlyDone = detectNewlyDoneOrders(orders)
      if (newlyDone.length) this.handleNewlyDoneOrders(newlyDone)

      const list = orders.map((order) => this.decorateOrder(order, userMap))
      const dateFilters = this.buildDateFilters(list)
      let activeDateKey = this.data.activeDateKey || 'all'
      if (!dateFilters.some((filter) => filter.key === activeDateKey)) activeDateKey = 'all'

      this._orders = list
      this.setData({
        loading: false,
        orders: list,
        dateFilters,
        totalDoneCount: list.filter((order) => order.isDone).length,
      })
      this.applyOrderFilters(this.data.activeFilter, activeDateKey, list)
    } catch (err) {
      if (seq !== this._refreshSeq || this._unloaded) return
      this.setData({ loading: false })
      if (!options.silent) {
        console.error('[loadOrders]', err)
        wx.showToast({ title: (err && err.message) || '订单加载失败，请稍后再试', icon: 'none' })
      }
    }
  },

  decorateOrder(order, userMap) {
    const user = userMap[order.userName]
    const isDone = order.status === api.ORDER_STATUS.DONE
    const items = Array.isArray(order.items) ? order.items : []
    const totalCount = items.reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    const id = order && order.id != null ? String(order.id) : ''
    const rawDateKey = formatDateKey(order.dateKey) || formatDateKey(order.createTime)
    const dateKey = rawDateKey || UNKNOWN_DATE_KEY
    return Object.assign({}, order, {
      items,
      isDone,
      justDone: !!this._highlightDoneIds[id],
      statusLabel: isDone ? '已完成' : '准备中',
      dateKey,
      dateLabel: formatDateGroupLabel(dateKey),
      timeText: formatDateTime(order.createTime),
      userEmoji: user && user.emoji ? user.emoji : '🍽️',
      totalCount,
    })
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

  /* ============================ 后厨做好啦提醒 ============================ */

  handleNewlyDoneOrders(newlyDone) {
    if (this._unloaded) return
    const summarized = newlyDone.map(summarizeOrder)
    if (!summarized.length) return

    const nextHighlight = Object.assign({}, this._highlightDoneIds)
    summarized.forEach((item) => {
      if (item.id) nextHighlight[item.id] = true
    })
    this._highlightDoneIds = nextHighlight

    const summaryText = summarized
      .map((item) => item.summary)
      .filter(Boolean)
      .join('；')

    this._doneAlertQueue = this._doneAlertQueue.concat(summarized)
    this.setData({
      doneBannerVisible: true,
      doneBannerSummary: summaryText,
    })
    if (!this._doneModalActive) this.showNextDoneModal()
    if (typeof wx.vibrateShort === 'function') {
      try {
        wx.vibrateShort({ type: 'medium' })
      } catch (err) {
        /* 部分机型不支持震动，忽略 */
      }
    }
  },

  showNextDoneModal() {
    if (this._unloaded) return
    if (!this._doneAlertQueue.length) {
      this._doneModalActive = false
      this.setData({ doneModalVisible: false, doneModalOrder: null })
      return
    }
    this._doneModalActive = true
    const next = this._doneAlertQueue.shift()
    this.setData({ doneModalVisible: true, doneModalOrder: next })
  },

  onDoneModalConfirm() {
    if (this._unloaded) return
    this.showNextDoneModal()
  },

  onDismissDoneBanner() {
    if (this._unloaded) return
    this._highlightDoneIds = {}
    const list = (this._orders || []).map((order) =>
      Object.assign({}, order, { justDone: false })
    )
    this._orders = list
    this.setData({
      doneBannerVisible: false,
      doneBannerSummary: '',
      orders: list,
    })
    this.applyFilter(this.data.activeFilter, list)
  },

  applyOrderFilters(statusKey, dateKey, list) {
    const source = list || this._orders || []
    const activeStatus = statusKey || 'all'
    const activeDateKey = dateKey || 'all'
    const dateFiltered = activeDateKey === 'all'
      ? source
      : source.filter((order) => order.dateKey === activeDateKey)

    let displayOrders = dateFiltered
    if (activeStatus === api.ORDER_STATUS.PREPARING) {
      displayOrders = dateFiltered.filter((order) => !order.isDone)
    } else if (activeStatus === api.ORDER_STATUS.DONE) {
      displayOrders = dateFiltered.filter((order) => order.isDone)
    }

    const counts = {
      all: dateFiltered.length,
      preparing: dateFiltered.filter((order) => !order.isDone).length,
      done: dateFiltered.filter((order) => order.isDone).length,
    }
    const baseFilters = this.data.filters.length
      ? this.data.filters
      : [
          { key: 'all', label: '全部', count: 0 },
          { key: api.ORDER_STATUS.PREPARING, label: '准备中', count: 0 },
          { key: api.ORDER_STATUS.DONE, label: '已完成', count: 0 },
        ]
    const filters = baseFilters.map((filter) =>
      Object.assign({}, filter, { count: counts[filter.key] || 0 })
    )

    this.setData({
      activeFilter: activeStatus,
      activeDateKey,
      displayOrders,
      orderGroups: groupOrdersByDate(displayOrders),
      counts,
      filters,
    })
  },

  applyFilter(filterKey, list) {
    this.applyOrderFilters(filterKey || 'all', this.data.activeDateKey, list)
  },

  onFilterChange(e) {
    const key = e.currentTarget.dataset.key
    if (!key || key === this.data.activeFilter) return
    this.applyOrderFilters(key, this.data.activeDateKey)
  },

  onDateFilterChange(e) {
    const key = e.currentTarget.dataset.key || 'all'
    if (key === this.data.activeDateKey) return
    this.applyOrderFilters(this.data.activeFilter, key)
  },

  /* ============================ 删除历史订单（仅已完成） ============================ */

  onDeleteOrder(e) {
    const orderId = e.currentTarget.dataset.id
    if (this._unloaded || this._deletingOrder || !orderId) return
    const order = (this._orders || []).find((item) => String(item.id) === String(orderId))
    if (!order || !order.isDone) return
    wx.showModal({
      title: '删除历史订单',
      content: `确定要删除 ${order.timeText} 这条已完成订单吗？删除后无法恢复哦～`,
      confirmText: '删除',
      confirmColor: '#E8737A',
      cancelText: '再想想',
      success: (res) => {
        if (res && res.confirm && !this._unloaded) this.confirmDeleteOrder(order)
      },
    })
  },

  async confirmDeleteOrder(order) {
    if (this._unloaded || this._deletingOrder || !order) return
    const id = String(order.id)
    this._deletingOrder = true
    try {
      await api.deleteOrder(id)
      if (this._unloaded) return
      forgetOrders([id])
      this.removeOrdersFromMemory([id])
      wx.showToast({ title: '已删除', icon: 'none' })
      await this.loadOrders({ silent: true })
    } catch (err) {
      if (this._unloaded) return
      console.error('[order confirmDeleteOrder] 删除订单失败', {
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
    if (this._unloaded || this._clearingDone || this._deletingOrder) return
    const doneOrders = (this._orders || []).filter((order) => order.isDone)
    if (!doneOrders.length) return
    wx.showModal({
      title: '清空已完成历史',
      content: `确定要清空 ${doneOrders.length} 条已完成订单吗？准备中的订单不会被删除哦～`,
      confirmText: '清空',
      confirmColor: '#E8737A',
      cancelText: '再想想',
      success: (res) => {
        if (res && res.confirm && !this._unloaded) this.confirmClearDoneOrders(doneOrders)
      },
    })
  },

  async confirmClearDoneOrders(doneOrders) {
    if (this._unloaded || this._clearingDone) return
    this._clearingDone = true
    try {
      const result = await api.clearDoneOrders()
      if (this._unloaded) return
      const ids = (doneOrders || []).map((order) => String(order.id))
      forgetOrders(ids)
      const removed = (result && result.removed) || ids.length
      this.removeOrdersFromMemory(ids)
      wx.showToast({ title: `已清空 ${removed} 条历史订单`, icon: 'none' })
      await this.loadOrders({ silent: true })
    } catch (err) {
      if (this._unloaded) return
      console.error('[order confirmClearDoneOrders] 清空已完成订单失败', {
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

  /** 删除后先本地移除，避免等待网络刷新时卡片仍逗留 */
  removeOrdersFromMemory(ids) {
    const idSet = {}
    ;(ids || []).forEach((id) => {
      idSet[String(id)] = true
    })
    const list = (this._orders || []).filter((order) => !idSet[String(order.id)])
    const highlight = {}
    Object.keys(this._highlightDoneIds || {}).forEach((id) => {
      if (!idSet[id]) highlight[id] = true
    })
    this._highlightDoneIds = highlight
    this._doneAlertQueue = (this._doneAlertQueue || []).filter((item) => !idSet[String(item.id)])
    if (this.data.doneModalOrder && idSet[String(this.data.doneModalOrder.id)]) {
      this._doneModalActive = false
      this.showNextDoneModal()
    }
    const dateFilters = this.buildDateFilters(list)
    let activeDateKey = this.data.activeDateKey || 'all'
    if (!dateFilters.some((filter) => filter.key === activeDateKey)) activeDateKey = 'all'
    this._orders = list
    this.setData({
      orders: list,
      dateFilters,
      totalDoneCount: list.filter((order) => order.isDone).length,
      doneBannerVisible: false,
      doneBannerSummary: '',
    })
    this.applyOrderFilters(this.data.activeFilter, activeDateKey, list)
  },

  goMenu() {
    // 防止页面已销毁 / 极速连点时重复 switchTab 触发 routeDone（webviewId not found）
    if (this._unloaded || this._navigating) return
    if (typeof getCurrentPages === 'function') {
      const pages = getCurrentPages()
      const top = pages && pages.length ? pages[pages.length - 1] : null
      if (!top || top.route !== 'pages/order/order') return
    }
    this._navigating = true
    wx.switchTab({
      url: '/pages/menu/menu',
      success: () => {
        this._navigating = false
      },
      fail: () => {
        this._navigating = false
      },
    })
  },
})
