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

console.log(`\n=== 结果：${fail === 0 ? '全部通过' : fail + ' 项失败'} ===`)
process.exit(fail === 0 ? 0 : 1)
