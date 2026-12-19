# 三人小馆 🍓

一个为家庭三人场景设计的微信小程序：**小可爱点菜，爸妈在后厨看单、做菜、管菜单**。基于原生微信小程序 + 微信云开发（云数据库、云存储、云函数）实现，双手机可实时同步订单、菜品与库存。

> 本文档内容基于当前仓库的真实目录、代码与配置整理；其中菜品图片上传部分以当前 `services/cloudAdapter.js` 的实际逻辑（云函数优先 + 自动兜底）为准。

---

## 1. 项目简介

- **定位**：家庭三人点菜与后厨协作小程序。点餐端固定为「小可爱」一人（副标题「干饭食客」，🍓）；后厨端为「爸妈后厨」，爸爸、妈妈共用同一入口与权限。
- **视觉风格**：奶油米白 + 樱花粉 + 焦糖色系可爱风。
  - 奶油米白背景：`#FFF9F2`
  - 樱花粉主色：`#FF8FAB`（强调/按下 `#F2708F`，浅粉 `#FFD6E0`）
  - 焦糖棕主文字：`#5A3E36`（次要文字 `#9E8279`）
  - 售罄置灰：`#E2D8D8`，并叠加倾斜「已售罄」印章
  - 主题变量集中定义在 `app.wxss` 的 `page` 选择器中。
- **架构约定**：
  - 页面与组件**不直接**调用 `wx.cloud`、`wx.request` 或本地 Storage，也不写死任何菜品 / 分类 / 库存 / 订单数据。
  - 所有业务数据统一经数据服务门面 `services/api.js` 获取；`services/api.js` 根据 `CONFIG.PROVIDER` 选择 `cloudAdapter`（默认，云开发）或 `mockAdapter`（本地 Storage 演示）。
  - 本机 Storage 仅保存偏好类数据：当前点餐人、购物车、后厨口令与解锁状态、订单完成提醒去重状态。
- **当前配置**：
  - AppID：`wxb6864e6710d9a959`（`project.config.json`）
  - 数据源：`PROVIDER: 'cloud'`（`services/config.js`）
  - 当前联调云环境：`additional-mandrill-d7blb7457748`（`CONFIG.CLOUD_ENV_ID`）
  - 云函数根目录：`cloudfunctions/`

---

## 2. 核心功能清单

以下均对应当前代码已实现的能力。

### 2.1 双角色切换（点菜模式 / 爸妈后厨）

- 点菜页（`pages/menu/menu`）顶部提供「🍽️ 点菜模式 / 🍳 爸妈后厨」切换胶囊。
- 点餐模式：顶部身份胶囊固定显示「小可爱 · 干饭食客 🍓」，可展开下拉确认身份；购物车、下单均归属「小可爱」。
- 爸妈后厨：
  - 首次进入需输入后厨口令（默认 `520`，保存在本机 `kitchen_passcode`），支持在后厨内修改为 3~6 位数字口令。
  - 解锁状态保存在本机 `kitchen_unlocked`，杀进程重进后仍保持；可点「锁定后厨」回到点菜模式并清除解锁标记。
  - 口令仅作为界面软门槛，用于区分角色与防误触，**不是安全边界**。

### 2.2 点菜下单与成功弹窗

- 左侧分类导航（白色选中卡片 + 樱花粉指示条），右侧菜品卡片列表。
- 有货菜品支持 `+` 加购与 `− 数量 +` 步进器；售罄菜品置灰、图片灰度、显示「已售罄」印章并禁用加购。
- 底部悬浮购物车条与抽屉：支持增减份数、一键清空（二次确认）、填写备注「给大厨捎句话」（最多 50 字）。
- 提交按钮文案为「选好啦，开吃！」；调用 `api.createOrder` 写入云数据库 `orders`（状态 `preparing`，记录 `dateKey` 与毫秒时间戳 `createTime`）。
- 下单成功后展示自定义组件 `success-modal`：
  - 主文案严格为：**「点菜成功小可爱，马上为您准备」**
  - 副文案：`已通知大厨，共 X 道美味～`（X 为总份数）
  - 按钮：**「好哒，等投喂」**
  - 配图：`assets/images/cat_chef.png`
- 确认弹窗后清空购物车、抽屉与备注。
- 菜品售罄或被删除时，购物车自动对账移出并提示「有菜品已售罄或下架，已为您移出购物车」。
- 图片加载失败时展示默认图 `assets/images/default_dish.png`，不改写数据库中的原图地址。

### 2.3 订单日期展示 / 筛选、删除历史订单、标记已完成

- 订单页（`pages/order/order`，标题「干饭记录」）：
  - 状态筛选：全部 / 准备中 / 已完成；顶部显示总单数。
  - 日期筛选：全部日期 + 各日期（`YYYY-MM-DD`、今天、昨天）计数；订单按日期倒序分组展示。
  - 新订单写入 `dateKey`；历史旧订单没有 `dateKey` 时由 `createTime` 自动推导。
  - 订单卡片展示点餐人（🍓 小可爱）、下单时间、状态、菜品明细、备注、总份数。
  - 准备中订单显示「大厨正在努力烹饪中～」；已完成订单显示「已投喂完成 🎉」，可单条「删除」。
  - 支持「清空已完成」（二次确认，仅删除 `done` 订单，不影响准备中订单）。
  - 删除后会同步清理本地订单提醒去重记录（`orderNotify.forgetOrders`）并刷新列表。
- 爸妈后厨订单区（`components/kitchen-dashboard`）：
  - 展示「今日后厨 🍳」「共 N 单 · 待处理 M 单」，支持按状态（待处理 / 已完成 / 全部）与日期筛选、按日期分组、单删已完成订单与「清空已完成」。
  - 点击「标记已完成」经云函数 `updateOrderStatus` 将订单状态更新为 `done`，校验返回结果后提示「「小可爱」的订单完成啦～」并刷新。
  - 首次加载后若出现新的待处理订单，轻提示「收到新订单啦～」并触发轻微震动（`wx.vibrateShort({ type: 'light' })`）。
- 做完提醒小可爱：
  - 点菜页与订单页通过 `services/orderNotify.js` 比对订单状态变化，仅识别 `preparing → done` 且此前未提醒过的订单；首次见到的历史已完成订单不会误弹。
  - 触发 `components/done-modal` 弹窗（「🍽️ 后厨出餐啦」「小可爱，你的菜做好啦，快来吃呀～」+ 菜品摘要 + 「好哒，马上开吃」），同时调用 `wx.vibrateShort({ type: 'medium' })` 震动提醒。
  - 订单页同时显示顶部完成横幅并高亮对应订单卡片。
  - 已提醒订单 ID 持久化在本机（限 200 条），避免重复弹窗；仅在前台或回到前台时提醒，**微信订阅消息后台推送尚未实现**。

### 2.4 菜品新增 / 编辑、库存切换、自由新增分类、图片上传与兜底

- 后厨菜品管理（`components/kitchen-dashboard`）：
  - 统计「全部 / 有货 / 已售罄」；菜品卡片展示图片、名称、标签、所属分类、简介、库存开关、编辑与删除按钮。
  - 新增 / 编辑共用底部表单：名称（≤20 字）、所属分类 picker、口味标签（≤6 字）、简介（≤30 字）、菜品图片；编辑模式额外显示「当前库存」开关，并回填原字段。
  - 编辑保存经云函数 `updateOrderStatus` 的 `updateDish` action 执行，只允许修改白名单字段 `name / categoryId / desc / tag / inStock / image`。
  - 删除菜品有二次确认，删除后同步清理本机购物车中的该菜品。
  - 菜品为空时提供「一键导入示例菜单」（`api.seedInitialDishes`，按同名跳过已有菜品）。
- 库存切换：拨动库存开关调用 `api.toggleDishStock`，提示「「菜名」有货啦～ / 已售罄」；另一端点菜页实时置灰或恢复。
- 自由新增分类：
  - 分类保存在 `categories` 集合；集合为空时首次读取会自动初始化 5 个默认分类：热菜 🍳、凉菜 🥗、主食 🍚、汤品 🥣、甜品饮品 🧋（固定 `_id` 为 `cat_1` ~ `cat_5`）。
  - 后厨分类管理条与新增菜品表单内均可「＋ 新增分类」；支持删除空分类（至少保留一个分类；分类下仍有菜品时禁止删除并提示）。
  - 已存在自定义分类时不会再用默认分类覆盖。
- 菜品图片上传（当前实现，见 `services/cloudAdapter.js` 的 `uploadDishImage`）：
  1. 选择图片前优先使用 `wx.chooseMedia`（不支持时降级 `wx.chooseImage`）；用户取消不报错，权限被拒时提示到设置中开启相册权限。
  2. 上传前先按三档参数压缩（800px/质量 35 → 600px/质量 20 → 480px/质量 12），并读取压缩结果为 base64。
  3. **优先调用云函数 `uploadDishImage`**：由服务端使用 `cloud.uploadFile` 写入 `dishes/<时间戳>_<随机数>.<扩展名>`，成功返回 `cloud://` fileID 并写入菜品 `image`。
  4. 云函数未部署 / 调用失败 / 服务端写入失败时，若已有压缩 base64 且未超过上限（`CLOUD_DISH_INLINE_MAX_BASE64 = 420 * 1024` 字符），自动返回 `data:image/...;base64,...` 作为菜品 `image`，保证新增 / 编辑可保存。
  5. 读不到 base64 或 base64 超限时，回退旧的客户端 `wx.cloud.uploadFile` 上传（`cloudPath` 规范化为 `dishes/...`）。
  6. 客户端上传仍失败（如存储桶 RLS 拒绝）时，最终返回压缩后的本地可用路径作为兜底。
  7. 同类失败在同一会话内只提示一次（`console.warn`），不重复刷错误；RLS 拒绝会做会话级标记，避免反复请求。
  8. 图片加载失败时页面与表单均回退默认图 `assets/images/default_dish.png`，不改写数据库。
  9. 新增 / 编辑保存时若未选图则使用 `api.DEFAULT_DISH_IMAGE`；图片上传超时为 `CONFIG.IMAGE_UPLOAD_TIMEOUT = 15000ms`。

### 2.5 云数据库实时监听（watch）与自动降级轻量轮询

- `services/cloudAdapter.js` 提供 `watchDishes / watchOrders / watchCategories`，底层为 `collection.watch()`：
  - 监听回调仅作为「数据有变更」信号，去抖 200ms（`WATCH_DEBOUNCE`）后由页面重新拉取全量数据，保证排序与分页一致。
  - 非致命错误最多重试 5 次（`WATCH_MAX_RETRY`）；致命错误或重试耗尽后，自动关闭 watcher 并降级为 4000ms（`WATCH_POLL_INTERVAL`）轻量轮询。
  - 一旦确认当前基础库会话的 watch 建连不可用（如 `-402002` / `empty addr`），本次会话后续监听直接走轮询，不再重复发起 `initWatch`。
  - `watch` 失败与降级全程**静默处理**：不弹 Toast / Modal，仅通过顶部同步胶囊（同步中 / 重连中… / 轮询中，定义在 `utils/sync.js`）和 `console.warn` 提示。
- 页面在 `onHide` / `onUnload` / 组件 `detached` 时安全关闭监听并清理轮询 / 重试 / 去抖定时器，`api.closeAllWatchers()` 幂等；切回页面时重新拉取并恢复监听。
- 数据量与分页：单次 `get` 每页 20 条（`PAGE_SIZE`），适配器自动用 `skip/limit` 拉取全量，单集合上限 `MAX_FETCH = 200`。

---

## 3. 真实目录结构与关键文件说明

```text
三人小馆/
├── app.js                       # 应用入口：初始化云开发（cloud 模式）与 Mock/身份数据
├── app.json                     # 页面路由（menu/order）、窗口与 tabBar 配置
├── app.wxss                     # 全局可爱风主题变量与通用样式
├── project.config.json          # 小程序项目配置：AppID、cloudfunctionRoot 等
├── project.private.config.json  # 开发者工具私有配置
├── sitemap.json                 # 小程序索引配置
├── .gitignore
├── README.md                    # 本文档
├── 联调自检清单.md               # 详细联调自检步骤（图片上传降级段落为旧版描述，以代码/本 README 为准）
├── code_artifact.md             # 早期开发规格文档（历史参考）
│
├── assets/
│   ├── icons/                   # tabBar 图标：tab-menu / tab-order 及 active 版本
│   │   ├── tab-menu.png / tab-menu-active.png
│   │   ├── tab-order.png / tab-order-active.png
│   │   └── tab-admin.png / tab-admin-active.png   # 旧「商家」Tab 遗留图标，当前未引用
│   └── images/
│       ├── cat_chef.png         # 下单成功弹窗小猫厨师插画
│       ├── default_dish.png     # 菜品默认图 / 图片加载失败兜底
│       └── empty_cart.png       # 空购物车插画
│
├── cloud/
│   ├── dishes-rls-dev.sql       # 联调期存储桶 dishes 的 RLS 策略（上线前必须收紧）
│   └── seed/
│       └── dishes.json          # 12 条示例菜品（JSON Lines），可导入 dishes 集合
│
├── cloudfunctions/
│   ├── updateOrderStatus/
│   │   ├── index.js             # 后厨写操作云函数（服务端权限）
│   │   └── package.json         # wx-server-sdk ~4.0.3
│   └── uploadDishImage/
│       ├── index.js             # 菜品图片服务端上传云函数
│       └── package.json         # wx-server-sdk ~4.0.3
│
├── components/
│   ├── success-modal/           # 下单成功可爱风弹窗（.js/.json/.wxml/.wxss）
│   ├── done-modal/              # 后厨做完提醒弹窗
│   └── kitchen-dashboard/       # 爸妈后厨面板：订单管理 + 菜品管理 + 分类管理
│
├── mock/
│   └── initData.js              # 唯一内置业务数据源：默认用户、5 个分类、12 道示例菜、默认图常量
│
├── pages/
│   ├── menu/                    # 点菜页（点菜模式 + 爸妈后厨同页切换）
│   ├── order/                   # 订单页（干饭记录）
│   ├── index/                   # 原模板页面，保留但未在 app.json 注册
│   └── logs/                    # 原模板页面，保留但未在 app.json 注册
│
├── services/
│   ├── api.js                   # 数据服务门面：按 PROVIDER 分发、错误归一化
│   ├── config.js                # 全局配置：环境 ID、集合名、云函数名、watch/上传参数
│   ├── cloudAdapter.js          # 云开发适配器：数据库读写、云函数、上传、watch/轮询降级
│   ├── mockAdapter.js           # 本地 Storage 适配器：与 cloudAdapter 同签名，用于离线演示
│   ├── storage.js               # 本机 Storage 安全封装
│   ├── kitchenAuth.js           # 后厨口令校验与解锁状态（本地软门槛）
│   └── orderNotify.js           # 新完成订单检测与提醒去重
│
└── utils/
    ├── format.js                # 日期键、时间展示、订单按日期分组
    ├── sync.js                  # 同步状态文案（同步中 / 重连中… / 轮询中）
    └── util.js                  # 原模板时间格式化工具
```

> 根目录另有一个 0 字节的 `git` 空文件，与项目代码无关。

### 关键文件职责

#### 根目录与配置

- **`app.js`**：`onLaunch` 时若 `CONFIG.PROVIDER === 'cloud'` 则调用 `api.initCloud()`，失败打印 `[app] 云开发初始化失败...`；随后调用 `api.initMockData()`（Mock 模式播种演示数据，云模式仅校正本机点餐人身份）。
- **`app.json`**：只注册 `pages/menu/menu` 与 `pages/order/order`；tabBar 两项「点菜」「订单」；`style: v2`、`componentFramework: glass-easel`、`lazyCodeLoading: requiredComponents`；窗口与导航栏背景 `#FFF9F2`。
- **`project.config.json`**：`appid: wxb6864e6710d9a959`、`cloudfunctionRoot: "cloudfunctions/"`、`libVersion: "trial"`、`compileType: "miniprogram"`，开启 ES6 / 增强编译等。
- **`app.wxss`**：定义主题 CSS 变量、卡片 / 主按钮 / 标签等通用样式。

#### 数据服务层（`services/`、`utils/`、`mock/`）

- **`services/config.js`**：全部可调参数与配置来源，关键项如下：
  - `PROVIDER: 'cloud'`（可改为 `'mock'` 回退本地演示）
  - `CLOUD_ENV_ID: 'additional-mandrill-d7blb7457748'`
  - `COLLECTIONS: { DISHES: 'dishes', ORDERS: 'orders', CATEGORIES: 'categories' }`
  - `CLOUD_ADMIN_FUNCTION: 'updateOrderStatus'`
  - `CLOUD_DISH_UPLOAD_FUNCTION: 'uploadDishImage'`
  - `CLOUD_DISH_IMAGE_QUALITY: 35`、`CLOUD_DISH_IMAGE_MAX_WIDTH: 800`、`CLOUD_DISH_INLINE_MAX_BASE64: 420 * 1024`
  - `CLOUD_DISH_BUCKET: 'dishes'`、`CLOUD_DISH_IMAGE_DIR: 'dishes/'`
  - `IMAGE_UPLOAD_TIMEOUT: 15000`、`WATCH_DEBOUNCE: 200`、`WATCH_MAX_RETRY: 5`、`WATCH_POLL_INTERVAL: 4000`
  - `KITCHEN_DEFAULT_PASSCODE: '520'`、`PAGE_SIZE: 20`、`MAX_FETCH: 200`
  - 导出 `ORDER_STATUS = { PREPARING: 'preparing', DONE: 'done' }`
- **`services/api.js`**：页面唯一数据入口。导出 `PROVIDER`、`ORDER_STATUS`、`DEFAULT_DISH_IMAGE`，以及：
  - 初始化：`initCloud`、`initMockData`、`resetMockData`
  - 分类：`getCategories`、`addCategory`、`deleteCategory`
  - 菜品：`getDishes`、`addDish`、`updateDish`、`deleteDish`、`toggleDishStock`、`seedInitialDishes`
  - 订单：`getOrders`、`createOrder`、`updateOrderStatus`、`deleteOrder`、`clearDoneOrders`
  - 图片：`uploadDishImage`
  - 监听：`watchDishes`、`watchOrders`、`watchCategories`、`closeAllWatchers`
  - 用户与购物车：`getUsers`、`getCurrentUser`、`setCurrentUser`、`getCart`、`saveCart`、`clearCart`
  - 统一错误归一化：保留中文 `message` 与 `errCode` / `errMsg` / `raw`，对云函数未部署（`-504002` / `-501005`）、环境错误（`-404011` / `-501000` / `invalid env`）、权限不足（`-502003`）、集合不存在（`-502005`）、网络超时等做中文翻译；`removeDishFromCarts` 在删菜后清理本机购物车。
- **`services/cloudAdapter.js`**：云开发适配器核心，约 1500 行：
  - `initCloud` 校验并规范化环境 ID；相同配置不重复初始化，切换环境时重置上传会话标记。
  - 数据库查询统一把 `_id` 归一化为 `id`；`createTime` 统一为毫秒数字；自动分页拉取。
  - 订单创建、菜品新增、分类增删、库存切换为客户端文档写入；后厨写操作统一经 `callAdminFunction` 调用 `updateOrderStatus`。
  - `uploadDishImage`：压缩 → 云函数优先 → base64 data URI 兜底 → 客户端云存储 → 本地压缩路径兜底；`classifyUploadError` 对 RLS（`-501000`）归类为 `CLOUD_STORAGE_RLS_DENIED`。
  - `watchCollection`：实现去抖刷新、重试、安全关闭、会话级降级与轮询回退。
- **`services/mockAdapter.js`**：本地 Storage 适配器，方法与 `cloudAdapter` 同签名，支持 Mock 模式演示。
- **`services/storage.js`**：封装 `wx.getStorageSync / setStorageSync / removeStorageSync / getStorageInfoSync` 并统一 `try/catch`。
- **`services/kitchenAuth.js`**：`getPasscode / verifyPasscode / isUnlocked / lock / setPasscode`；口令 3~6 位数字，仅保存本机 `kitchen_passcode` 与 `kitchen_unlocked`。
- **`services/orderNotify.js`**：`detectNewlyDoneOrders` 只识别从未提醒过的 `preparing → done` 订单；首次见到的已完成历史不提醒；`lastNotifiedDoneOrderIds` 最多保留 200 条；提供 `formatOrderSummary`、`summarizeOrder`、`forgetOrders`。
- **`utils/format.js`**：`toTimestamp`、`formatDateKey`（本地 `YYYY-MM-DD`）、`formatDateTime`、`formatTime`、`formatDateGroupLabel`（今天/昨天/`YYYY-MM-DD`/未知日期）、`groupOrdersByDate`（按日期倒序分组，未知日期置后）。
- **`utils/sync.js`**：`SYNC_TEXT = { syncing: '同步中', reconnecting: '重连中…', polling: '轮询中' }` 及状态归一化辅助函数。
- **`utils/util.js`**：保留原模板 `formatTime`。
- **`mock/initData.js`**：内置默认用户（仅 `user_cute` 小可爱 / 干饭食客 / 🍓）、默认图路径、5 个默认分类、12 道示例菜品（含 2 道售罄）、2 条 Mock 初始订单；注释明确页面禁止写死业务数据。

#### 页面与组件

- **`pages/menu/menu`**：
  - 同页双模式 `mode: 'guest' | 'mom'`；点菜模式包含身份胶囊、分类导航、菜品卡片、购物车抽屉、下单成功弹窗、后厨口令弹窗、同步状态胶囊、做完提醒弹窗。
  - 后厨模式内嵌 `kitchen-dashboard` 组件。
  - 页面注册组件：`success-modal`、`done-modal`、`kitchen-dashboard`。
  - 生命周期 `onHide` / `onUnload` 停止监听并调用 `api.closeAllWatchers()`。
- **`pages/order/order`**：
  - 标题「干饭记录」，状态筛选、日期筛选与按日期分组、订单卡片、删除 / 清空已完成、完成横幅与 `done-modal`、空状态「去点菜」（`switchTab` 防重复导航）。
  - 注册 `done-modal`；`onHide` / `onUnload` 清理 watch。
- **`components/success-modal`**：props `visible`、`count`；固定文案与 `cat_chef.png`；确认触发 `confirm`；遮罩阻止滚动穿透。
- **`components/done-modal`**：props `visible`、`order`；展示「🍽️ 后厨出餐啦」「小可爱，你的菜做好啦，快来吃呀～」、菜品摘要与「好哒，马上开吃」按钮。
- **`components/kitchen-dashboard`**：
  - 订单区与菜品区完全由组件管理；自身监听 orders / dishes / categories，`attached` 首次加载并启动监听，`detached` / `hide` 停止，`show` 重新拉取并恢复监听。
  - 订单操作、菜品表单、分类管理、图片选择与上传均通过 `services/api.js` 完成。
  - 图片选择使用 `wx.chooseMedia`（降级 `wx.chooseImage`），上传前设置 loading，以 `Promise.race` 应用 `CONFIG.IMAGE_UPLOAD_TIMEOUT` 超时；成功后 Toast「图片上传成功～」，失败走明确中文提示与降级。

#### 云函数与云端资源

- **`cloudfunctions/updateOrderStatus/index.js`**：
  - `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，依赖 `wx-server-sdk ~4.0.3`。
  - 按 `action` 分发：`updateOrderStatus`、`deleteOrder`、`clearDoneOrders`、`updateDish`、`deleteDish`。
  - 可选环境变量 `KITCHEN_OPENIDS`（逗号分隔 openid 白名单；未配置时不限制，便于联调）。
  - 字段白名单 `ALLOWED_DISH_FIELDS = ['name', 'categoryId', 'desc', 'tag', 'inStock', 'image']`；订单状态仅允许 `preparing` / `done`；仅已完成订单可删除；写后回读校验。
  - 返回统一结构：成功 `{ ok: true, code: 0, data }`，失败 `{ ok: false, code: -1, errCode, errMsg }`。
- **`cloudfunctions/uploadDishImage/index.js`**：
  - 入参 `{ base64, ext?, mime?, bucket? }`，支持 `data:image/...;base64,` 前缀；扩展名白名单 `jpg/jpeg/png/webp/gif`，非法回退 `jpg`；`bucket` 仅允许单段并默认 `dishes`；图片解码后最大 3MB。
  - 调用 `cloud.uploadFile` 写入 `${bucket}/${时间戳}_${随机数}.${ext}`，成功返回 `{ ok: true, code: 0, data: { fileID, cloudPath, source: 'storage', size } }`。
  - 失败返回明确错误码：`STORAGE_UPLOAD_FAILED`（含 `rawErrCode` / `rawErrMsg`）、`UPLOAD_NO_FILE_ID`、`INVALID_IMAGE_DATA`、`IMAGE_TOO_LARGE`、`FORBIDDEN`、`INTERNAL_ERROR`。
- **`cloud/seed/dishes.json`**：12 条 JSON Lines 示例菜品，字段 `name / categoryId / image / desc / tag / inStock / createTime`，可直接导入 `dishes` 集合。
- **`cloud/dishes-rls-dev.sql`**：联调期 `dishes` 桶的 `storage.objects` RLS 策略（允许 `anon, authenticated` 读取、上传常见图片后缀；更新/删除仅 owner）。注释明确正式上线前必须收紧。

#### 数据模型与本地 Storage 键

- `dishes` 文档：`name`、`categoryId`、`image`（云存储 `cloud://` fileID、压缩 base64 data URI 或本地路径/默认图）、`desc`、`tag`、`inStock`、`createTime`（毫秒）。
- `orders` 文档：`userName`、`items[{ dishId, name, count }]`、`remark`、`status`（`preparing` / `done`）、`createTime`（毫秒）、`dateKey`（本地 `YYYY-MM-DD`，兼容旧数据由 `createTime` 推导）。
- `categories` 文档：`name`、`icon`、`createTime`（毫秒）；默认 `_id` 为 `cat_1` ~ `cat_5`。
- 本机 Storage：
  - `current_user`：当前点餐人
  - `mock_cart_<userId>`：本机购物车（当前为 `mock_cart_user_cute`）
  - `kitchen_passcode` / `kitchen_unlocked`：后厨口令与解锁标记
  - `order_seen_status_map` / `order_last_notified_done_ids`：订单完成提醒去重状态
  - Mock 模式的本地演示数据键由 `mock/initData.js` 的 `STORAGE_KEYS` 定义

---

## 4. 部署与真机联调步骤

> 以下步骤适用于微信开发者工具 + 微信云开发。普通使用需要真实小程序 AppID（测试号 / 游客模式不支持云开发）。当前项目已配置 AppID `wxb6864e6710d9a959` 和联调环境 `additional-mandrill-d7blb7457748`。

### 4.1 微信开发者工具导入与成员权限配置

1. 打开微信开发者工具 →「导入项目」→ 目录选择本项目根目录（`project.config.json` 所在目录）。
2. 确认 AppID 为 `wxb6864e6710d9a959`（如使用自己的小程序，替换 `project.config.json` 中的 `appid`）。
3. 基础库选择 3.x（推荐；项目 `libVersion` 为 `trial`，最低需支持 `wx.cloud` 与 `watch` 的基础库；详细设置中已由项目配置开启增强编译）。
4. 在微信公众平台 / 云开发控制台将家庭成员（爸爸、妈妈、小可爱）的微信号添加为小程序体验成员 / 项目成员，确保各自微信都能打开体验版并访问同一云环境。
5. 确认开发者工具「详情 → 本地设置」已启用云开发能力，且左下角云开发控制台能进入 `additional-mandrill-d7blb7457748` 环境。

### 4.2 `CLOUD_ENV_ID` 与云数据库集合准备

1. 打开 `services/config.js`，确认：
   ```js
   PROVIDER: 'cloud',
   CLOUD_ENV_ID: 'additional-mandrill-d7blb7457748', // 当前联调环境；换环境时改为目标环境 ID
   ```
   - 必须是云开发控制台的**环境 ID**，不要带引号或空格；不要填成环境名称。
   - 数据库、watch、云函数调用、云存储上传都统一读取此配置。
2. 云开发控制台 → 数据库，创建以下 3 个集合：
   - `dishes`：菜品与库存
   - `orders`：订单
   - `categories`：菜品分类
3. （可选）建立索引：`dishes` 的 `categoryId` 升序 + `createTime` 升序；`orders` 的 `createTime` 降序；`categories` 的 `createTime` 升序。
4. 准备初始数据（二选一）：
   - 方式 A：数据库 → `dishes` → 导入 → 选择 `cloud/seed/dishes.json`（JSON Lines，12 条）。
   - 方式 B：不导入；完成云函数部署后进入「爸妈后厨」，菜品为空时点击「一键导入示例菜单」。
   - `categories` 为空时首次读取会自动初始化 5 个默认分类（`cat_1` ~ `cat_5`），无需手工建分类。
5. 联调期数据库权限（仅限家庭内测，不要在公开环境使用）：
   - `dishes`：`{ "read": true, "write": "auth != null" }`
   - `orders`：`{ "read": "auth != null", "write": "auth != null" }`
   - `categories`：`{ "read": true, "write": "auth != null" }`
   - 说明：后厨的标记完成、删单、清空已完成、编辑菜品、删除菜品均通过云函数 `updateOrderStatus` 的服务端权限执行，因此即使 `orders` / `dishes` 保持更严格的预设权限，这些操作也能成功；`watch` 实时监听需要对应集合的读权限。
   - 上线前必须收紧权限并配置 `KITCHEN_OPENIDS`，见文末「上线前安全提醒」。
6. 云存储准备：
   - 云开发控制台 → 存储 → 确保存在存储桶 `dishes`。
   - 当前菜品图片默认优先通过云函数 `uploadDishImage` 服务端上传；若服务端上传也因存储桶 RLS 被拒绝，会自动降级为压缩 base64 / 本地路径，菜品仍可保存。
   - 如使用 CloudBase PG 存储，联调期可在控制台 SQL 编辑器执行 `cloud/dishes-rls-dev.sql` 放行 `dishes` 桶的读取与图片上传；传统存储模式保持「所有用户可读，仅创建者可读写」即可。
   - 如不放开 RLS，图片仍可通过压缩 base64 写入菜品记录（约 420KB 上限内），但跨设备/长期使用建议配置好存储桶并让云函数上传成功，返回 `cloud://` fileID。

### 4.3 云函数上传与部署

1. 两个云函数的依赖均为 `"wx-server-sdk": "~4.0.3"`，均使用 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`。
2. 若目录下存在旧的 `node_modules` 或 `package-lock.json`，先删除，不要上传旧依赖。
3. 在微信开发者工具目录树中分别右键：
   - `cloudfunctions/updateOrderStatus` → **「上传并部署：云端安装依赖」**
   - `cloudfunctions/uploadDishImage` → **「上传并部署：云端安装依赖」**
4. 确认部署到的云环境就是 `additional-mandrill-d7blb7457748`（与 `CLOUD_ENV_ID` 一致），且云开发控制台云函数列表出现这两个函数。
5. 云函数运行时建议 Node.js 18 及以上。
6. 可选安全加固：在云开发控制台 → 云函数 → `updateOrderStatus` / `uploadDishImage` → 配置 → 环境变量中添加：
   ```text
   KITCHEN_OPENIDS=爸爸的openid,妈妈的openid
   ```
   配置后只有白名单微信可调用后厨写操作与图片上传云函数；联调期可不配置。
7. 部署后可在云开发控制台「云端测试」快速验证 `updateOrderStatus`：
   - `{"action":"updateOrderStatus","orderId":"","status":"done"}` → 返回 `INVALID_ORDER_ID`
   - `{"action":"updateOrderStatus","orderId":"not-exist-id","status":"done"}` → 返回 `ORDER_NOT_FOUND`
   - `{"action":"updateDish","dishId":"not-exist-id","patch":{"name":"测试"}}` → 返回 `DISH_NOT_FOUND`
   - 传真实 `orders` 的 `_id` 与 `status: "done"` → 返回 `{ ok: true, data: ... }`
8. 修改云函数代码后必须重新上传并部署；开发者工具不会自动同步云端。

### 4.4 上传体验版及手机双端联调

1. 在开发者工具点击「预览」先确认项目可正常编译、云环境初始化日志出现：
   ```text
   [cloud] 云环境已初始化并启用实时监听： additional-mandrill-d7blb7457748
   ```
2. 点击「上传」填写版本号与备注，在微信公众平台 → 版本管理中将该版本设为**体验版**，并把体验版二维码 / 成员权限发给另外两台手机。
3. 准备两台手机：
   - **手机 A（小可爱）**：打开体验版，停留在「点菜」Tab 或「订单」Tab。
   - **手机 B（爸爸 / 妈妈）**：打开体验版，在点菜页顶部点「🍳 爸妈后厨」→ 输入默认口令 `520` 解锁。
4. 按以下顺序完成双端联调：
   1. **下单同步**：A 加购菜品 → 点「选好啦，开吃！」→ 看到成功弹窗（文案「点菜成功小可爱，马上为您准备」/「已通知大厨，共 X 道美味～」/「好哒，等投喂」）→ B 后厨 1~2 秒内出现新订单并轻提示「收到新订单啦～」+ 轻震动。
   2. **完成订单与提醒**：B 点「标记已完成」→ 提示「「小可爱」的订单完成啦～」；A 停留在点菜页或订单页 1~2 秒内看到完成弹窗 / 完成横幅并伴随明显震动；订单页状态变为「已投喂完成 🎉」。
   3. **订单日期与删除**：在订单页切换全部 / 准备中 / 已完成及日期筛选，确认分组正确；删除一条已完成订单，再验证「清空已完成」只清 `done`、不动准备中；点菜页购物车与订单列表保持同步。
   4. **菜品与库存**：B 在后厨切换某道菜库存 → A 点菜页该菜自动置灰并盖「已售罄」印章；若 A 购物车里有该菜，会自动移出并提示。B 新增 / 编辑菜品（改名称、分类、标签、简介、图片、库存）→ A 页面同步更新。
   5. **分类自由增删**：B 在分类管理或新增菜品表单中新增分类（如「面食」）→ A 左侧分类栏同步出现；尝试删除有菜品的分类应被拒绝，删除空分类应成功且至少保留一个分类。
   6. **图片上传**：B 在后厨选图上传并保存 → 控制台可见 `[uploadDishImage] 上传成功`（`via: cloudFunction` 最佳）；A 端能看到同一张图。若云函数未部署或存储桶 RLS 未放行，会自动走 base64 / 本地路径兜底，菜品仍能保存，控制台只有一次 `warn` 提示。
   7. **导入示例菜单**：清空或新建环境后，在空菜单状态点击「一键导入示例菜单」，确认出现示例菜品且分类正常。
   8. **watch 降级与恢复**：切到「订单」再切回「点菜」，确认监听不重复累积（不重复弹窗）；弱网 / 断网时顶部同步胶囊显示重连中… / 轮询中，不出现红字弹窗；恢复网络后数据自动刷新。基础库不支持 watch 时（`-402002` / `empty addr`）会自动切换轻量轮询且全程静默。
   9. **后台恢复**：小程序切后台再回前台，点菜页 / 订单页自动恢复监听并刷新数据。
   10. **回退 Mock（可选）**：将 `CONFIG.PROVIDER` 改为 `'mock'`，单机可离线演示全部功能（无跨设备同步）。

---

## 5. 常见问题排查（FAQ）

### Q1：点「标记已完成」/ 删单 / 编辑菜品时提示权限不足或状态没变化

- 原因：`orders` / `dishes` 集合预设的「仅创建者可修改」会拦截客户端 `doc().update()` / `remove()`。
- 处理：后厨写操作已统一改为调用云函数 `updateOrderStatus`（服务端权限）。请确认：
  1. `updateOrderStatus` 已部署到 `CLOUD_ENV_ID` 指向的环境；
  2. `services/cloudAdapter.js` 已传入 `config: { env }`；
  3. 云函数日志中能看到对应 `action`（`updateOrderStatus` / `deleteOrder` / `clearDoneOrders` / `updateDish` / `deleteDish`）。
- 若订单 ID 来自 Mock 或已被其他设备删除，前端会直接拦截并提示 `NOT_CLOUD_ORDER` / `ORDER_NOT_FOUND`，刷新订单列表后重试即可。

### Q2：云函数调用报 `-404011`（cloud function execution error / unknown callId）

- 这是调用层 / 环境层错误，不是订单 ID 不存在。
- 依次检查：
  1. `services/config.js` 的 `CLOUD_ENV_ID` 是否填写正确环境 ID（带空格、引号或填成环境名称都会被判无效；当前联调环境为 `additional-mandrill-d7blb7457748`）。
  2. 云开发控制台 → 环境配置 → 安全配置 →「小程序关联」中是否已关联 AppID `wxb6864e6710d9a959`，且关联的就是 `CLOUD_ENV_ID` 对应环境。
  3. 云函数是否部署到了同一环境、目录名与调用名是否严格一致（`updateOrderStatus`）。
  4. 在控制台手动云端测试或用 `wx.cloud.callFunction({ name: 'updateOrderStatus', data: { action: 'noop' }, config: { env: '环境ID' } })` 排查链路。
  5. 若仍失败，检查云函数日志里的 `errCode` / `errMsg` / `requestId`。

### Q3：云函数报 `-504002` / `-501005`（函数未找到）或部署后冷启动失败

- `-504002` / `-501005`：函数未部署、函数名不一致或部署环境不对；重新右键「上传并部署：云端安装依赖」。
- 冷启动失败（如 `145 code exit unexpected`、Node 16 容器退出）：旧版 `wx-server-sdk ~2.6.3` 会经 `xml2js → sax@2.0.0` 拉入不兼容 Node 16 的依赖；本项目已固定为 `wx-server-sdk ~4.0.3`。若之前部署过旧版本，请先删除本地 `node_modules` / `package-lock.json` 再重新部署，并尽量使用 Node.js 18+ 运行时。

### Q4：编辑菜品提示「不支持的操作类型」或修改未生效

- `updateDish` 是后加到 `updateOrderStatus` 的 action，修改云函数后必须重新上传并部署。重新部署后可用控制台「云端测试」验证 `updateDish`。

### Q5：watch 断开、控制台报 `-402002` / `empty addr` 或 `current state (CLOSED) does not accept "initWatchFail"`

- 这是基础库 / 实时监听建连能力问题，不影响业务读写。
- 当前实现：
  - 遇到 `-402002`、`empty addr` 等致命错误，先安全关闭旧 watcher，再把本次会话标记为 watch 不可用；
  - 后续集合监听直接走 4 秒轻量轮询（`WATCH_POLL_INTERVAL`），不再重复 `initWatch`；
  - 旧实例迟到 / 重复的 `onError` 会被忽略，不会重复 `close` 或无限重试；
  - `closeAllWatchers()` 与页面 `onHide` / `onUnload` 会清理所有定时器，切页 / 重进不会累积监听。
- 页面仅在顶部同步胶囊显示「同步中 / 重连中… / 轮询中」，不弹 Toast / Modal；控制台仅保留少量 `console.warn`。
- 若 `CLOUD_ENV_ID` 为空，初始化时也会跳过 watch 直接走轻量轮询。

### Q6：上传图片报 `-501000` / `RLS policy denied access to this resource`

- 原因：存储桶 `dishes` 存在，但 CloudBase PG 存储的 `storage.objects` RLS 策略默认拒绝写入。
- 当前上传链路（云函数优先 + 自动兜底）：
  1. 先尝试云函数 `uploadDishImage`，由服务端权限调用 `cloud.uploadFile`，绕开客户端存储桶 RLS；
  2. 云函数未部署或失败时，自动改用压缩 base64（`data:image/...;base64,...`）写入菜品 `image`；
  3. 读不到 base64 或超过 `420 * 1024` 字符上限时，回退客户端 `wx.cloud.uploadFile`；
  4. 客户端上传仍失败时，返回压缩后的本地路径兜底，保证菜品可以保存。
- 同一会话内遇到云函数不可用 / 客户端 RLS 拒绝后不会重复报错，控制台最多一次 `warn`。
- 若希望长期使用 `cloud://` fileID（跨设备、重启有效）：
  - 确认存储桶 `dishes` 已创建；
  - 确认 `uploadDishImage` 已部署到同一环境；
  - 联调期可在控制台 SQL 编辑器执行 `cloud/dishes-rls-dev.sql` 放行 `dishes` 桶；正式上线前必须收紧策略。
- 旧描述中「上传失败直接降级默认图」已不是当前行为，请以本 README 与 `services/cloudAdapter.js` 为准。

### Q7：上传图片失败、选图无反应或图片裂图

- 上传失败：查看控制台 `[uploadDishImage]` 开头日志与 `errCode` / `errMsg`；当前即使上传失败也不会阻断新增 / 编辑保存。若返回的是 `wxfile://` 本地路径，跨手机不可见且可能重启后失效，建议修复云函数 / 存储桶后重新选图上传。
- 选图权限被拒：按提示到小程序设置中允许访问相册；用户主动取消选图不会报错。
- 图片加载失败：页面与表单会自动切换 `default_dish.png`，只影响展示，不修改数据库中的原图地址。
- `CLOUD_ENV_ID` 为空：不会调用云函数 / 云存储，直接走压缩 base64 兜底（读不到 base64 时走本地路径），不会卡住保存。

### Q8：页面提示集合不存在 / 权限不足 / 环境不可用

- 「云数据库集合不存在…」：确认已创建 `dishes`、`orders`、`categories` 三个集合。
- 「没有操作权限，请检查云数据库安全规则」：检查联调期权限是否允许当前微信登录态读取与写入；同时确认 `watch` 所需读权限已开放。
- 「云开发环境不可用…」：检查 `CLOUD_ENV_ID` 格式与小程序关联环境。
- `current state (CLOSED)` 相关红字：见 Q5，当前已通过安全 close 与会话级降级处理。

### Q9：切换 Tab 时出现 `routeDone` 或重复跳转问题

- 订单页「去点菜」使用 `wx.switchTab` 并带防重复导航保护；若快速连点，以最终跳转结果为准，不会重复叠加页面。

### Q10：如何切换回本地 Mock 演示

- 将 `services/config.js` 中 `PROVIDER` 改为 `'mock'` 并重新编译。Mock 模式与云模式使用同一套 `services/api.js` 接口，页面无需改动；数据保存在本机 Storage，仅本机可见，无跨设备同步。

---

## 上线前安全提醒

当前版本面向家庭小范围内测，上线或公开分享前必须完成以下收紧：

1. **收紧数据库权限**：将 `dishes` / `orders` / `categories` 的客户端写权限收窄为 openid 白名单或迁移到云函数；读权限也应收紧为三人 openid 白名单。
2. **配置 `KITCHEN_OPENIDS`**：两个云函数均支持该环境变量白名单；上线前务必填写爸爸、妈妈的 openid，避免任意用户调用后厨写操作或图片上传。
3. **后厨口令不是安全边界**：`520` 及自定义口令只保存在本机用于界面区分角色；真正的权限依赖云数据库规则、云函数 openid 校验与存储策略。
4. **收紧云存储 RLS**：`cloud/dishes-rls-dev.sql` 为联调期放宽版本（允许匿名 / 已登录角色写入），上线前须改为最小权限策略或由云函数校验后上传。
5. **补充审计与校验**：按需增加操作日志、接口频次限制与文件类型 / 大小校验。
