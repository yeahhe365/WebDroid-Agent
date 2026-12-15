export type AppCard = {
  packageName: string
  title: string
  content: string
}

export type AppCardMap = Record<string, AppCard>

export type AppCardStorage = Pick<Storage, 'getItem' | 'setItem'>

export const APP_CARDS_KEY = 'webdroid-agent-app-cards'

const originalCards: AppCardMap = {
  'com.android.chrome': {
    packageName: 'com.android.chrome',
    title: 'Chrome',
    content: [
      '# Chrome App Card',
      '- The address bar is at the top; tap it to enter URLs or search queries.',
      '- The tab switcher and overflow menu are usually near the top-right.',
      '- For searches, type directly into the address bar and press Enter.',
      '- Wait for page loading indicators to settle before verifying page content.',
    ].join('\n'),
  },
  'com.google.android.gm': {
    packageName: 'com.google.android.gm',
    title: 'Gmail',
    content: [
      '# Gmail App Card',
      '- The compose button is usually in the lower-right area.',
      '- Search supports terms like from:, to:, subject:, has:attachment, and newer_than:.',
      '- Open email threads by tapping the visible sender or subject row.',
      '- Stop before sending or deleting messages unless the user explicitly asked for it.',
    ].join('\n'),
  },
  'com.android.settings': {
    packageName: 'com.android.settings',
    title: 'Settings',
    content: [
      '# Settings App Card',
      '- Search is often the fastest path for deeply nested settings.',
      '- Network, Bluetooth, Display, Apps, and System sections may be visible on the main page.',
      '- Verify toggles by reading their final checked/on/off state before finishing.',
      '- Be careful with resets, permissions, accounts, passwords, and security changes.',
    ].join('\n'),
  },
}

// Each hint is keyed to the exact foreground package. Never send the entire
// catalogue with a request. Keep instructions independent of screen coordinates.
const guides: [string, string, string][] = [
  ['com.tencent.mm', '微信', '从微信页搜索，按联系人、群聊或聊天记录筛选。查群消息可在群详情打开“查找聊天记录”，按日期或成员定位。核对会话名称，同名联系人先询问。发送前确认收件人和正文。'],
  ['com.tencent.mobileqq', 'QQ', '在消息页搜索后区分好友、群聊与聊天记录。查群文件可进群聊设置的“文件”，按文件名和日期核对。打开同名结果前请用户确认对象。'],
  ['com.tencent.wework', '企业微信', '先核对当前企业，再在消息页搜索联系人或群。区分同事与外部联系人，按部门或企业核对同名结果。找应用可从工作台搜索。'],
  ['com.alibaba.android.rimet', '钉钉', '在工作台确认组织后搜索应用。查日程先选日期，核对会议时间与参会人。查看审批时区分待处理和已处理，提交或审批前停下确认。'],
  ['com.ss.android.lark', '飞书', '在全局搜索按消息、文档或联系人分类。用发送人和时间缩小范围。查会议优先看日历中的日期、时区和组织者，避免误发邀请。'],
  ['com.taobao.taobao', '淘宝', '在首页搜索后核对店铺、规格和数量。对比时将券后价、起售价、会员价分开，确认运费。查看订单从“我的淘宝”进入，提交前确认。'],
  ['com.jingdong.app.mall', '京东', '搜索后按自营、品牌或配送条件筛选。详情页核对已选型号、容量、配送地区和库存，区分以旧换新补贴与普通售价。查物流从订单详情进入。'],
  ['com.xunmeng.pinduoduo', '拼多多', '在搜索结果中核对商品规格、数量和店铺，区分单独购买与拼单价格。查订单从个人中心进入，不用发起拼单来查价。'],
  ['com.taobao.idlefish', '闲鱼', '搜索后核对城市、成色和发货方式。比较标价和运费，区分已售、求购与在售。查看卖家详情后再决定是否联系，发送消息前确认。'],
  ['com.sankuai.meituan', '美团', '先核对城市和区域，再选外卖、到店等频道。比较同一门店的套餐人数、适用时间和额外收费，区分优惠券与实付价。'],
  ['com.dianping.v1', '大众点评', '核对城市，在搜索结果中用商圈、距离或菜系筛选。按分店名和地址确认门店，记录评分时同时核对评价数，人均和团购价分开。'],
  ['me.ele', '饿了么', '确认配送区域后搜索商家或商品。不同分店的配送费、起送额和预计送达时间单独核对。区分满减门槛与无条件折扣。'],
  ['com.eg.android.AlipayGphone', '支付宝', '从首页搜索服务名称并核对服务主体。查账单可在“我的”按月份、收支或交易类型筛选。付款、授权、身份验证时交由用户操作。'],
  ['com.ss.android.ugc.aweme', '抖音', '从搜索页区分视频、用户、直播和商品。打开作品核对作者、文案与发布日期。避免双击播放器以免点赞，滚动前先记录当前结果。'],
  ['com.xingin.xhs', '小红书', '搜索后区分笔记和用户，按需切换最新或综合。核对笔记正文、作者、地点和日期，区分评论与作者原文。不要把封面文字当成完整内容。'],
  ['tv.danmaku.bili', '哔哩哔哩', '搜索后按视频、番剧或用户筛选，核对 UP 主、标题与分集。查看简介可展开标题区。全屏播放时先退出全屏再找详情。'],
  ['com.zhihu.android', '知乎', '在搜索结果区分问题、回答和文章。进入问题后核对具体回答者，展开全文，保留编辑时间。引用回答时区分原文、评论与推荐内容。'],
  ['com.sina.weibo', '微博', '在发现页搜索话题、用户或正文，核对综合和实时排序。转发内容要分别核对原作者和转发者。展开长文后再摘录时间与内容。'],
  ['com.MobileTicket', '铁路12306', '先核对出发站、到达站与乘车日期，再查询车票。区分同城各站和跨日到达，逐车次核对席别、票价及余票。候补不算有票，提交订单前确认。'],
  ['com.autonavi.minimap', '高德地图', '搜索地点后按城市、区县和门牌核对分店。在路线页确认起终点与驾车、公交或步行模式。比较不同方案时区分预计耗时、距离和过路费。'],
  ['com.baidu.BaiduMap', '百度地图', '搜索地点后核对城市和详细地址，路线规划时检查起终点顺序。公交方案核对换乘与末班时间，预计用时不等于到站时刻。'],
  ['ctrip.android.view', '携程旅行', '在酒店或机票频道分别确认目的地和日期。查酒店时核对入住晚数、含税总价、早餐和取消条件，航班则核对机场和跨日到达。'],
  ['cn.wps.moffice_eng', 'WPS Office', '从最近、云文档或本地文件搜索，按文件名、路径和修改时间区分副本。表格先核对工作表和列名。编辑前确认原件，另存时避免覆盖。'],
  ['com.tencent.wemeet.app', '腾讯会议', '在会议列表核对日期、主题与发起人。打开详情查看时间和参会信息。加入会议或开启麦克风、摄像头前征得同意。'],
  ['com.netease.cloudmusic', '网易云音乐', '搜索后区分单曲、歌手和歌单。核对歌手、专辑及现场版或录音室版。查看歌单时注意播放顺序与排序方式。'],
  ['com.google.android.calendar', 'Google 日历', '先跳转到指定日期，核对可见日历和时区。区分全天事件与定时事件。修改重复日程前确认是单次还是整组。'],
  ['com.google.android.deskclock', 'Google 时钟', '先区分闹钟、计时器和秒表。设置闹钟时核对上午或下午、重复日期及启用状态，在列表确认下次响铃时间。'],
  ['com.google.android.apps.photos', 'Google 相册', '按日期、相册或地点查找照片，打开详情核对拍摄时间。区分本机与云端副本，删除、分享或修改备份前先确认。'],
  ['com.google.android.documentsui', 'Android 文件', '从侧栏选择本机存储或下载目录，核对文件名、大小和修改日期。文件选择器中的“打开”可能会将文件交给其他应用，先确认用途。'],
]

export const BUILT_IN_APP_CARDS: AppCardMap = {
  ...originalCards,
  ...Object.fromEntries(guides.map(([packageName, title, content]) => [packageName, { packageName, title, content }])),
}

export function createDefaultAppCards(): AppCardMap {
  return cloneAppCards(BUILT_IN_APP_CARDS)
}

export function loadAppCards(storage?: AppCardStorage) {
  return readAppCards(storage, true) ?? createDefaultAppCards()
}

// A recoverable display fallback is not a valid basis for overwriting the library.
function readAppCards(storage?: AppCardStorage, recover = false) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(APP_CARDS_KEY)
    if (raw === null) return createDefaultAppCards()
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)) return null
    // Only expand an exact copy of the former factory set. Users who removed,
    // edited or added cards can opt into the missing entries in the library.
    const current = value.version === 2
    const entries = current ? value.cards : value
    if (!isRecord(entries)) return null
    const cards = normalizeAppCards(entries)
    if (!recover && Object.keys(entries).length !== Object.keys(cards).length) return null
    if (!current && Object.keys(entries).length === Object.keys(originalCards).length &&
      Object.values(originalCards).every(({ packageName, title, content }) =>
        cards[packageName]?.title === title && cards[packageName].content === content)) {
      return createDefaultAppCards()
    }
    // An explicit empty object disables all cards. Reset restores the built-ins.
    return Object.keys(entries).length > 0 && !Object.keys(cards).length
      ? createDefaultAppCards()
      : cards
  } catch {
    return null
  }
}

/** Apply only packages edited since the caller's snapshot, preserving other tabs' changes. */
export function commitAppCards(base: AppCardMap, next: AppCardMap, storage?: AppCardStorage) {
  const current = readAppCards(storage)
  if (!current) return null
  const merged = { ...current }
  for (const id of Object.keys({ ...base, ...next })) {
    const before = JSON.stringify(base[id])
    const after = JSON.stringify(next[id])
    const stored = JSON.stringify(current[id])
    if (before === after || stored === after) continue
    if (stored !== before) return { cards: current, changed: true }
    if (next[id]) merged[id] = next[id]
    else delete merged[id]
  }
  return saveAppCards(merged, storage) ? { cards: merged, changed: false } : null
}

/** Returns false when the browser refused the write (quota / disabled storage). */
export function saveAppCards(appCards: AppCardMap, storage?: AppCardStorage) {
  try {
    const target = storage ?? globalThis.localStorage
    // Keep the editable JSON a plain map. The storage revision distinguishes a
    // deliberate three-card selection from the original factory set.
    target.setItem(APP_CARDS_KEY, JSON.stringify({ version: 2, cards: toEditableAppCardJson(appCards) }))
    return true
  } catch {
    return false
  }
}

export function serializeAppCards(appCards: AppCardMap) {
  return JSON.stringify(toEditableAppCardJson(appCards), null, 2)
}

export function parseAppCardsJson(raw: string) {
  const value: unknown = JSON.parse(raw)
  if (!isRecord(value)) throw new TypeError('Expected an object of app cards.')
  const cards = normalizeAppCards(value)
  if (Object.keys(value).length !== Object.keys(cards).length) {
    throw new TypeError('Expected app cards keyed by package name with non-empty content.')
  }
  return cards
}

export function resolveAppCard(appCards: AppCardMap, packageName?: string) {
  if (!packageName) {
    return undefined
  }
  return appCards[packageName]?.content
}

function normalizeAppCards(value: Record<string, unknown>): AppCardMap {
  const appCards: AppCardMap = {}
  for (const [packageName, entry] of Object.entries(value)) {
    if (!isPackageName(packageName)) {
      continue
    }
    const normalized = normalizeAppCardEntry(packageName, entry)
    if (normalized) {
      appCards[packageName] = normalized
    }
  }

  return appCards
}

function normalizeAppCardEntry(packageName: string, value: unknown): AppCard | null {
  if (typeof value === 'string') {
    const content = value.trim()
    return content ? { packageName, title: packageName, content } : null
  }

  if (!isRecord(value)) {
    return null
  }

  const title = typeof value.title === 'string' && value.title.trim() ? value.title.trim() : packageName
  const content = typeof value.content === 'string' ? value.content.trim() : ''
  return content ? { packageName, title, content } : null
}

function toEditableAppCardJson(appCards: AppCardMap) {
  return Object.fromEntries(
    Object.values(appCards)
      .sort((left, right) => left.packageName.localeCompare(right.packageName))
      .map((appCard) => [
        appCard.packageName,
        {
          title: appCard.title,
          content: appCard.content,
        },
      ]),
  )
}

function cloneAppCards(appCards: AppCardMap): AppCardMap {
  return Object.fromEntries(
    Object.entries(appCards).map(([packageName, appCard]) => [
      packageName,
      { ...appCard },
    ]),
  )
}

function isPackageName(value: string) {
  return /^[A-Za-z0-9_.-]+$/.test(value) && value.includes('.')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
