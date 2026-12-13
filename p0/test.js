#!/usr/bin/env node
'use strict'

// P0 自测:跑通 登录 -> 发呼叫 -> 一体机可见 -> 学生确认 -> 老师端看到结果
// 用法: node test.js [baseUrl]

const BASE = process.argv[2] || 'http://127.0.0.1:8080'

let pass = 0
let fail = 0

function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log('  \x1b[32m✓\x1b[0m ' + name)
  } else {
    fail++
    console.log('  \x1b[31m✗\x1b[0m ' + name + (extra ? '  ' + JSON.stringify(extra) : ''))
  }
}

async function req(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  const res = await fetch(BASE + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  let data = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  return { status: res.status, data }
}

async function main() {
  console.log('\n班级呼叫器 P0 自测  ' + BASE + '\n')

  console.log('1. 鉴权')
  const bad = await req('/api/login', { method: 'POST', body: { username: "admin", password: "wrong-pass" } })
  ok('错误密码被拒绝 (401)', bad.status === 401, bad)

  const login = await req('/api/login', { method: 'POST', body: { username: "admin", password: process.env.ADMIN_PWD || "YOUR_ADMIN_PASSWORD" } })
  ok('正确密码登录成功', login.status === 200 && !!login.data.token)
  const token = login.data.token
  const auth = { Authorization: 'Bearer ' + token }

  const noAuth = await req('/api/calls')
  ok('未带令牌访问被拒绝 (401)', noAuth.status === 401, noAuth)

  console.log('\n2. 班级与设备')
  const me = await req('/api/me', { headers: auth })
  ok('拉到任教班级', me.status === 200 && me.data.classes.length > 0, me.data)
  const classes = me.data.classes

  const stu = await req('/api/classes/' + classes[0].id + '/students', { headers: auth })
  ok('拉到学生名单', stu.status === 200 && stu.data.students.length > 0)
  const students = stu.data.students

  const links = await req('/api/admin/links', { headers: auth })
  ok('导出设备密钥', links.status === 200 && links.data.links.length > 0)
  const dev = links.data.links[0]
  const key = dev.url.split('key=')[1]
  console.log('    设备: ' + dev.class + '  key=' + key.slice(0, 8) + '…')

  const badKey = await req('/api/panel/state?key=deadbeef')
  ok('伪造设备密钥被拒绝 (403)', badKey.status === 403, badKey)

  console.log('\n3. 发起呼叫')
  const before = Date.now()
  const created = await req('/api/calls', {
    method: 'POST',
    headers: auth,
    body: { classId: classes[0].id, studentIds: [students[0].id, students[1].id], message: '请到教师办公室' },
  })
  ok('创建呼叫成功', created.status === 201, created)
  const call = created.data.call
  console.log('    状态: ' + call.status + '  学生: ' + call.students.map((s) => s.name).join('、'))

  console.log('\n4. 一体机侧')
  const panel = await req('/api/panel/state?key=' + key)
  ok('一体机拉到本班状态', panel.status === 200 && panel.data.class)
  ok('该班级收到这条呼叫', panel.data.active.some((c) => c.id === call.id), panel.data.active)
  const shown = panel.data.active.find((c) => c.id === call.id)
  ok('呼叫内容可显示', !!shown && shown.students.length === 2)

  const wrongClassKey = links.data.links.find((l) => l.class !== dev.class)
  if (wrongClassKey) {
    const k2 = wrongClassKey.url.split('key=')[1]
    const other = await req('/api/panel/state?key=' + k2)
    ok('其他班级看不到这条呼叫', !other.data.active.some((c) => c.id === call.id))
  }

  console.log('\n5. 学生确认')
  const a1 = await req('/api/calls/' + call.id + '/ack?key=' + key, {
    method: 'POST',
    body: { studentId: students[0].id },
  })
  ok('第 1 人确认后仍未完成', a1.status === 200 && a1.data.call.status !== 'acked', a1.data)
  ok('确认记录 +1', a1.data.call.acks.length === 1)

  const dup = await req('/api/calls/' + call.id + '/ack?key=' + key, {
    method: 'POST',
    body: { studentId: students[0].id },
  })
  ok('重复点击不会重复计数', dup.data.call.acks.length === 1)

  const a2 = await req('/api/calls/' + call.id + '/ack?key=' + key, {
    method: 'POST',
    body: { studentId: students[1].id },
  })
  ok('全部确认后状态 = acked', a2.data.call.status === 'acked', a2.data.call)

  const notMine = await req('/api/calls/' + call.id + '/ack?key=' + key, {
    method: 'POST',
    body: { studentId: 's9_9' },
  })
  ok('确认不在名单内的学生被拒绝 (400)', notMine.status === 400, notMine)

  console.log('\n6. 老师端回执')
  const list = await req('/api/calls', { headers: auth })
  const mine = list.data.calls.find((c) => c.id === call.id)
  ok('老师端能看到该呼叫', !!mine)
  ok('状态已同步为 acked', mine && mine.status === 'acked')
  ok('链路耗时 < 2 秒', Date.now() - before < 2000, { ms: Date.now() - before })

  console.log('\n7. 越权与重推')
  const otherClass = classes.find((c) => c.id !== classes[0].id)
  const cross = await req('/api/calls', {
    method: 'POST',
    headers: auth,
    body: { classId: 'not-my-class', studentIds: [students[0].id] },
  })
  ok('呼叫非任教班级被拒绝 (403)', cross.status === 403, cross)

  const created2 = await req('/api/calls', {
    method: 'POST',
    headers: auth,
    body: { classId: classes[0].id, studentIds: [students[2].id], message: '来拿作业本' },
  })
  const c2 = created2.data.call
  const closed = await req('/api/calls/' + c2.id + '/close', { method: 'POST', headers: auth })
  ok('老师可标记已处理', closed.status === 200 && closed.data.call.status === 'closed')

  const retryClosed = await req('/api/calls/' + c2.id + '/retry', { method: 'POST', headers: auth })
  ok('已关闭的可重新唤醒', retryClosed.status === 200 && retryClosed.data.call.status === 'showing')

  console.log('\n────────────────────────────')
  console.log('  通过 ' + pass + '   失败 ' + fail + '\n')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => {
  console.error('测试异常:', e.message)
  process.exit(1)
})
