/**
 * utils/sync.js —— 同步状态展示工具
 * 数据层 watch 状态：syncing 实时监听中 / reconnecting 短暂重连中 / polling 轻量轮询中
 * 页面只显示不遮挡内容的顶部状态胶囊，不再弹居中 Toast。
 */
const SYNC_TEXT = {
  syncing: '同步中',
  reconnecting: '重连中…',
  polling: '轮询中',
}

function normalizeSyncState(state) {
  return SYNC_TEXT[state] ? state : 'syncing'
}

function getSyncText(state) {
  return SYNC_TEXT[normalizeSyncState(state)]
}

module.exports = {
  SYNC_TEXT,
  normalizeSyncState,
  getSyncText,
}
