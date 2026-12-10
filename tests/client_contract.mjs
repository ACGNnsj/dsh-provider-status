/**
 * 网页半边「契约」自测：不启动 DSH，检查 lib/client.js
 *   1. 是否按 DSH 的模块加载约定自注册（window.__ModuleLoader__.load）
 *   2. apply(ctx) 是否把一页注册进 settings.section
 *   3. 异常路径是否安静（没有 slots / slots.register 抛错 / ctx 是 undefined）
 *   4. 组件树是否套了 ErrorBoundary（渲染抛错不会带白屏）
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 安装目录>/DeepSeek Harness.exe" tests/client_contract.mjs
 */
import { readFileSync } from 'node:fs'

let captured = null
globalThis.window = { __ModuleLoader__: { load: (m) => { captured = m } } }

await import('../lib/client.js')

let fail = 0
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++ }

ok(!!captured, 'client.js 调用了 window.__ModuleLoader__.load')
ok(captured && captured.id === 'dsh-provider-status', 'bundle id 与包名一致（' + (captured && captured.id) + '）')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
ok(pkg.name === (captured && captured.id), `package.name 与 ModuleLoader id 一致（${pkg.name} / ${captured && captured.id}）`)
ok(captured && typeof captured.factory === 'function', 'factory 是函数')

/**
 * 极简 React 替身：够 factory 执行到导出，也能模拟一次渲染（不挂载 DOM）。
 * 故意不提供 Component —— 用来验证「没有 class 组件能力时错误边界退化成透传」。
 */
const renders = []
const ReactStub = {
  createElement: (t, p, ...c) => ({ t, p, c }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
  Fragment: 'Fragment',
}
const req = (name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require: ' + name)
}
let mod = null
try {
  mod = captured.factory(req)
  ok(true, 'factory 执行成功（没有意外 require）')
} catch (e) {
  ok(false, 'factory 抛错：' + String(e && e.message || e))
}
ok(mod && Array.isArray(mod.inject) && mod.inject.includes('slots'), '导出 inject 数组：' + JSON.stringify(mod && mod.inject))
ok(
  mod && Array.isArray(mod.inject)
    && mod.inject.every((n) => !n.startsWith('@deepseek-ai/')),
  'Cordis 级 inject 只含服务名，不含包名（包名写进来会导致 fiber 起不来）',
)
ok(mod && typeof mod.apply === 'function', '导出 apply 函数')
// 包级依赖必须写在 package.json 的 dsh.client.inject 里（boot 图排序）
{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const pkgInject = pkg.dsh && pkg.dsh.client && pkg.dsh.client.inject
  ok(Array.isArray(pkgInject), 'package.json 有 dsh.client.inject 数组')
  ok(
    Array.isArray(pkgInject) && pkgInject.includes('@deepseek-ai/dsh-client-ui-layout'),
    '包级依赖声明了 dsh-client-ui-layout',
  )
  ok(
    Array.isArray(pkgInject) && pkgInject.includes('@deepseek-ai/dsh-client-ui-sidebar'),
    '包级依赖声明了 dsh-client-ui-sidebar',
  )
}

// ── 注册路径 ────────────────────────────────────────────────────────────
const registered = []
const injectedSlots = []
const slotsCtx = {
  get: (k) => (k === 'slots'
    ? {
      inject: (slot, fn) => { injectedSlots.push(slot); fn() },
      register: (def, comp) => { registered.push({ def, comp }); return () => {} },
    }
    : undefined),
}
try {
  mod.apply(slotsCtx)
  const settingsReg = registered.find((r) => r.def.name === 'settings.section')
  ok(!!settingsReg, '注册了设置分区')
  ok(settingsReg && settingsReg.def.id === 'provider-status', '分区 id = provider-status')
  ok(settingsReg && typeof settingsReg.def.label === 'function' && settingsReg.def.label() === '供应商中心', '分区标题 = 供应商中心')
  ok(settingsReg && typeof settingsReg.comp === 'function', '分区组件是函数组件')
  ok(typeof (settingsReg && settingsReg.def.order) === 'number', '分区有排序号 ' + (settingsReg && settingsReg.def.order))

  // ── 侧边栏入口 ─────────────────────────────────────────────────────────
  const mainReg = registered.find((r) => r.def.name === 'main')
  ok(!!mainReg, '注册了 main 全局面板')
  ok(mainReg && mainReg.def.key === 'provider-status', 'main 槽 key = provider-status（侧栏点击后按此 key 选中）')
  ok(mainReg && typeof mainReg.comp === 'function', 'main 面板组件是函数组件')

  const panelReg = registered.find((r) => r.def.name === 'sidebar.panellist')
  ok(!!panelReg, '注册了 sidebar.panellist 侧栏行')
  ok(panelReg && panelReg.def.id === 'provider-status', '侧栏行 id = provider-status')
  ok(panelReg && typeof panelReg.def.label === 'function' && panelReg.def.label() === '供应商中心', '侧栏行标题 = 供应商中心')
  ok(panelReg && typeof panelReg.def.order === 'number', '侧栏行有排序号 ' + (panelReg && panelReg.def.order))
  ok(panelReg && typeof panelReg.comp === 'function', '侧栏行图标组件是函数组件')
  ok(injectedSlots.includes('main'), '往 main 槽位注入')
  ok(injectedSlots.includes('sidebar.panellist'), '往 sidebar.panellist 槽位注入')
} catch (e) {
  ok(false, 'apply 抛错：' + String(e && e.message || e))
}

// ── 异常路径：都不许抛 ──────────────────────────────────────────────────
const quiet = (label, fn) => {
  try { fn(); ok(true, label) } catch (e) { ok(false, label + ' —— 抛了：' + String(e && e.message || e)) }
}
quiet('apply(undefined) 不抛', () => mod.apply(undefined))
quiet('apply({}) 不抛', () => mod.apply({}))
quiet('没有 slots 服务时安静退出', () => mod.apply({ get: () => undefined }))
quiet('slots 缺 register 时安静退出', () => mod.apply({ get: () => ({ inject: () => {} }) }))
quiet('slots.register 抛错时被吞掉', () => mod.apply({
  get: () => ({ inject: (s, fn) => fn(), register: () => { throw new Error('DSH 版本不匹配') } }),
}))
// 宿主版本没有 main / sidebar.panellist 槽位时，侧栏注册失败不得影响设置页
quiet('侧栏槽位缺失时安静退出（设置页仍注册）', () => {
  const regs = []
  mod.apply({
    get: (k) => (k === 'slots'
      ? {
        inject: (slot, fn) => { if (slot === 'settings.section') fn() },
        register: (def, comp) => { regs.push({ def, comp }); return () => {} },
      }
      : undefined),
  })
  ok(regs.some((r) => r.def.name === 'settings.section'), '侧栏槽位缺失时设置页仍注册成功')
})

// ── 组件树：应能渲染出根节点，且不抛 ────────────────────────────────────
const settingsReg = registered.find((r) => r.def.name === 'settings.section')
const Panel = settingsReg && settingsReg.comp
if (typeof Panel === 'function') {
  quiet('Panel() 渲染不抛异常', () => { renders.push(Panel()) })
  const node = renders[0]
  ok(!!node, 'Panel 返回了节点')
  // Panel 应把真实内容包进错误边界
  const isBoundaryWrapper = node && node.t && node.t.name === 'Boundary'
  const hasBoundaryOrInner = node && (isBoundaryWrapper || (node.p && node.p.children) || node.c)
  ok(!!hasBoundaryOrInner, '组件树里包含错误边界/内层组件')
}

// 侧栏行图标组件也应能渲染出 SVG 根节点
const panelReg = registered.find((r) => r.def.name === 'sidebar.panellist')
if (panelReg && typeof panelReg.comp === 'function') {
  quiet('侧栏图标组件渲染不抛异常', () => { renders.push(panelReg.comp({ size: 16 })) })
  const iconNode = renders[renders.length - 1]
  ok(!!iconNode && iconNode.t === 'svg', '侧栏图标根节点是 svg')
}

// ── 状态标签：必须显示真实状态，不能一律显示「不可用」────────────────────
// 回归点：StatusChip 是 React 组件，收到的永远是 **props 对象**。
// 早先写成 `const StatusChip = (state) => STATUS_STATE[state]`，
// 于是 props 对象查不到 → 一律落到 INVALID（「不可用」）——
// 真机上 40 个渠道的状态灯全是灰的。
// 状态逻辑已抽成纯函数 statusChipOf，这里直接验它。
{
  const chipOf = mod && mod.statusChipOf
  ok(typeof chipOf === 'function', '导出了 statusChipOf（状态标签的纯逻辑）')
  if (typeof chipOf === 'function') {
    ok(chipOf('BUSY').text === '占用中', 'BUSY → 占用中')
    ok(chipOf('WARM').text === '近期活跃', 'WARM → 近期活跃')
    ok(chipOf('IDLE').text === '闲置', 'IDLE → 闲置')
    ok(chipOf('INVALID').text === '不可用', 'INVALID → 不可用')
    // React 组件传进来的是 props 对象 —— 这条才是真正的回归点
    ok(chipOf({ state: 'BUSY' }).text === '占用中', 'props 对象 {state:"BUSY"} → 占用中（React 实际传法）')
    ok(chipOf({ state: 'WARM' }).text === '近期活跃', 'props 对象 {state:"WARM"} → 近期活跃')
    ok(chipOf({ state: 'IDLE' }).text === '闲置', 'props 对象 {state:"IDLE"} → 闲置')
    ok(chipOf({ state: 'BUSY' }).text !== '不可用', 'props 对象不会误落到「不可用」')
  }
  const StatusPanel = mod && mod.StatusPanel
  ok(typeof StatusPanel === 'function', '导出了 StatusPanel')
}

// ── 用量统计：数字格式化与占比（纯逻辑）───────────────────────────────────
// 回归点：token 数必须能读懂（1.2K / 12.35M），占比必须带百分号，
// 而且分母为 0 时不能变成 NaN% —— 页面刚打开、还没读到数据就会走到这里。
{
  const fmt = mod && mod.usageFmtNum
  const share = mod && mod.usageShare
  const label = mod && mod.usageRangeLabel
  ok(typeof fmt === 'function', '导出了 usageFmtNum')
  ok(typeof share === 'function', '导出了 usageShare')
  ok(typeof label === 'function', '导出了 usageRangeLabel')
  if (typeof fmt === 'function') {
    ok(fmt(0) === '0', '0 → 0')
    ok(fmt(999) === '999', '999 → 999（不到 K 不缩写）')
    ok(fmt(1234) === '1.2K', '1234 → 1.2K')
    ok(fmt(12345) === '12.3K', '12345 → 12.3K')
    ok(fmt(12345678) === '12.35M', '12345678 → 12.35M')
    ok(fmt(1234567890) === '1.23B', '1234567890 → 1.23B')
    ok(!fmt(NaN).includes('NaN'), 'NaN 不会渲染成 NaN')
    ok(fmt(undefined) === '0', 'undefined → 0')
  }
  if (typeof share === 'function') {
    ok(share(1, 2) === '50.0%', '1/2 → 50.0%')
    ok(share(1, 3) === '33.3%', '1/3 → 33.3%')
    ok(share(1, 4) === '25.0%', '1/4 → 25.0%')
    ok(share(0.005, 1) === '0.50%', '0.5% → 0.50%')
    ok(share(5, 0) === '—', '分母为 0 → —（不显示 NaN%）')
    ok(share(1, 0) === '—', '分母为 0 → —')
    ok(share(0.0001, 1) === '<0.1%', '极小占比 → <0.1%')
    ok(!share(1, 0).includes('NaN'), '占比不会出现 NaN%')
  }
  if (typeof label === 'function') {
    ok(label('today') === '今天', 'today → 今天')
    ok(label('7d') === '近 7 天', '7d → 近 7 天')
    ok(label('30d') === '近 30 天', '30d → 近 30 天')
    ok(label('all') === '全部', 'all → 全部')
    ok(label('乱写的') === '全部', '未知窗口 → 全部')
  }
  ok(typeof (mod && mod.UsagePanel) === 'function', '导出了 UsagePanel')
}

// ── 用量讲法（S3 / 04）──────────────────────────────────────────────────────
// 回归点（05 原型 §3）：切窗旧数必须清（占位文案在源码）、零桶恒显、partial 两层同讲法、
// 未覆盖置底不补算。每处都留源码/纯逻辑断言，真机只验呈现不猜口径。
{
  const windowTextOf = mod && mod.usageWindowText
  const exactNumOf = mod && mod.usageExactNum
  const bucketTextOf = mod && mod.usageBucketText
  const partialNoteOf = mod && mod.usagePartialNote
  const barPctOf = mod && mod.usageBarPct
  const uncoveredOf = mod && mod.usageUncoveredOf
  ok(typeof windowTextOf === 'function', '导出了 usageWindowText（常驻窗口行文案）')
  ok(typeof exactNumOf === 'function', '导出了 usageExactNum（精确千分位）')
  ok(typeof bucketTextOf === 'function', '导出了 usageBucketText（精确/缩写切换）')
  ok(typeof partialNoteOf === 'function', '导出了 usagePartialNote（partial 行内讲法）')
  ok(typeof barPctOf === 'function', '导出了 usageBarPct（占比条段宽）')
  ok(typeof uncoveredOf === 'function', '导出了 usageUncoveredOf（未覆盖量行）')
  if (typeof windowTextOf === 'function') {
    ok(windowTextOf('7d', { from: '2026-12-04', to: '2026-12-10' }) === '近 7 天（2026-12-04 ～ 2026-12-10）',
      '窗口行带日期范围：' + windowTextOf('7d', { from: '2026-12-04', to: '2026-12-10' }))
    ok(windowTextOf('today', { from: '2026-12-10', to: '2026-12-10' }) === '今天（2026-12-10）',
      '单日窗口只写一个日期')
    ok(windowTextOf('all', { from: null, to: null }) === '全部', '全部窗口无日期范围时只写窗口名')
  }
  if (typeof exactNumOf === 'function') {
    ok(exactNumOf(19000000) === '19,000,000', '精确值千分位：' + exactNumOf(19000000))
    ok(exactNumOf(undefined) === '0', '精确值 undefined → 0（不渲染 NaN）')
  }
  if (typeof bucketTextOf === 'function') {
    ok(bucketTextOf(12345, true) === '12,345', '精确模式走千分位')
    ok(bucketTextOf(12345, false) === '12.3K', '缩写模式沿用 usageFmtNum 契约')
  }
  if (typeof partialNoteOf === 'function') {
    const note = partialNoteOf({ requests: 42 })
    ok(note.includes('仅明确归属 42 次'), 'partial 行内讲法含明确归属次数：' + note)
    ok(note.includes('未硬分摊') && note.includes('不会等于汇总'), 'partial 行内讲法明说未分摊、行和≠汇总')
    ok(partialNoteOf({}).includes('仅含明确归属部分'), '没数字时只讲口径不硬凑次数')
    ok(partialNoteOf(null).includes('未硬分摊'), 'partial 讲法空对象不抛')
  }
  if (typeof barPctOf === 'function') {
    ok(barPctOf(50, 100) === 50, '占比条段宽 50/100 → 50')
    ok(barPctOf(0, 100) === 0, '零桶段宽 0（由芯片承担为零含义）')
    ok(barPctOf(10, 0) === 0, '总量为 0 时段宽 0（不除零）')
    ok(barPctOf(150, 100) === 100, '占比超界钳到 100')
  }
  if (typeof uncoveredOf === 'function') {
    ok(uncoveredOf({ totalTokens: 100, attributedTokens: 100, uncoveredActive: 0 }) === null,
      '无差额无未覆盖会话时不出未覆盖行')
    const u = uncoveredOf({ totalTokens: 1250000, attributedTokens: 1000000, uncoveredActive: 3 })
    ok(u && u.diff === 250000 && u.count === 3, '未覆盖行带差额与会话数：' + JSON.stringify(u))
    ok(u && u.text.includes('250.0K') && u.text.includes('250,000'), '未覆盖行同显缩写与精确差额')
    ok(u && u.text.includes('没有细分不是 0，也不补算') && u.text.includes('没有四桶拆分'),
      '未覆盖行明说不补算、无四桶拆分')
  }
  // 源码级回归（真机验收对照）：切窗清数占位、零值虚线 chip、aria-expanded 真 button、双空态、live 播报。
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const usageSrc = src.slice(src.indexOf('function UsagePanel'), src.indexOf('function PanelInner'))
  ok(usageSrc.includes('上一窗口数据已清除，此刻空白不是本窗为零'), '切窗占位明说「空白不是本窗为零」')
  ok(usageSrc.includes('borderStyle: \'dashed\'') || (usageSrc.includes('dashed') && usageSrc.includes('zeroChipStyle')),
    '零值桶虚线 chip 样式在源码（恒显不消失）')
  ok(usageSrc.includes("'aria-expanded'") && usageSrc.includes("type: 'button'"), '展开/收起是真 button + aria-expanded')
  ok(usageSrc.includes("'aria-live': 'polite'"), '常驻窗口行带 aria-live 播报')
  ok(usageSrc.includes('清除搜索，显示全部'), '搜索无命中空态带清除动作')
  ok(usageSrc.includes('）里没有用量数据'), '窗口真无数据空态与搜索空态分开')
  ok(usageSrc.includes('展开全部') && usageSrc.includes('收起全部'), '展开全部/收起全部在源码')
  ok(usageSrc.includes('搜索命中'), '搜索命中徽章/计数在源码')
}

// ── 选用路径（S1 / 02）─────────────────────────────────────────────────────────
// 回归点：
//   · 主钮/推荐条曾静默 pick(models[0]) —— 多模型时选错模型还神不知鬼不觉；
//   · currentSessionId 取不到时回退 ids[0] —— 「没有打开的会话」会被悄悄投到随机会话；
//   · onSelectModel 成功无任何本页回执 —— 以为失败会重复点、以为成功在别处生效。
// 这些纯逻辑单独导出后，契约测试能钉死「无会话零误投 / 连点只发一次 / 单模型写明 modelId」。
{
  const pickActionOf = mod && mod.pickActionOf
  const feedbackOf = mod && mod.feedbackOf
  const sessionTitleOf = mod && mod.sessionTitleOf
  const pickGateOf = mod && mod.pickGateOf
  const rankReasonOf = mod && mod.rankReasonOf
  const dormantNoteOf = mod && mod.dormantNoteOf
  ok(typeof pickActionOf === 'function', '导出了 pickActionOf（选用动作纯逻辑）')
  ok(typeof pickGateOf === 'function', '导出了 pickGateOf（选用门槛单点判定）')
  ok(typeof rankReasonOf === 'function', '导出了 rankReasonOf（排序理由）')
  ok(typeof dormantNoteOf === 'function', '导出了 dormantNoteOf（未配置分组隔断）')
  ok(typeof feedbackOf === 'function', '导出了 feedbackOf（回执纯逻辑）')
  ok(typeof sessionTitleOf === 'function', '导出了 sessionTitleOf（目标会话标题纯逻辑）')
  if (typeof pickActionOf === 'function') {
    const P = (models) => ({ providerId: 'p1', state: 'IDLE', configured: true, models })
    // 验收 A3：「无会话不投」—— 不论单/多模型，取不到当前会话一律不开投
    ok(pickActionOf(P([{ modelId: 'a' }]), '').action === 'error', '无当前会话 + 单模型 → error（不静默投）')
    ok(pickActionOf(P([{ modelId: 'a' }, { modelId: 'b' }]), '').action === 'error', '无当前会话 + 多模型 → error（不静默投）')
    ok(pickActionOf(P([{ modelId: 'a' }]), undefined).action === 'error', 'undefined 会话 id → error')
    ok(pickActionOf(null, 's1').action === 'error', 'provider 为空 → error')
    // 验收 A9：「无空回退」—— 多模型时主路径只能展开，绝不替用户选 models[0]
    const many = pickActionOf(P([{ modelId: 'a' }, { modelId: 'b' }]), 's1')
    ok(many.action === 'expand', '多模型主按钮 → expand（不选用）')
    ok(!many.modelId, '多模型主按钮不带 modelId（绝不静默 models[0]）')
    // 单模型：恰恰在这时可以直选，且模型 id 必须写明在动作里
    const one = pickActionOf(P([{ modelId: 'deepseek-v4' }]), 's1')
    ok(one.action === 'select' && one.modelId === 'deepseek-v4' && one.providerId === 'p1' && one.sessionId === 's1',
      '单模型 → select 且带明示 modelId（' + JSON.stringify(one) + '）')
    ok(pickActionOf(P([]), 's1').action === 'nomodel', '模型数为 0 → nomodel（不空投，也不误报「没开会话」）')
  }
  if (typeof pickGateOf === 'function') {
    // 验收 A10/A11：门槛单点判定，卡片与表格对同一 provider 必须同结论
    const base = { providerId: 'p1', state: 'IDLE', configured: true, models: [{ modelId: 'a' }] }
    ok(pickGateOf(base).enabled === true, 'IDLE + 已配置 + 非 dormant → 可选用')
    const cases = [
      [Object.assign({}, base, { configured: false }), '配置里没有'],
      [Object.assign({}, base, { dormant: true }), '未配置的厂商'],
      [Object.assign({}, base, { state: 'BUSY' }), '占用中'],
      [Object.assign({}, base, { state: 'WARM' }), '近期活跃'],
      [Object.assign({}, base, { state: 'INVALID' }), '不可用'],
      [null, '没有渠道数据'],
    ]
    for (const [p, hint] of cases) {
      const g = pickGateOf(p)
      ok(g.enabled === false, '不可选用：' + hint)
      ok(typeof g.reason === 'string' && g.reason.length > 0, '不可选用必须写原因：' + hint + ' → ' + g.reason)
    }
    // 同一对象判定两次必须同结论（无隐藏状态、无随机）
    const once = pickGateOf(base), twice = pickGateOf(Object.assign({}, base))
    ok(once.enabled === twice.enabled && once.reason === twice.reason, '同一 provider 反复判定结论一致（双视图同源）')
  }
  if (typeof rankReasonOf === 'function') {
    ok(rankReasonOf({ state: 'IDLE', idleDurationMs: null }) === '从未占用', '从未占用 → 从未占用')
    ok(rankReasonOf({ state: 'IDLE', idleDurationMs: 3 * 60000 }) === '闲置 3m', '闲置 3 分钟 → 闲置 3m')
    ok(rankReasonOf({ state: 'IDLE', idleDurationMs: 5 * 3600000 }) === '闲置 5h', '闲置 5 小时 → 闲置 5h')
    ok(rankReasonOf({ state: 'IDLE', idleDurationMs: 3 * 86400000 }) === '闲置 3d', '闲置 3 天 → 闲置 3d')
    ok(rankReasonOf({ state: 'BUSY', busyCount: 2 }) === '占用 2 个会话', '占用 → 占用 N 个会话')
    ok(rankReasonOf({ state: 'INVALID' }) === '不可用', '不可用 → 不可用')
    ok(typeof rankReasonOf({ state: 'WARM', lastActiveAt: Date.now() - 60000 }) === 'string', '近期活跃给得出理由')
  }
  if (typeof dormantNoteOf === 'function') {
    // 隔断行只在首个 dormant 前出现一次，说明里带 dormant 计数、提示先配凭据
    const list = [
      { providerId: 'a' }, { providerId: 'b' },
      { providerId: 'c', dormant: true }, { providerId: 'd', dormant: true },
    ]
    ok(dormantNoteOf(list[0], 0, list) === null, '已配置行不给隔断')
    ok(dormantNoteOf(list[3], 3, list) === null, '非首个 dormant 行不重复给隔断')
    const note = dormantNoteOf(list[2], 2, list)
    ok(typeof note === 'string' && note.includes('2 个'), '首个 dormant 行给隔断且带计数：' + note)
    ok(note && note.includes('配好凭据'), '隔断说明提示先配凭据：' + note)
    ok(dormantNoteOf(list[0], 0, [{ providerId: 'x' }]) === null, '全已配置时无隔断')
  }
  if (typeof feedbackOf === 'function') {
    const okFb = feedbackOf({ ok: true, sessionId: 's1', providerId: 'p1', modelId: 'deepseek-v4', previousModelId: 'old-m' }, 1700000000000)
    ok(okFb.tone === 'ok' && okFb.providerId === 'p1' && okFb.modelId === 'deepseek-v4' && okFb.sessionId === 's1'
      && okFb.previousModelId === 'old-m' && okFb.at === 1700000000000,
      '成功 → 绿条字段齐（会话/provider/model/原模型/时间）')
    ok(okFb.text.includes('已切换') && okFb.text.includes('deepseek-v4'), '成功文案含目标与「已切换」')
    const badFb = feedbackOf({ ok: false, sessionId: 's1', providerId: 'p1', modelId: 'deepseek-v4', error: 'NO_ADAPTER: no adapter registered' }, 1700000000000)
    ok(badFb.tone === 'err' && badFb.error.includes('NO_ADAPTER'), '失败 → 红条保留原始错误原文')
    ok(badFb.text.includes('切换失败'), '失败文案明示「切换失败」')
    ok(badFb.canRetry === true && badFb.providerId === 'p1' && badFb.modelId === 'deepseek-v4', '失败带同 provider/model 的重试参数')
    ok(feedbackOf(null, 1) === null, '空事件 → null（不渲染空条）')
    ok(feedbackOf({}, 1) === null, '无成败标记 → null')
  }
  if (typeof sessionTitleOf === 'function') {
    ok(sessionTitleOf({ title: '修登录', id: 'x1' }) === '修登录', '有标题 → 用标题')
    ok(sessionTitleOf({ id: 'x1' }) === 'x1', '无标题 → 回落 id')
    ok(sessionTitleOf({ title: '   ', id: 'x1' }) === 'x1', '空白标题 → 回落 id')
    ok(sessionTitleOf(null) === '', '空会话 → 空串')
  }
  // 源码静态断言：静默 models[0] 选用与 ids[0] 回退不得复活
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  ok(!/pick\(p,\s*p\.models\[0\]/.test(src), '源码无 pick(p, p.models[0]) 静默选用残留')
  ok(!/ids\[0\]/.test(src), '源码无 ids[0] 回退残留')
  ok(/exports\.pickActionOf/.test(src) && /exports\.feedbackOf/.test(src), '纯逻辑确已导出')
}

// ── 逐行换安全对齐（S4 / 05）──────────────────────────────────────────────────
// 回归点（01 审计 3-1/3-2/3-3/3-10）：
//   · 逐行「换」曾无预演直接写盘，与批量换安全等级倒挂；
//   · 目标曾预选字典序首项，误点「确定」即换到任意供应商；
//   · 逐行换回执塞进「补定义」同步结果表混名；
//   · volatile 只在批量预演里警告，逐行行内看不见。
// 状态机与模型清单抽成纯逻辑钉死；scan 侧 volatile/modelIds 用源码断言（EFFECTIVE 行已有 planRewrite volatile）。
{
  const rowSwapStepOf = mod && mod.rowSwapStepOf
  const modelListOf = mod && mod.modelListOf
  ok(typeof rowSwapStepOf === 'function', '导出了 rowSwapStepOf（逐行换状态机）')
  ok(typeof modelListOf === 'function', '导出了 modelListOf（目标供应商模型清单）')
  if (typeof rowSwapStepOf === 'function') {
    const base = { from: 'a', to: '', model: '', preview: null, file: 'f', line: 1 }
    ok(rowSwapStepOf(base).step === 'pick', '未选目标 → pick 步（不预选，确认不可达）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'b' })).step === 'preview', '选了目标未预演 → preview 步（先预演）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'b', preview: { edits: [{ file: 'f', line: 1 }] } })).step === 'confirm',
      '预演命中本行 → confirm 步（可确认）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'b', preview: { edits: [{ file: 'other', line: 9 }] } })).step === 'preview',
      '预演未命中本行/file 对不上 → 退回 preview（不猜着改）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'b', file: '', preview: { edits: [{ file: 'f', line: 1 }] } })).step === 'preview',
      '没锁定行（file 空）→ preview（不猜行，绝不到确认）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'b', preview: { edits: [] }, model: 'm1' })).step === 'preview',
      '预演空 edits → preview（不写盘）')
    ok(rowSwapStepOf(Object.assign({}, base, { to: 'a' })).step === 'pick', '目标=当前供应商 → pick（同家不换）')
    ok(rowSwapStepOf(null).step === 'pick', '空状态 → pick（不抛）')
  }
  if (typeof modelListOf === 'function') {
    const ov = {
      profiles: [{ providers: [{ name: 'b', modelIds: ['b-1', 'b-2'] }, { name: 'a', modelIds: null }] }],
      providers: [
        { name: 'b', meta: { models: 'b-1,b-3' } },
        { name: 'c', meta: { models: '' } },
      ],
    }
    const lb = modelListOf(ov, 'b')
    ok(Array.isArray(lb) && lb.includes('b-1') && lb.includes('b-2'), '清单含 profiles[].providers[].modelIds：' + JSON.stringify(lb))
    ok(modelListOf(ov, 'a').length === 0, '无清单时空数组 → 前端退回自由文本')
    ok(modelListOf(ov, 'nope').length === 0, '未知供应商 → 空数组（不抛）')
    ok(modelListOf(null, 'b').length === 0, 'overview 为空 → 空数组')
  }
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const scanSrc = readFileSync(new URL('../lib/scan.js', import.meta.url), 'utf8')
  ok(!/swapTargets\[0\]/.test(src), '源码无 swapTargets[0] 预选残留（目标永不预填）')
  ok(src.includes("volatile ? SubItem('注意'"), '逐行副行源码带 volatile 行内标记')
  ok(scanSrc.includes("volatile: r.kind === 'overlay' || r.kind === 'plugin-patch'"), 'scan refs 行注 volatile（与 planRewrite 同口径）')
  ok(scanSrc.includes('modelIds'), 'scan 下发 modelIds 清单（overview 源头）')
  ok(/exports\.rowSwapStepOf/.test(src) && /exports\.modelListOf/.test(src), 'S4 纯逻辑确已导出')
}

console.log(`\n=== 结果：${fail === 0 ? '全部通过' : fail + ' 项失败'} ===`)
// ── 审计定位与分流（S5 / 06）──────────────────────────────────────────────
// 回归点（01 审计 3-4～3-7）：悬空计数页签无角标；引用表无筛选/搜索、图例只在表尾；
// 悬空行无法一键带入处置；「一键同步（补定义）」名实错位、三动作无分流说明。
{
  const auditDanglingCountOf = mod && mod.auditDanglingCountOf
  const auditVerdictFilterOf = mod && mod.auditVerdictFilterOf
  const auditSearchTextOf = mod && mod.auditSearchTextOf
  const auditCountsOf = mod && mod.auditCountsOf
  const auditRowActionOf = mod && mod.auditRowActionOf
  ok(typeof auditDanglingCountOf === 'function', '导出了 auditDanglingCountOf（页签角标计数）')
  ok(typeof auditVerdictFilterOf === 'function', '导出了 auditVerdictFilterOf（判定筛选）')
  ok(typeof auditSearchTextOf === 'function', '导出了 auditSearchTextOf（搜索文本）')
  ok(typeof auditCountsOf === 'function', '导出了 auditCountsOf（角标/筛选/计数同源）')
  ok(typeof auditRowActionOf === 'function', '导出了 auditRowActionOf（悬空行带入判定）')
  const rows = [
    { provider: 'magpie', profile: 'desktop', model: 'm1', kind: 'profile', verdict: 'dangling', ignored: false },
    { provider: 'magpie-responses', profile: 'headless', model: 'm2', kind: 'profile', verdict: 'dangling', ignored: true },
    { provider: 'easy-cliproxyapi', profile: 'headless', model: '', kind: 'overlay', verdict: 'missing', ignored: false },
    { provider: 'magpie', profile: 'bili-duty', model: 'm3', kind: 'profile', verdict: 'ok', ignored: false },
    { provider: 'DeepSeek-Pro', profile: 'desktop', model: 'deepseek-chat', kind: 'profile', verdict: 'ok', ignored: false },
  ]
  if (typeof auditDanglingCountOf === 'function') {
    ok(auditDanglingCountOf(rows) === 1, '角标计数只数未忽略悬空（ignored 不计）')
    ok(auditDanglingCountOf({ refs: rows }) === 1, '入参为 refs 结果对象 → 同样只数未忽略悬空')
    ok(auditDanglingCountOf(null) === 0 && auditDanglingCountOf({}) === 0 && auditDanglingCountOf({ refs: 'x' }) === 0, '无数据 → 0（不抛）')
  }
  if (typeof auditVerdictFilterOf === 'function') {
    ok(auditVerdictFilterOf(rows, 'only-dangling').length === 1, '仅悬空 → 只留悬空·可补未忽略行')
    ok(auditVerdictFilterOf(rows, 'only-missing').length === 1, '仅缺定义 → 只留缺定义行')
    ok(auditVerdictFilterOf(rows, 'all').length === rows.length, '全部 → 不过滤')
    ok(auditVerdictFilterOf(null, 'only-dangling').length === 0, '空输入 → 空数组（不抛）')
  }
  if (typeof auditSearchTextOf === 'function') {
    const hit = (q) => auditVerdictFilterOf && auditVerdictFilterOf(rows, 'all', q).length
    ok(typeof auditSearchTextOf(rows[0]) === 'string' && auditSearchTextOf(rows[0]).includes('magpie'), '搜索文本含 provider')
    ok(auditSearchTextOf(rows[4]).includes('DeepSeek-Pro') && auditSearchTextOf(rows[4]).includes('deepseek-chat'), '搜索文本含显示名与模型')
    ok(hit('magpie') === 3, '搜 magpie → 命中有忽略行在内的 3 行（搜索不先丢忽略）')
    ok(hit('desktop') === 2, '搜 profile desktop → 2 行')
    ok(hit('m1') === 1, '搜模型 m1 → 1 行')
    ok(hit('') === rows.length && hit('  ') === rows.length, '空/空白 query → 不过滤')
  }
  if (typeof auditCountsOf === 'function') {
    const cc = auditCountsOf(rows)
    ok(cc.dangling === 1 && cc.total === rows.length, 'counts 含悬空数与总数：' + JSON.stringify(cc))
    ok(cc.byVerdict && cc.byVerdict.dangling === 2 && cc.byVerdict.missing === 1 && cc.byVerdict.ok === 2,
      'byVerdict 原样计数（含已忽略），与角标口径分开写明：' + JSON.stringify(cc.byVerdict))
    const c0 = auditCountsOf(null)
    ok(c0.dangling === 0 && c0.total === 0 && c0.byVerdict, '空输入 counts 兜底（不抛）')
  }
  if (typeof auditRowActionOf === 'function') {
    ok(auditRowActionOf({ verdict: 'dangling', ignored: false, provider: 'a' }) === 'sync',
      '未忽略悬空 → 带入补定义计划')
    ok(auditRowActionOf({ verdict: 'dangling', ignored: true, provider: 'a' }) === '',
      '已忽略悬空 → 无带入（先恢复再处置）')
    ok(auditRowActionOf({ verdict: 'ok', ignored: false, provider: 'a' }) === 'swap',
      '正常行 → 带入批量换「从」')
    ok(auditRowActionOf({ verdict: 'missing', ignored: false, provider: 'a' }) === 'swap',
      '缺定义行 → 带入批量换「从」')
    ok(auditRowActionOf(null) === '' && auditRowActionOf({}) === '', '空行 → 空（不抛）')
  }
  const src = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  ok(/exports\.auditDanglingCountOf/.test(src) && /exports\.auditCountsOf/.test(src), 'S5 纯逻辑确已导出')
  ok(src.includes('生成补定义计划'), '补定义按钮改名为名实相符文案「生成补定义计划」')
  ok(!src.includes("'一键同步（补定义）'"), '旧按钮名「一键同步（补定义）」不得作为按钮文案残留')
  ok(src.includes('auditDanglingCountOf(refs)'), '页签角标与审计页计数同源（auditDanglingCountOf(refs)）')
  ok(src.includes('判定口径：'), '判定图例贴表头（源码含「判定口径：」）')
  ok(src.includes('三个动作的分工'), '三动作分流说明出现（源码含「三个动作的分工」）')
}

process.exit(fail === 0 ? 0 : 1)
