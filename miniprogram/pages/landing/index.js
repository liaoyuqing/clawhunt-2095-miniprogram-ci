// 首页。使用本地虚构数据，不发起任何网络请求。
const { buildMemberCards } = require('../../../packages/membership-kit/src/index.js');

Page({
  data: {
    spaceName: '示例会员空间',
    cards: []
  },
  onLoad() {
    this.setData({
      spaceName: getApp().globalData.spaceName,
      cards: buildMemberCards(3)
    });
  }
});
