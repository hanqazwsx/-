/**
 * services/kitchenAuth.js —— 爸妈后厨口令与本地记住身份
 *
 * 说明：口令仅保存在本机缓存，是防止误触的「界面软门槛」，
 * 真正的数据权限由云数据库安全规则 / 云函数中的 openid 校验保证。
 */
const { storage } = require('./storage.js')
const { CONFIG } = require('./config.js')

const KEYS = {
  PASSCODE: 'kitchen_passcode',
  UNLOCKED: 'kitchen_unlocked',
}

function getPasscode() {
  const saved = storage.get(KEYS.PASSCODE, '')
  return saved ? String(saved) : CONFIG.KITCHEN_DEFAULT_PASSCODE
}

/** 校验口令；通过后在本机记住已解锁身份 */
function verifyPasscode(input) {
  const value = String(input == null ? '' : input).trim()
  if (!value) return false
  if (value !== getPasscode()) return false
  storage.set(KEYS.UNLOCKED, true)
  return true
}

function isUnlocked() {
  return storage.get(KEYS.UNLOCKED, false) === true
}

/** 锁定后厨：清除本机记住的身份 */
function lock() {
  storage.remove(KEYS.UNLOCKED)
}

function setPasscode(next) {
  const value = String(next == null ? '' : next).trim()
  if (!/^\d{3,6}$/.test(value)) throw new Error('口令需为 3~6 位数字')
  storage.set(KEYS.PASSCODE, value)
  return value
}

module.exports = {
  getPasscode,
  verifyPasscode,
  isUnlocked,
  lock,
  setPasscode,
}
