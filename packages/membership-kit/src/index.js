/**
 * 会员空间演示工具包。
 * 只生成本地虚构数据，不连接任何后端服务，不含真实企业或个人信息。
 */
const LEVELS = ['基础会员', '标准会员', '优选会员', '旗舰会员'];

/**
 * 生成指定数量的虚构会员卡片。
 * @param {number} count 数量
 * @returns {{id: string, name: string, level: string}[]}
 */
function buildMemberCards(count) {
  const total = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const cards = [];
  for (let i = 0; i < total; i += 1) {
    cards.push({
      id: 'member-' + (i + 1),
      name: '示例会员单位 ' + String(i + 1).padStart(2, '0'),
      level: LEVELS[i % LEVELS.length]
    });
  }
  return cards;
}

module.exports = { buildMemberCards, LEVELS };
