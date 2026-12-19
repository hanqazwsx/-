# 「三人小馆」可爱风点菜微信小程序 - 开发规格文档 (AI 开发工具专用)

## 1. 项目概述与技术栈
- **项目名称**：三人小馆（Cute Trio Menu）
- **使用场景**：供固定 3 人使用（1 位大厨/商家 + 2 位食客，支持在界面内快速切换身份）。
- **技术栈**：原生微信小程序（WXML / WXSS / JS / JSON）或 uni-app。
- **数据层强制要求（核心规范）**：
  1. **严禁在任何页面（`.wxml` / `.js`）中硬编码（写死）菜品列表、分类列表或订单列表。**
  2. 所有数据必须通过**统一的数据服务层（`services/api.js`）**获取和修改，底层使用 **Mock 模拟数据 + `wx.setStorageSync` 本地持久化**。
  3. 预留异步 `Promise` 接口封装，方便后续一键切换为微信云开发（CloudBase）或真实后端 API，而无需改动页面代码。

---

## 2. 视觉风格与可爱风 UI 规范
- **整体风格**：治愈系手绘可爱风、大圆角卡片、轻柔阴影。
- **配色方案（全局 CSS 变量 / `app.wxss`）**：
  - 页面背景色：`#FFF9F2`（奶油米白）
  - 卡片背景色：`#FFFFFF`（纯白，圆角 `24rpx`，投影 `0 8rpx 24rpx rgba(90, 62, 54, 0.06)`）
  - 主色调/高亮按钮：`#FF8FAB`（樱花粉）
  - 辅助点缀色：`#FFD6E0`（浅粉）、`#FFE5B4`（奶黄色）
  - 主文字颜色：`#5A3E36`（焦糖棕，避免纯黑）
  - 次要文字颜色：`#9E8279`（浅棕）
  - 售罄置灰蒙层：`#E2D8D8`（雾粉灰，配合 `已售罄` 圆角小印章）
- **图片资源规范（放置于 `/assets/images/`）**：
  - `cat_chef.png`：下单成功弹窗顶部插画（戴厨师帽端爱心餐盘的小猫）。
  - `default_dish.png`：商家新增菜品未上传图片时的默认可爱占位图。
  - `empty_cart.png`：购物车/订单为空时的插画。

---

## 3. 推荐目录结构
请严格按照以下目录结构生成代码：
```text
├── app.js                 # 小程序入口，初始化本地 Mock 数据
├── app.json               # 页面路由与底部 TabBar 配置
├── app.wxss               # 全局可爱风主题样式
├── assets/
│   └── images/            # 存放可爱插画占位图
├── mock/
│   └── initData.js        # 仅用于首次启动时初始化的模拟数据（分类、菜品、初始订单）
├── services/
│   └── api.js             # 统一数据请求层（封装 CRUD，基于 Storage 实现持久化）
├── components/
│   └── success-modal/     # 自定义可爱风「下单成功」弹窗组件
└── pages/
    ├── menu/              # 首页：点菜页（用户端）
    ├── order/             # 订单页：查看已点菜单与历史记录
    └── admin/             # 商家端：新增/删除菜品、切换有货/售罄
```

---

## 4. 数据模型与 Mock 服务层设计

### 4.1 数据集合定义（`mock/initData.js`）
首次启动时，若本地缓存为空，则将以下结构写入 `wx.setStorageSync`：

1. **分类列表 (`mock_categories`)**
   ```json
   [
     { "id": "cat_1", "name": "热菜", "icon": "🍳" },
     { "id": "cat_2", "name": "凉菜", "icon": "🥗" },
     { "id": "cat_3", "name": "主食", "icon": "🍚" },
     { "id": "cat_4", "name": "汤品", "icon": "🥣" },
     { "id": "cat_5", "name": "甜品饮品", "icon": "🧋" }
   ]
   ```
2. **菜品列表 (`mock_dishes`)**
   ```json
   [
     {
       "id": "dish_1",
       "name": "番茄炒蛋",
       "categoryId": "cat_1",
       "image": "/assets/images/default_dish.png",
       "desc": "酸甜下饭，大厨拿手",
       "tag": "招牌",
       "inStock": true,
       "createTime": 1734547200000
     }
   ]
   ```
   *(注：`inStock` 为核心字段，`true` 表示有库存，`false` 表示已售罄)*
3. **订单列表 (`mock_orders`)**
   ```json
   [
     {
       "id": "order_1",
       "userName": "小可爱A",
       "items": [
         { "dishId": "dish_1", "name": "番茄炒蛋", "count": 1 }
       ],
       "remark": "少放一点盐",
       "status": "preparing",
       "createTime": 1734547500000
     }
   ]
   ```
   *(注：`status` 枚举：`preparing` 准备中，`done` 已完成)*

### 4.2 统一 API 接口规范（`services/api.js`）
所有方法必须返回 `Promise`，页面通过 `async/await` 调用：
- `getCategories()`：获取所有菜品分类。
- `getDishes(categoryId)`：获取菜品列表（支持按分类筛选）。
- `addDish(dishData)`：商家新增菜品（自动生成唯一 `id`，默认 `inStock: true`）。
- `deleteDish(dishId)`：商家删除菜品。
- `toggleDishStock(dishId, inStock)`：商家一键切换菜品库存状态。
- `getOrders()`：获取全部订单（按时间倒序）。
- `createOrder(orderData)`：用户提交新订单。
- `updateOrderStatus(orderId, status)`：商家将订单状态标记为“已完成”。

---

## 5. 核心页面与功能交互要求

### 5.1 首页：点菜页 (`pages/menu/menu`)
- **顶部栏**：可爱风标题「三人小馆」，右侧提供**点餐人身份切换**（可在“小可爱A”、“小可爱B”、“大厨”之间切换，方便三人使用）。
- **主体布局**：左侧为分类导航栏，右侧为对应分类的菜品卡片列表（动态从 `api.getDishes` 读取）。
- **库存状态联动**：
  - `inStock === true`：正常显示，右下角展示樱花粉 `+` 加购按钮。
  - `inStock === false`：卡片自动置灰并降低透明度，右上角显示 **`已售罄`** 小印章，禁用加购按钮（点击时轻提示：`这道菜卖光啦~`）。
- **底部悬浮购物车**：
  - 实时统计已选菜品总份数，点击左侧可展开已选清单抽屉，支持增减数量或一键清空。
  - 右侧胶囊按钮文案：**`选好啦，开吃！`**。
- **核心下单弹窗（`components/success-modal`）**：
  - 点击提交并调用 `api.createOrder` 成功后，弹出**自定义可爱风弹窗**（**不要**使用生硬的系统 `wx.showModal`）。
  - 弹窗顶部展示 `cat_chef.png` 插画。
  - 主文案必须固定显示：**`点菜成功小可爱，马上为您准备`**。
  - 副文案：`已通知大厨，共 X 道美味～`。
  - 确认按钮：**`好哒，等投喂`**（点击后关闭弹窗并清空购物车）。

### 5.2 订单页 (`pages/order/order`)
- 实时从 `api.getOrders()` 拉取订单列表（在 `onShow` 生命周期中刷新）。
- 卡片展示：点餐人昵称、下单时间、状态标签（`准备中` / `已完成`）、菜品明细、备注。
- 商家可在订单卡片上点击 **`做好啦`** 按钮更新订单状态。

### 5.3 商家管理页 (`pages/admin/admin`)
- **顶部操作区**：醒目的圆角按钮 **`+ 新增菜品`**。
- **新增菜品弹窗/表单**：
  - 菜品名称（必填）
  - 所属分类（下拉选择器，数据来自 `api.getCategories()`）
  - 口味标签/简介（选填）
  - 菜品图片（调用 `wx.chooseMedia` 选择本地图片，未选择则使用 `/assets/images/default_dish.png`）
- **菜品管理列表**：
  - 每张菜品卡片右侧包含：
    1. **库存拨动开关（Switch）**：开启 = 有库存（樱花粉），关闭 = 已售罄（灰色）。切换时调用 `api.toggleDishStock`，并给出轻提示。
    2. **删除按钮**：二次确认后调用 `api.deleteDish` 移除菜品。

---

## 6. 给 AI 开发工具的执行指令
1. 请先生成 `app.json`、`app.wxss`、`mock/initData.js` 和 `services/api.js`，确保模拟数据在小程序首次启动时自动注入本地缓存。
2. 编写 `components/success-modal` 自定义弹窗组件，确保文案严格为：**「点菜成功小可爱，马上为您准备」**。
3. 依次生成 `pages/menu`、`pages/order`、`pages/admin` 三个页面的完整代码（`.js` / `.wxml` / `.wxss` / `.json`），所有列表渲染必须基于 `api.js` 返回的动态数据，禁止在页面中写死任何业务数据。