// app.js
const api = require('./services/api.js')
const { CONFIG } = require('./services/config.js')

App({
  onLaunch() {
    // 云开发模式：由数据服务层统一校验 wx.cloud 与 env 并初始化（页面不直接接触 wx.cloud）
    // 填入 services/config.js 的 CLOUD_ENV_ID 后：云数据库读写 + watch 实时同步同时生效；
    // 未填或 watch 创建失败时，数据层会自动降级为轻量轮询，不影响双端数据同步
    if (CONFIG.PROVIDER === 'cloud') {
      const ready = api.initCloud()
      if (!ready) {
        console.error('[app] 云开发初始化失败，请检查 services/config.js 的 CLOUD_ENV_ID 与基础库版本')
      }
    }
    // Mock 模式会在此注入初始数据；云开发模式仅校正本机点餐人身份
    api.initMockData()
  },
})
