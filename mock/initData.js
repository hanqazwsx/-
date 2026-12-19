/**
 * mock/initData.js
 * 数据层的种子 / 元数据：
 *  - 5 个默认分类（云端 categories 集合为空时自动写入默认分类；Mock 存在 Storage）
 *  - 点餐人身份（只有「小可爱」1 位；「爸妈后厨」为爸爸/妈妈共用的后厨角色，不走点餐人列表）
 *  - 初始菜品（用于云数据库导入 cloud/seed/dishes.json、Mock 回退、后厨「一键导入示例菜单」）
 * 约定：业务页面禁止写死任何分类、菜品、库存或订单数据，统一经由 services/api.js 读写。
 */

const STORAGE_KEYS = {
  CATEGORIES: 'mock_categories',
  DISHES: 'mock_dishes',
  ORDERS: 'mock_orders',
  CURRENT_USER: 'current_user',
  CART_PREFIX: 'mock_cart_', // + userId
  DATA_VERSION: 'mock_data_version',
}

const DATA_VERSION = 1

// 点餐人身份（固定只有「小可爱」1 位；roleLabel 为弹窗里的副标题标签）
const USERS = [
  { id: 'user_cute', name: '小可爱', role: 'guest', roleLabel: '干饭食客', emoji: '🍓' },
]

const DEFAULT_DISH_IMAGE = '/assets/images/default_dish.png'

// 新增分类未指定图标时的默认可爱图标
const DEFAULT_CATEGORY_ICON = '🍽️'

// 1. 默认分类种子（仅用于首次初始化；可在爸妈后厨自由新增 / 删除空分类）
const INIT_CATEGORIES = [
  { id: 'cat_1', name: '热菜', icon: '🍳' },
  { id: 'cat_2', name: '凉菜', icon: '🥗' },
  { id: 'cat_3', name: '主食', icon: '🍚' },
  { id: 'cat_4', name: '汤品', icon: '🥣' },
  { id: 'cat_5', name: '甜品饮品', icon: '🧋' },
]

// 2. 菜品列表（inStock: true 有库存 / false 已售罄）
const INIT_DISHES = [
  {
    id: 'dish_1',
    name: '番茄炒蛋',
    categoryId: 'cat_1',
    image: DEFAULT_DISH_IMAGE,
    desc: '酸甜下饭，大厨拿手',
    tag: '招牌',
    inStock: true,
    createTime: 1734547200000,
  },
  {
    id: 'dish_2',
    name: '可乐鸡翅',
    categoryId: 'cat_1',
    image: DEFAULT_DISH_IMAGE,
    desc: '甜咸入味，一抿脱骨',
    tag: '人气',
    inStock: true,
    createTime: 1734547260000,
  },
  {
    id: 'dish_3',
    name: '宫保鸡丁',
    categoryId: 'cat_1',
    image: DEFAULT_DISH_IMAGE,
    desc: '微辣花生香，越吃越下饭',
    tag: '微辣',
    inStock: true,
    createTime: 1734547320000,
  },
  {
    id: 'dish_4',
    name: '糖醋里脊',
    categoryId: 'cat_1',
    image: DEFAULT_DISH_IMAGE,
    desc: '外酥里嫩，酸甜可口',
    tag: '酸甜',
    inStock: false,
    createTime: 1734547380000,
  },
  {
    id: 'dish_5',
    name: '拍黄瓜',
    categoryId: 'cat_2',
    image: DEFAULT_DISH_IMAGE,
    desc: '蒜香清爽，解腻小能手',
    tag: '清爽',
    inStock: true,
    createTime: 1734547440000,
  },
  {
    id: 'dish_6',
    name: '口水鸡',
    categoryId: 'cat_2',
    image: DEFAULT_DISH_IMAGE,
    desc: '麻辣鲜香，嫩滑多汁',
    tag: '微辣',
    inStock: true,
    createTime: 1734547500000,
  },
  {
    id: 'dish_7',
    name: '黄金蛋炒饭',
    categoryId: 'cat_3',
    image: DEFAULT_DISH_IMAGE,
    desc: '粒粒分明，蛋香满满',
    tag: '管饱',
    inStock: true,
    createTime: 1734547560000,
  },
  {
    id: 'dish_8',
    name: '番茄牛腩面',
    categoryId: 'cat_3',
    image: DEFAULT_DISH_IMAGE,
    desc: '汤浓肉烂，暖暖一碗',
    tag: '暖胃',
    inStock: true,
    createTime: 1734547620000,
  },
  {
    id: 'dish_9',
    name: '紫菜蛋花汤',
    categoryId: 'cat_4',
    image: DEFAULT_DISH_IMAGE,
    desc: '清淡鲜美，蛋花飘飘',
    tag: '清淡',
    inStock: true,
    createTime: 1734547680000,
  },
  {
    id: 'dish_10',
    name: '玉米排骨汤',
    categoryId: 'cat_4',
    image: DEFAULT_DISH_IMAGE,
    desc: '慢炖两小时，清甜滋补',
    tag: '滋补',
    inStock: false,
    createTime: 1734547740000,
  },
  {
    id: 'dish_11',
    name: '杨枝甘露',
    categoryId: 'cat_5',
    image: DEFAULT_DISH_IMAGE,
    desc: '芒果西柚，甜甜冰冰',
    tag: '冰爽',
    inStock: true,
    createTime: 1734547800000,
  },
  {
    id: 'dish_12',
    name: '草莓大福',
    categoryId: 'cat_5',
    image: DEFAULT_DISH_IMAGE,
    desc: '软糯外皮，包着一整颗草莓',
    tag: '甜心',
    inStock: true,
    createTime: 1734547860000,
  },
]

// 3. 订单列表（status: preparing 准备中 / done 已完成）
const INIT_ORDERS = [
  {
    id: 'order_1',
    userName: '小可爱',
    items: [{ dishId: 'dish_1', name: '番茄炒蛋', count: 1 }],
    remark: '少放一点盐',
    status: 'preparing',
    createTime: 1734547500000,
  },
  {
    id: 'order_2',
    userName: '小可爱',
    items: [
      { dishId: 'dish_2', name: '可乐鸡翅', count: 1 },
      { dishId: 'dish_7', name: '黄金蛋炒饭', count: 2 },
    ],
    remark: '米饭多一点，谢谢大厨～',
    status: 'done',
    createTime: 1734461100000,
  },
]

module.exports = {
  STORAGE_KEYS,
  DATA_VERSION,
  USERS,
  DEFAULT_DISH_IMAGE,
  DEFAULT_CATEGORY_ICON,
  INIT_CATEGORIES,
  INIT_DISHES,
  INIT_ORDERS,
}
