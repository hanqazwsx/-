/**
 * services/storage.js —— 本地缓存封装（统一异常捕获）
 * 仅用于本机偏好（当前点餐人、购物车、后厨解锁标记等），共享业务数据走云数据库。
 */
const storage = {
  get(key, fallback = null) {
    try {
      const value = wx.getStorageSync(key)
      if (value === '' || value === undefined || value === null) return fallback
      return value
    } catch (err) {
      console.error('[storage.get]', key, err)
      return fallback
    }
  },
  set(key, value) {
    try {
      wx.setStorageSync(key, value)
      return true
    } catch (err) {
      console.error('[storage.set]', key, err)
      return false
    }
  },
  remove(key) {
    try {
      wx.removeStorageSync(key)
    } catch (err) {
      console.error('[storage.remove]', key, err)
    }
  },
  keys() {
    try {
      const info = wx.getStorageInfoSync()
      return (info && info.keys) || []
    } catch (err) {
      console.error('[storage.keys]', err)
      return []
    }
  },
}

module.exports = { storage }
