// 会员列表页。使用本地虚构数据。
const { buildMemberCards } = require('../../../packages/membership-kit/src/index.js');

Page({
  data: { cards: [] },
  onLoad() {
    this.setData({ cards: buildMemberCards(8) });
  }
});
