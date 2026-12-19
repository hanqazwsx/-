/**
 * components/success-modal —— 可爱风「下单成功」弹窗
 * 用法：<success-modal visible="{{modalVisible}}" count="{{modalCount}}" bind:confirm="onModalConfirm" />
 */
Component({
  properties: {
    visible: {
      type: Boolean,
      value: false,
    },
    // 本次下单的美味总份数，用于副文案「已通知大厨，共 X 道美味～」
    count: {
      type: Number,
      value: 0,
    },
  },

  methods: {
    onConfirm() {
      this.triggerEvent('confirm')
    },
    // 阻止弹窗背后页面滚动穿透
    noop() {},
  },
})
