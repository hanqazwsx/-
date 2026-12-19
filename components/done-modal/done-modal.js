/**
 * components/done-modal —— 可爱风「后厨做好啦」提醒弹窗
 * 用法：<done-modal visible="{{doneModalVisible}}" order="{{doneModalOrder}}" bind:confirm="onDoneModalConfirm" />
 * order: { id, items: [{ dishId, name, count }], totalCount }
 */
Component({
  properties: {
    visible: {
      type: Boolean,
      value: false,
    },
    order: {
      type: Object,
      value: null,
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
