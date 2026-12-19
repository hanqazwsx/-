// pages/menu/menu.js —— 首页：点菜模式 / 爸妈后厨 双模式同页切换
// 所有分类、菜品、库存、订单、身份数据均来自 services/api.js，页面不写死任何业务数据
const api = require('../../services/api.js')
const kitchenAuth = require('../../services/kitchenAuth.js')
const { CONFIG } = require('../../services/config.js')
const { getSyncText, normalizeSyncState } = require('../../utils/sync.js')
const { detectNewlyDoneOrders, summarizeOrder } = require('../../services/orderNotify.js')

Page({
  data: {
    loading: true,
    submitting: false,
    defaultImage: api.DEFAULT_DISH_IMAGE,

    // 角色：'guest' 点菜模式 | 'mom' 爸妈后厨（爸爸/妈妈共用后厨入口）
    mode: 'guest',

    // 后厨口令弹窗
    passcodeVisible: false,
    passcodeMode: 'unlock', // 'unlock' 解锁 | 'set' 设置新口令
    passcodeInput: '',
    passcodeError: '',
    passcodeHint: '',

    // 点餐人身份切换（固定只有「小可爱」1 位，由数据层提供）
    users: [],
    currentUser: {},
    identityOpen: false,

    // 分类与菜品
    categories: [],
    activeCategoryId: '',
    activeCategoryName: '',
    displayDishes: [], // 当前分类菜品 + 已选数量 count

    // 购物车
    cart: [], // 持久化结构：[{ dishId, count }]
    cartList: [], // 展示结构：菜品信息 + count
    totalCount: 0,
    drawerOpen: false,
    remark: '',

    // 下单成功弹窗
    modalVisible: false,
    modalCount: 0,

    // 顶部轻量同步状态胶囊：同步中 / 重连中… / 轮询中（不再弹居中 Toast）
    syncState: 'syncing',
    syncText: '同步中',

    // 后厨做好啦弹窗（仅点菜模式小可爱端）
    doneModalVisible: false,
    doneModalOrder: null,
  },

  onLoad() {
    api.initMockData()
    this._unloaded = false
    this._loaded = false
    this._allDishes = []
    this._cartPersist = Promise.resolve()
    this._refreshSeq = 0
    this._orderRefreshSeq = 0
    this._dishesWatcher = null
    this._ordersWatcher = null
    this._categoriesWatcher = null
    this._watchStates = { dishes: 'syncing', orders: 'syncing', categories: 'syncing' }
    this._doneAlertQueue = []
    this._doneModalActive = false
    this._ordersLoadErrorLogged = false
    // 本机已记住后厨身份则直接进入爸妈后厨
    if (kitchenAuth.isUnlocked()) {
      this.setData({ mode: 'mom' })
    }
    this.bootstrap()
  },

  onShow() {
    this._unloaded = false
    if (this.data.mode === 'guest') {
      this.startGuestWatch()
      this.loadGuestOrders({ silent: true })
      if (this._loaded) this.refreshData()
    }
  },

  onHide() {
    this.stopGuestWatch()
    // 统一清理当前页（含后厨组件）所有活跃 watcher 与轮询 / 重试 / 去抖定时器
    api.closeAllWatchers()
    if (this._unloaded) return
    this.setData({ identityOpen: false, drawerOpen: false, passcodeVisible: false })
  },

  onUnload() {
    this._unloaded = true
    this._doneAlertQueue = []
    this._doneModalActive = false
    this.stopGuestWatch()
    api.closeAllWatchers()
  },

  /* ============================ 实时同步（点菜模式监听菜品） ============================ */

  startGuestWatch() {
    if (this._unloaded || this.data.mode !== 'guest') return
    if (!this._watchStates) {
      this._watchStates = { dishes: 'syncing', orders: 'syncing', categories: 'syncing' }
    }

    if (!this._dishesWatcher) {
      this._watchStates.dishes = 'syncing'
      this._dishesWatcher = api.watchDishes(
        () => {
          // 另一台手机改了菜品或库存：自动刷新当前菜单与购物车（静默刷新，不因轮询失败反复弹 Toast）
          if (!this._unloaded && this.data.mode === 'guest') this.refreshData({ silent: true })
        },
        null,
        (status) => this.handleWatchStatus('dishes', status)
      )
    }

    if (!this._ordersWatcher) {
      this._watchStates.orders = 'syncing'
      this._ordersWatcher = api.watchOrders(
        () => {
          // 另一台手机下单 / 后厨标记完成：拉取订单并检测 preparing → done
          if (!this._unloaded && this.data.mode === 'guest') this.loadGuestOrders({ silent: true })
        },
        null,
        (status) => this.handleWatchStatus('orders', status)
      )
    }

    if (!this._categoriesWatcher) {
      this._watchStates.categories = 'syncing'
      this._categoriesWatcher = api.watchCategories(
        () => {
          // 后厨新增 / 删除分类：点菜页左侧分类栏立即刷新
          if (!this._unloaded && this.data.mode === 'guest') this.refreshData({ silent: true })
        },
        null,
        (status) => this.handleWatchStatus('categories', status)
      )
    }

    this.applySyncState()
  },

  stopGuestWatch() {
    const dishesWatcher = this._dishesWatcher
    const ordersWatcher = this._ordersWatcher
    const categoriesWatcher = this._categoriesWatcher
    this._dishesWatcher = null
    this._ordersWatcher = null
    this._categoriesWatcher = null
    ;[dishesWatcher, ordersWatcher, categoriesWatcher].forEach((watcher) => {
      if (watcher && typeof watcher.close === 'function') {
        try {
          watcher.close()
        } catch (err) {
          /* 页面隐藏/卸载时监听可能已处于关闭态，忽略 */
        }
      }
    })
  },

  handleWatchStatus(scope, status) {
    if (this._unloaded || this.data.mode !== 'guest') return
    const state = normalizeSyncState(status && status.state)
    if (!this._watchStates) this._watchStates = {}
    this._watchStates[scope] = state
    this.applySyncState()
  },

  /** 合并 dishes / orders / categories 监听的降级状态：轮询中 > 重连中… > 同步中 */
  applySyncState() {
    if (this._unloaded || this.data.mode !== 'guest') return
    const states = Object.keys(this._watchStates || {}).map((key) => this._watchStates[key])
    let next = 'syncing'
    if (states.indexOf('polling') !== -1) next = 'polling'
    else if (states.indexOf('reconnecting') !== -1) next = 'reconnecting'
    if (next === this.data.syncState) return
    this.setData({ syncState: next, syncText: getSyncText(next) })
  },

  /* ============================ 后厨做完提醒（小可爱端） ============================ */

  async loadGuestOrders(options = {}) {
    if (this._unloaded || this.data.mode !== 'guest') return
    const seq = ++this._orderRefreshSeq
    try {
      const orders = await api.getOrders()
      if (seq !== this._orderRefreshSeq || this._unloaded || this.data.mode !== 'guest') return
      this._ordersLoadErrorLogged = false
      const newlyDone = detectNewlyDoneOrders(orders)
      if (newlyDone.length) this.notifyDoneOrders(newlyDone)
    } catch (err) {
      if (seq !== this._orderRefreshSeq || this._unloaded || this.data.mode !== 'guest') return
      // 轮询期间拉取失败只记一次日志，不反复弹 Toast / 刷屏
      if (!this._ordersLoadErrorLogged) {
        this._ordersLoadErrorLogged = true
        console.warn('[menu loadOrders]', err)
      }
    }
  },

  notifyDoneOrders(newlyDone) {
    if (this._unloaded || this.data.mode !== 'guest') return
    const summarized = newlyDone.map(summarizeOrder)
    this._doneAlertQueue = this._doneAlertQueue.concat(summarized)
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
    if (this._unloaded || this.data.mode !== 'guest') return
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

  /* ============================ 数据加载 ============================ */

  async bootstrap() {
    this.setData({ loading: true })
    try {
      const [users, currentUser, categories] = await Promise.all([
        api.getUsers(),
        api.getCurrentUser(),
        api.getCategories(),
      ])
      if (this._unloaded) return
      const activeCategoryId = categories.length ? categories[0].id : ''
      // 下拉列表直接展示数据层提供的点餐人（name + roleLabel）
      this.setData({
        users,
        currentUser,
        categories,
        activeCategoryId,
        activeCategoryName: this.findCategoryName(categories, activeCategoryId),
      })
      await this.refreshData({ isFirst: true })
    } catch (err) {
      if (this._unloaded) return
      this.setData({ loading: false })
      wx.showToast({ title: (err && err.message) || '菜单加载失败，请稍后再试', icon: 'none' })
    }
    this._loaded = true
  },

  async refreshData(options = {}) {
    const { currentUser } = this.data
    if (!currentUser || !currentUser.id) return
    const seq = ++this._refreshSeq
    try {
      const [dishes, rawCart, categories] = await Promise.all([
        api.getDishes(),
        api.getCart(currentUser.id),
        api.getCategories(),
      ])
      // 只采纳最后一次请求的结果，避免实时刷新与手动操作乱序
      if (seq !== this._refreshSeq || this._unloaded) return

      let activeCategoryId = this.data.activeCategoryId
      if (categories.length && !categories.some((cat) => cat.id === activeCategoryId)) {
        activeCategoryId = categories[0].id
      } else if (!categories.length) {
        activeCategoryId = ''
      }

      // 与最新菜品数据对账：已删除 / 已售罄的菜自动移出购物车
      const { cart, removed } = this.reconcileCart(rawCart, dishes)
      if (removed) {
        this.persistCart(cart, currentUser.id)
        wx.showToast({ title: '有菜品已售罄或下架，已为您移出购物车', icon: 'none' })
      }

      this.applyView(dishes, cart, activeCategoryId, categories)
      this.setData({ loading: false })
    } catch (err) {
      if (seq !== this._refreshSeq || this._unloaded) return
      if (options.silent) return
      this.setData({ loading: false })
      if (!options.isFirst) console.error('[refreshData]', err)
      wx.showToast({ title: (err && err.message) || '菜单刷新失败', icon: 'none' })
    }
  },

  findCategoryName(categories, categoryId) {
    const category = (categories || []).find((cat) => cat.id === categoryId)
    return category ? category.name : ''
  },

  reconcileCart(rawCart, dishes) {
    const dishMap = {}
    dishes.forEach((dish) => {
      dishMap[dish.id] = dish
    })
    const cart = []
    let removed = false
    ;(Array.isArray(rawCart) ? rawCart : []).forEach((item) => {
      const dish = dishMap[item.dishId]
      const count = Math.floor(Number(item.count) || 0)
      if (!dish || !dish.inStock || count <= 0) {
        removed = true
        return
      }
      cart.push({ dishId: dish.id, count })
    })
    return { cart, removed }
  },

  /** 根据菜品与购物车计算展示数据并写入 data */
  applyView(dishes, cart, activeCategoryId, categories) {
    const categoryList = categories || this.data.categories
    this._allDishes = dishes

    const dishMap = {}
    dishes.forEach((dish) => {
      dishMap[dish.id] = dish
    })
    const cartMap = {}
    cart.forEach((item) => {
      cartMap[item.dishId] = item.count
    })

    const displayDishes = dishes
      .filter((dish) => dish.categoryId === activeCategoryId)
      .map((dish) => Object.assign({}, dish, { count: cartMap[dish.id] || 0 }))

    const cartList = cart
      .map((item) => {
        const dish = dishMap[item.dishId]
        return dish ? Object.assign({}, dish, { count: item.count }) : null
      })
      .filter(Boolean)

    const totalCount = cart.reduce((sum, item) => sum + item.count, 0)

    this.setData({
      categories: categoryList,
      activeCategoryId,
      activeCategoryName: this.findCategoryName(categoryList, activeCategoryId),
      displayDishes,
      cart,
      cartList,
      totalCount,
      drawerOpen: this.data.drawerOpen && totalCount > 0,
    })
  },

  /** 串行化写入，避免快速连点时本地缓存写入乱序 */
  persistCart(cart, userId) {
    const payload = cart.map((item) => ({ dishId: item.dishId, count: item.count }))
    this._cartPersist = this._cartPersist
      .then(() => api.saveCart(userId, payload))
      .catch((err) => console.error('[persistCart]', err))
    return this._cartPersist
  },

  /* ============================ 角色切换 / 爸妈后厨口令 ============================ */

  onSwitchMode(e) {
    const mode = e.currentTarget.dataset.mode
    if (!mode || mode === this.data.mode) return
    if (mode === 'mom') {
      if (kitchenAuth.isUnlocked()) {
        this.enterMomMode()
      } else {
        this.openPasscode('unlock')
      }
      return
    }
    this.switchToGuest()
  },

  enterMomMode() {
    this.stopGuestWatch()
    this._orderRefreshSeq += 1
    this._doneAlertQueue = []
    this._doneModalActive = false
    this.setData({
      mode: 'mom',
      identityOpen: false,
      drawerOpen: false,
      passcodeVisible: false,
      passcodeInput: '',
      passcodeError: '',
      doneModalVisible: false,
      doneModalOrder: null,
    })
    this.scrollToTop()
  },

  switchToGuest() {
    this.setData({
      mode: 'guest',
      identityOpen: false,
      drawerOpen: false,
      modalVisible: false,
    })
    this.scrollToTop()
    this.startGuestWatch()
    this.loadGuestOrders({ silent: true })
    if (this._loaded) this.refreshData()
  },

  onKitchenLock() {
    kitchenAuth.lock()
    this.switchToGuest()
    wx.showToast({ title: '后厨已锁定', icon: 'none' })
  },

  onKitchenChangePasscode() {
    this.openPasscode('set')
  },

  openPasscode(mode) {
    const isDefault = kitchenAuth.getPasscode() === CONFIG.KITCHEN_DEFAULT_PASSCODE
    this.setData({
      passcodeVisible: true,
      passcodeMode: mode,
      passcodeInput: '',
      passcodeError: '',
      passcodeHint:
        mode === 'unlock'
          ? isDefault
            ? `首次使用默认口令：${CONFIG.KITCHEN_DEFAULT_PASSCODE}，进入后可在后厨修改`
            : '请输入后厨口令'
          : '口令为 3~6 位数字，仅保存在本机',
    })
  },

  onPasscodeInput(e) {
    this.setData({ passcodeInput: e.detail.value, passcodeError: '' })
  },

  closePasscode() {
    this.setData({ passcodeVisible: false, passcodeInput: '', passcodeError: '' })
  },

  submitPasscode() {
    const { passcodeMode, passcodeInput } = this.data
    const value = String(passcodeInput == null ? '' : passcodeInput).trim()

    if (passcodeMode === 'set') {
      if (!value) {
        this.setData({ passcodeError: '先输入新口令哦～' })
        return
      }
      try {
        kitchenAuth.setPasscode(value)
      } catch (err) {
        this.setData({ passcodeError: (err && err.message) || '口令格式不对哦' })
        return
      }
      this.setData({ passcodeVisible: false, passcodeInput: '', passcodeError: '' })
      wx.showToast({ title: '新口令设置成功～', icon: 'none' })
      return
    }

    if (!value) {
      this.setData({ passcodeError: '先输入口令哦～' })
      return
    }
    if (kitchenAuth.verifyPasscode(value)) {
      wx.showToast({ title: '后厨解锁成功～', icon: 'none' })
      this.enterMomMode()
    } else {
      this.setData({ passcodeError: '口令不对哦，再想想～' })
    }
  },

  scrollToTop() {
    if (this._unloaded) return
    if (typeof wx.pageScrollTo === 'function') {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    }
  },

  /* ============================ 分类切换 ============================ */

  onSelectCategory(e) {
    const id = e.currentTarget.dataset.id
    if (!id || id === this.data.activeCategoryId) return
    this.applyView(this._allDishes, this.data.cart, id)
  },

  /** 菜品图片失效（如历史数据存了已过期的本地临时路径）时兜底为内置默认图 */
  onDishImageError(e) {
    const dishId = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : ''
    const detail = e && e.detail ? e.detail : {}
    if (!dishId || this._unloaded) return
    console.warn('[menu] 菜品图片加载失败，已切换为默认图', {
      dishId,
      errMsg: detail.errMsg,
    })
    const fallback = api.DEFAULT_DISH_IMAGE
    const replace = (list, idKey) =>
      (list || []).map((item) => {
        if (String(item[idKey]) !== String(dishId) || item.image === fallback) return item
        return Object.assign({}, item, { image: fallback })
      })
    this._allDishes = replace(this._allDishes, 'id')
    this.setData({
      displayDishes: replace(this.data.displayDishes, 'id'),
      cartList: replace(this.data.cartList, 'dishId'),
    })
  },

  /* ============================ 购物车操作 ============================ */

  changeDishCount(dishId, delta) {
    const dishes = this._allDishes || []
    const dish = dishes.find((item) => item.id === dishId)
    if (!dish) return
    if (delta > 0 && !dish.inStock) {
      wx.showToast({ title: '这道菜卖光啦~', icon: 'none' })
      return
    }

    const cart = this.data.cart.map((item) => Object.assign({}, item))
    const target = cart.find((item) => item.dishId === dishId)
    if (target) {
      target.count += delta
      if (target.count <= 0) cart.splice(cart.indexOf(target), 1)
    } else if (delta > 0) {
      cart.push({ dishId, count: delta })
    }

    this.applyView(dishes, cart, this.data.activeCategoryId)
    this.persistCart(cart, this.data.currentUser.id)
  },

  onAddDish(e) {
    this.changeDishCount(e.currentTarget.dataset.id, 1)
  },

  onMinusDish(e) {
    this.changeDishCount(e.currentTarget.dataset.id, -1)
  },

  onTapDishCard(e) {
    const id = e.currentTarget.dataset.id
    const dish = (this._allDishes || []).find((item) => item.id === id)
    if (dish && !dish.inStock) {
      wx.showToast({ title: '这道菜卖光啦~', icon: 'none' })
    }
  },

  toggleDrawer() {
    if (!this.data.totalCount) {
      wx.showToast({ title: '先选几道喜欢的菜吧～', icon: 'none' })
      return
    }
    this.setData({ drawerOpen: !this.data.drawerOpen })
  },

  closeDrawer() {
    this.setData({ drawerOpen: false })
  },

  onClearCart() {
    if (!this.data.totalCount) return
    wx.showModal({
      title: '清空购物车',
      content: '确定要把选好的菜都清空吗？',
      confirmText: '清空',
      confirmColor: '#F2708F',
      cancelText: '再想想',
      success: (res) => {
        if (!res.confirm) return
        this.applyView(this._allDishes, [], this.data.activeCategoryId)
        this.persistCart([], this.data.currentUser.id)
      },
    })
  },

  onRemarkInput(e) {
    this.setData({ remark: e.detail.value })
  },

  /* ============================ 提交订单 ============================ */

  async onSubmitOrder() {
    const { submitting, cart, totalCount, currentUser, remark } = this.data
    if (submitting) return
    if (!cart.length) {
      wx.showToast({ title: '先选几道喜欢的菜吧～', icon: 'none' })
      return
    }

    this.setData({ submitting: true })
    try {
      await api.createOrder({
        userName: currentUser.name,
        items: cart.map((item) => ({ dishId: item.dishId, count: item.count })),
        remark,
      })
      if (this._unloaded) return
      // 下单成功：展示自定义可爱风弹窗
      this.setData({
        submitting: false,
        drawerOpen: false,
        modalVisible: true,
        modalCount: totalCount,
      })
    } catch (err) {
      if (this._unloaded) return
      this.setData({ submitting: false })
      wx.showToast({ title: (err && err.message) || '下单失败，再试一次吧', icon: 'none' })
      // 可能是菜品刚被售罄/下架，刷新一次与数据对齐
      this.refreshData()
    }
  },

  /** 弹窗确认按钮：关闭弹窗并清空购物车 */
  onModalConfirm() {
    const userId = this.data.currentUser.id
    this.setData({
      modalVisible: false,
      drawerOpen: false,
      remark: '',
    })
    this.applyView(this._allDishes, [], this.data.activeCategoryId)
    // 串行到购物车写入队列末尾，避免与刚点的加购互相覆盖
    this._cartPersist = this._cartPersist
      .then(() => api.clearCart(userId))
      .catch((err) => console.error('[clearCart]', err))
  },

  /* ============================ 身份切换 ============================ */

  toggleIdentity() {
    this.setData({ identityOpen: !this.data.identityOpen })
  },

  closeIdentity() {
    this.setData({ identityOpen: false })
  },

  async onSelectUser(e) {
    const userId = e.currentTarget.dataset.id
    if (!userId) return
    if (this.data.currentUser && userId === this.data.currentUser.id) {
      this.setData({ identityOpen: false })
      return
    }
    try {
      const user = await api.setCurrentUser(userId)
      if (this._unloaded) return
      this.setData({
        currentUser: user,
        identityOpen: false,
        drawerOpen: false,
        remark: '',
      })
      await this.refreshData()
      if (this._unloaded) return
      wx.showToast({ title: `已切换为${user.name}`, icon: 'none' })
    } catch (err) {
      if (this._unloaded) return
      this.setData({ identityOpen: false })
      wx.showToast({ title: (err && err.message) || '切换失败', icon: 'none' })
    }
  },

  noop() {},
})
