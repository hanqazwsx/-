/**
 * services/config.js —— 数据层配置
 */
const CONFIG = {
  // 数据源：
  //   'cloud' 微信云开发数据库（dishes / orders / categories 集合），双机多人实时同步
  //   'mock'  本地 Mock + Storage，仅单机离线演示 / 无云环境时使用
  PROVIDER: 'cloud',

  // 云开发环境 ID（必填）：微信开发者工具 → 云开发 → 环境设置 → 复制「环境 ID」，形如 cloud1-xxxxxxxx
  //   填入后：云数据库读写 + watch 实时同步（双端同步）正常启用
  //   留空 / 格式无效：跳过 watch（避免 -402002 / empty addr），云数据库按默认环境读写并自动使用轻量轮询同步
  //   注意：watch 遇到 -402002 / empty addr 或重试耗尽时，仍会自动降级为 WATCH_POLL_INTERVAL 轮询
  //   本项为全项目统一云环境来源：数据库 / 实时监听 / 云函数 / 云存储上传（wx.cloud.uploadFile 的 config.env）都读取这里
  //   菜品图片上传：CLOUD_ENV_ID 为空时跳过云存储上传，明确提示「未配置云环境」并降级为内置默认可爱图，不阻断新增/编辑菜品
  //   云存储上传失败时：编辑已有菜品保留原图；新增菜品在云端模式降级为内置默认可爱图；本地 Mock 降级模式保留本地临时路径并提示重启后可能失效
  //   后厨云函数：调用 updateOrderStatus 前必须填写本项并显式传给 wx.cloud.callFunction，
  //   否则容易报 -404011（invalid env / unknown callId）；留空时会直接给出中文配置提示而不发起调用
  CLOUD_ENV_ID: 'additional-mandrill-d7blb7457748',

  // 云数据库集合名称
  COLLECTIONS: {
    DISHES: 'dishes',
    ORDERS: 'orders',
    CATEGORIES: 'categories',
  },

  // 后厨写操作云函数名称（更新订单状态 / 删单 / 清空已完成 / 编辑菜品 / 删菜）
  // 云函数内使用服务端权限操作 orders / dishes，避免被「仅创建者可修改」的集合权限拦截；
  // 编辑菜品同样走该云函数的 updateDish action，避免跨账号无法修改他人创建的菜品
  CLOUD_ADMIN_FUNCTION: 'updateOrderStatus',

  // 菜品图片上传云函数名称：客户端先压缩图片并转 base64，再由云函数使用服务端权限写入云存储，
  // 绕开客户端存储桶 RLS 拒绝；云函数未部署或失败时自动使用压缩 base64 / 本地可用路径兜底
  CLOUD_DISH_UPLOAD_FUNCTION: 'uploadDishImage',

  // 压缩参数与兜底 base64 上限（字符数，约 420KB）：超过上限时回退为本地可用路径，避免单条记录过大
  CLOUD_DISH_IMAGE_QUALITY: 35,
  CLOUD_DISH_IMAGE_MAX_WIDTH: 800,
  CLOUD_DISH_INLINE_MAX_BASE64: 420 * 1024,

  // 菜品图片存储桶名称（CloudBase 控制台已创建存储桶 dishes；RLS 策略按 bucket_id = 'dishes' 配置）
  CLOUD_DISH_BUCKET: 'dishes',

  // 云存储中菜品图片目录 / 桶内路径前缀（cloudPath 必须带上桶名前缀：dishes/<时间戳>_<随机数>.<扩展名>）
  // 若此处写成 'dishes'、'dishes/' 或子目录 'dishes/images'，适配器都会规范化为以 <桶名>/ 开头的唯一路径，不会重复前缀
  CLOUD_DISH_IMAGE_DIR: 'dishes/',

  // 单张菜品图片上传超时（毫秒）：超时后明确提示并按模式降级（云端默认图 / 编辑保留原图 / 本地临时图），不阻断保存
  IMAGE_UPLOAD_TIMEOUT: 15000,

  // Mock 模式模拟网络延迟（毫秒）
  MOCK_DELAY: 120,

  // watch 变更去抖（毫秒）
  WATCH_DEBOUNCE: 200,

  // 非致命 watch 错误的最大重试次数（超过后同样降级为轮询）
  WATCH_MAX_RETRY: 5,

  // watch 不可用 / 重试耗尽后的轻量轮询间隔（毫秒）
  WATCH_POLL_INTERVAL: 4000,

  // 爸妈后厨默认口令（进入后可在后厨内修改；仅保存在本机，属界面软门槛）
  KITCHEN_DEFAULT_PASSCODE: '520',

  // 分页查询每页条数（小程序端单次 get 上限为 20）
  PAGE_SIZE: 20,

  // 单个集合最多拉取条数（三人家庭使用绰绰有余）
  MAX_FETCH: 200,
}

// 订单状态枚举（页面统一引用，避免散落魔法字符串）
const ORDER_STATUS = {
  PREPARING: 'preparing',
  DONE: 'done',
}

module.exports = {
  CONFIG,
  ORDER_STATUS,
}
