#!/usr/bin/env node
'use strict'
// 「上课期间发送的呼叫,课间开始 3 分钟后再呼出」专项测试
// 实例需: ALLOW_INIT_PWD=1 LOGIN_MAX_FAILS=100 BREAK_POP_DELAY_MS=120000 (空库)
// 用法: BASE=http://127.0.0.1:8100 node test4.js
// 说明: 用「把课表节次挪到当前 N 分钟前」来模拟课间刚/已开始,避免真的等 3 分钟。

const BASE = process.env.BASE || 'http://127.0.0.1:8080'
const DELAY = 120000
const ADMIN_PWD = String.fromCharCode(97, 100, 109, 105, 110, 49, 50, 51)
// 建班/加老师的初始密码直接用接口返回的 initPassword,不硬编码

let pass = 0, fail = 0
function ok(n, c, e) {
  if (c) { pass++; console.log('  ✓ ' + n) }
  else { fail++; console.log('  ✗ ' + n + (e !== undefined ? '  -> ' + JSON.stringify(e).slice(0, 200) : '')) }
}
function group(t) { console.log('\n' + t) }
const sleep = (ms) => new Promise((x) => setTimeout(x, ms))
const TICK = 3800

async function req(path, opts = {}) {
  const h = { 'Content-Type': 'application/json' }
  if (opts.token) h['X-Caller-Token'] = opts.token
  const r = await fetch(BASE + path, {
    method: opts.method || 'GET', headers: h,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  const txt = await r.text()
  let d = null
  try { d = JSON.parse(txt) } catch (e) { d = { _raw: txt.slice(0, 200) } }
  return { status: r.status, d }
}
const login = (u, p) => req('/api/login', { method: 'POST', body: { username: u, password: p } })

const d = new Date()
const HH = ('0' + d.getHours()).slice(-2)
const MM = d.getMinutes()
const hm = (m) => HH + ':' + ('0' + m).slice(-2)
const ALL_DAY = [{ name: '全天课', start: '00:00', end: '23:59' }]
const ended = (n) => [{ name: '已下课', start: hm(MM - n - 1), end: hm(MM - n) }]
const setTT = (t, periods) => req('/api/timetable/' + encodeURIComponent('小学'), {
  method: 'PUT', token: t, body: { periods },
})

async function main() {
  if (MM < 8) { console.log('当前分钟内不足 8 分钟,请稍后重跑(避免构造的课表跨小时/跨天)'); return }

  group('0. 准备')
  const a = await login('admin', ADMIN_PWD)
  ok('admin 登录', a.status === 200 && !!a.d.token, a.status)
  const adminT = a.d.token
  const c = await req('/api/classes', {
    method: 'POST', token: adminT, body: { stage: '小学', grade: '三年级', classNo: 9 },
  })
  ok('建班成功', c.status === 201, c.d)
  const cls = c.d.class, ca = c.d.admin, key = c.d.deviceKey
  const l = await login(ca.username, ca.initPassword)
  ok('班级管理员登录', l.status === 200, l.status)
  const caT = l.d.token
  const s = await req('/api/classes/' + cls.id + '/students', {
    method: 'POST', token: caT, body: { names: ['测试甲', '测试乙'] },
  })
  ok('添加学生', s.status === 201 && s.d.added === 2, s.d)
  const sub = (await req('/api/subjects', { token: caT })).d.subjects[0]
  const t = await req('/api/classes/' + cls.id + '/teachers', {
    method: 'POST', token: caT, body: { name: '测试老师', subjectId: sub.id },
  })
  ok('添加任课老师', t.status === 201, t.d)
  const tl = await login(t.d.teacher.username, t.d.initPassword)
  ok('老师登录', tl.status === 200, tl.status)
  const tT = tl.d.token, stu = s.d.students[0].id
  const send = (extra) => req('/api/calls', {
    method: 'POST', token: tT,
    body: Object.assign({ classId: cls.id, studentIds: [stu], message: '排队测试' }, extra || {}),
  })
  const panel = () => req('/api/panel/state?key=' + key)

  group('1. 上课时段:排队,不弹窗')
  ok('设为全天上课', (await setTT(adminT, ALL_DAY)).status === 200)
  let r = await send()
  ok('上课中发呼叫 -> queued', r.status === 201 && r.d.queued === true && r.d.call.status === 'queued', r.d)
  const callId = r.d.call.id
  let p = await panel()
  ok('一体机未弹出', p.d.active.length === 1 && p.d.active[0].status === 'queued', p.d.active)
  ok('isBreak=false', p.d.isBreak === false, p.d.isBreak)
  ok('上课中 popDelayMs=0 / popAt=null', p.d.popDelayMs === 0 && p.d.popAt === null,
    { popDelayMs: p.d.popDelayMs, popAt: p.d.popAt })

  group('2. 课间刚开始(未满 3 分钟):仍不弹')
  ok('课表改为 1 分钟前下课', (await setTT(adminT, ended(1))).status === 200)
  p = await panel()
  ok('isBreak=true', p.d.isBreak === true, p.d.isBreak)
  ok('popAt 是数字', typeof p.d.popAt === 'number', p.d.popAt)
  ok('popDelayMs>0 且 < 延迟上限', p.d.popDelayMs > 0 && p.d.popDelayMs < DELAY, p.d.popDelayMs)
  ok('popAt ≈ serverTime + popDelayMs',
    Math.abs(p.d.popAt - (p.d.serverTime + p.d.popDelayMs)) < 1500,
    { popAt: p.d.popAt, serverTime: p.d.serverTime, popDelayMs: p.d.popDelayMs })
  await sleep(TICK)
  p = await panel()
  ok('等一个 tick 后仍 queued', p.d.active.find((x) => x.id === callId).status === 'queued', p.d.active)

  group('3. 课间当场发的呼叫 / 紧急呼叫不受延迟影响')
  r = await send()
  ok('课间当场发 -> 立即 showing', r.status === 201 && r.d.queued === false && r.d.call.status === 'showing', r.d)
  ok('切回全天上课', (await setTT(adminT, ALL_DAY)).status === 200)
  r = await send({ priority: 'urgent' })
  ok('上课中紧急呼叫 -> 立即 showing', r.status === 201 && r.d.queued === false && r.d.call.status === 'showing', r.d)

  group('4. 课间开始满 3 分钟:排队呼叫弹出')
  r = await send()
  const q2 = r.d.call.id
  ok('课表改为 3 分钟前下课', (await setTT(adminT, ended(3))).status === 200)
  p = await panel()
  ok('popDelayMs=0(已到点)', p.d.popDelayMs === 0, p.d.popDelayMs)
  await sleep(TICK)
  p = await panel()
  const q2s = p.d.active.find((x) => x.id === q2)
  ok('排队呼叫自动转 showing', !!q2s && q2s.status === 'showing',
    p.d.active.map((x) => [x.id, x.status]))

  group('5. 人工重推不受延迟闸门限制')
  ok('切回全天上课', (await setTT(adminT, ALL_DAY)).status === 200)
  r = await send()
  const q3 = r.d.call.id
  ok('课表改为 1 分钟前下课(未满延迟)', (await setTT(adminT, ended(1))).status === 200)
  await sleep(TICK)
  p = await panel()
  ok('q3 仍 queued', p.d.active.find((x) => x.id === q3).status === 'queued', p.d.active)
  const rr = await req('/api/calls/' + q3 + '/retry', { method: 'POST', token: tT })
  ok('人工重推立即 showing', rr.status === 200 && rr.d.call.status === 'showing', rr.d)

  console.log('\n结果: ' + pass + ' 通过 / ' + fail + ' 失败  (BASE=' + BASE + ', 延迟=' + (DELAY / 60000) + ' 分钟)')
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('异常', e); process.exit(2) })
