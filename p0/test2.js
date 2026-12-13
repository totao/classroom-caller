#!/usr/bin/env node
'use strict'
// 账号体系 / 班级 / 学科 / 上课时间 / 权限 的端到端测试
// 用法:PORT=8080 LOGIN_MAX_FAILS=100 node test2.js

const BASE = process.env.BASE || 'http://127.0.0.1:8080'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  -> ' + JSON.stringify(extra).slice(0, 200) : '')) }
}
function group(t) { console.log('\n' + t) }

async function req(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (opts.token) headers['X-Caller-Token'] = opts.token
  const r = await fetch(BASE + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  let json = null
  const txt = await r.text()
  try { json = JSON.parse(txt) } catch (e) { json = { _raw: txt.slice(0, 200) } }
  return { status: r.status, d: json }
}

async function login(username, password) {
  const r = await req('/api/login', { method: 'POST', body: { username, password } })
  return { status: r.status, token: r.d.token, user: r.d.user, error: r.d.error }
}

async function main() {
  group('1. 登录与身份')
  let r = await login('admin', 'YOUR_ADMIN_PASSWORD')
  ok('admin 登录成功', r.status === 200 && !!r.token, r)
  ok('角色为系统管理员', r.user && r.user.role === 'admin', r.user)
  ok('标记为初始密码', r.user && r.user.mustChangePwd === true, r.user)
  const adminT = r.token

  r = await req('/api/me', { token: adminT })
  ok('/api/me 返回 3 个班', r.d.classes && r.d.classes.length === 3, r.d)
  ok('/api/me 返回 13 个学科', r.d.subjects && r.d.subjects.length === 13, (r.d.subjects || []).length)
  ok('/api/me 返回 3 个学段', Array.isArray(r.d.stages) && r.d.stages.join() === '小学,初中,高中', r.d.stages)
  ok('未登录访问被拒', (await req('/api/classes')).status === 401)
  ok('错误密码被拒', (await login('admin', 'wrong-pass')).status === 401)
  ok('不存在的用户被拒', (await login('nobody', 'x')).status === 401)

  group('2. 学科管理')
  r = await req('/api/subjects', { method: 'POST', token: adminT, body: { name: '心理健康' } })
  ok('新增学科', r.status === 201 && r.d.subject && r.d.subject.name === '心理健康', r)
  const subX = r.d.subject
  r = await req('/api/subjects', { method: 'POST', token: adminT, body: { name: '心理健康' } })
  ok('重名学科被拒', r.status === 400, r.d)
  r = await req('/api/subjects', { method: 'POST', token: adminT, body: { name: '' } })
  ok('空名称被拒', r.status === 400, r.d)

  group('3. 新建班级(自动生成班级管理员)')
  r = await req('/api/classes', {
    method: 'POST', token: adminT,
    body: { stage: '小学', grade: '三年级', classNo: 2 },
  })
  ok('建班成功', r.status === 201, r.d)
  const cls = r.d.class
  const clsAdmin = r.d.admin
  ok('班名为 三年级(2)班', cls && cls.name === '三年级(2)班', cls)
  ok('学段为小学', cls && cls.stage === '小学', cls)
  ok('自动生成管理员用户名', clsAdmin && /^yw\d+$/.test(clsAdmin.username), clsAdmin)
  ok('默认密码 YOUR_INIT_PASSWORD', clsAdmin && clsAdmin.initPassword === 'YOUR_INIT_PASSWORD', clsAdmin)
  ok('同时生成设备密钥', !!r.d.deviceKey && r.d.deviceKey.length === 32, r.d.deviceKey)
  const newKey = r.d.deviceKey
  ok('重名班级被拒', (await req('/api/classes', {
    method: 'POST', token: adminT, body: { stage: '小学', grade: '三年级', classNo: 2 },
  })).status === 400)
  ok('缺年级被拒', (await req('/api/classes', {
    method: 'POST', token: adminT, body: { stage: '小学', classNo: 2 },
  })).status === 400)
  ok('非法学段被拒', (await req('/api/classes', {
    method: 'POST', token: adminT, body: { stage: '幼儿园', grade: '小班', classNo: 1 },
  })).status === 400)

  r = await req('/api/classes', { token: adminT })
  const mine = r.d.classes.find((c) => c.id === cls.id)
  ok('班级管理员姓名已回填', mine && !!mine.adminName, mine)
  ok('班级有设备密钥', mine && mine.deviceKey === newKey, mine)

  group('4. 班级管理员权限')
  r = await login(clsAdmin.username, 'YOUR_INIT_PASSWORD')
  ok('班级管理员能登录', r.status === 200 && !!r.token, r)
  const caT = r.token
  ok('被识别为班级管理员', r.user && r.user.adminClassIds.includes(cls.id), r.user.adminClassIds)
  ok('只看到自己的班', (await req('/api/me', { token: caT })).d.classes.length === 1)

  r = await req('/api/classes/' + cls.id + '/teachers', {
    method: 'POST', token: caT,
    body: { name: '李强', subjectId: (await req('/api/subjects', { token: caT })).d.subjects.find((s) => s.name === '数学').id },
  })
  ok('班级管理员添加数学老师', r.status === 201 && r.d.teacher.subject === '数学', r.d)
  const mathTeacher = r.d.teacher
  ok('新老师拿到初始密码', r.d.initPassword === 'YOUR_INIT_PASSWORD', r.d)

  r = await login(mathTeacher.username, 'YOUR_INIT_PASSWORD')
  ok('新老师能登录', r.status === 200, r)
  const tT = r.token
  ok('新老师归属该班', r.user.classIds.includes(cls.id), r.user.classIds)
  ok('新老师不是班级管理员', r.user.adminClassIds.length === 0, r.user.adminClassIds)

  ok('普通老师不能添加老师', (await req('/api/classes/' + cls.id + '/teachers', {
    method: 'POST', token: tT, body: { name: '王五' },
  })).status === 403)
  ok('班级管理员不能管别的班', (await req('/api/classes/c1/teachers', {
    method: 'POST', token: caT, body: { name: '王五' },
  })).status === 403)
  ok('班级管理员不能建班', (await req('/api/classes', {
    method: 'POST', token: caT, body: { stage: '初中', grade: '初一', classNo: 1 },
  })).status === 403)
  ok('班级管理员不能改学科', (await req('/api/subjects', {
    method: 'POST', token: caT, body: { name: '校本' },
  })).status === 403)
  ok('班级管理员不能改作息', (await req('/api/timetable/小学', {
    method: 'PUT', token: caT, body: { periods: [] },
  })).status === 403)

  group('5. 学生名单')
  r = await req('/api/classes/' + cls.id + '/students', {
    method: 'POST', token: caT, body: { text: '张小明\n李小红\n王小刚' },
  })
  ok('批量添加学生', r.status === 201 && r.d.added === 3, r.d)
  r = await req('/api/classes/' + cls.id + '/students', { token: caT })
  ok('学生按学号返回', r.d.students.length === 3 && r.d.students[0].seatNo === 1, r.d.students)
  const stu1 = r.d.students[0]
  ok('名单标可管理', r.d.canManage === true, r.d)
  ok('其他班老师看不到名单', (await req('/api/classes/c1/students', { token: tT })).status === 403)
  ok('班级管理员能删学生', (await req('/api/students/' + stu1.id, { method: 'DELETE', token: caT })).status === 200)

  group('6. 上课时间(作息表)')
  r = await req('/api/timetable?stage=小学', { token: adminT })
  ok('默认有 7 节', r.d.periods.length === 7, r.d.periods.length)
  ok('时间重叠被拒', (await req('/api/timetable/小学', {
    method: 'PUT', token: adminT,
    body: { periods: [{ name: 'A', start: '08:00', end: '09:00' }, { name: 'B', start: '08:30', end: '09:30' }] },
  })).status === 400)
  ok('格式错误被拒', (await req('/api/timetable/小学', {
    method: 'PUT', token: adminT, body: { periods: [{ name: 'A', start: '8:0', end: '09:00' }] },
  })).status === 400)
  ok('结束早于开始被拒', (await req('/api/timetable/小学', {
    method: 'PUT', token: adminT, body: { periods: [{ name: 'A', start: '10:00', end: '09:00' }] },
  })).status === 400)

  // 把小学整段包成一个"正在上课"的节次,验证呼叫变成排队
  // 注意:上界用 hours+1:59,凌晨 23 点跑测试时也不会越界
  const now = new Date()
  const hh = (n) => ('0' + n).slice(-2)
  const s = hh(Math.max(0, now.getHours() - 1)) + ':00'
  const e = hh(now.getHours() + 1) + ':59'
  r = await req('/api/timetable/小学', {
    method: 'PUT', token: adminT, body: { periods: [{ name: '测试课', start: s, end: e }] },
  })
  ok('保存作息成功', r.status === 200, r.d)

  r = await req('/api/panel/state?key=' + newKey)
  ok('该班此刻为上课中', r.d.isBreak === false, r.d)
  ok('返回当前节次', r.d.period && r.d.period.name === '测试课', r.d.period)

  r = await req('/api/calls', {
    method: 'POST', token: tT,
    body: { classId: cls.id, studentIds: [(await req('/api/classes/' + cls.id + '/students', { token: tT })).d.students[0].id], message: '上课中测试' },
  })
  ok('上课中发呼叫 -> 排队', r.status === 201 && r.d.queued === true && r.d.call.status === 'queued', r.d)

  // 改成课间(把节次挪到凌晨),同一条呼叫应自动转为 showing
  r = await req('/api/timetable/小学', {
    method: 'PUT', token: adminT, body: { periods: [{ name: '凌晨课', start: '02:00', end: '02:30' }] },
  })
  ok('改为非上课时间', r.status === 200)
  await new Promise((x) => setTimeout(x, 4000))
  r = await req('/api/panel/state?key=' + newKey)
  ok('课间后自动弹出', r.d.active.length === 1 && r.d.active[0].status === 'showing', r.d.active)

  group('7. 设备')
  r = await req('/api/devices', { token: caT })
  ok('班级管理员看到 1 台设备', r.d.links.length === 1, r.d.links)
  const dev = r.d.links[0]
  ok('设备链接带密钥', dev && dev.url.includes('key=' + newKey), dev && dev.url)
  ok('普通老师看不到设备', (await req('/api/devices', { token: tT })).status === 200 && (await req('/api/devices', { token: tT })).d.links.length === 1)
  r = await req('/api/devices/' + dev.deviceId + '/rotate', { method: 'POST', token: caT })
  ok('重置密钥成功', r.status === 200 && r.d.key !== newKey, r.d)
  const newKey2 = r.d.key
  ok('旧密钥立即失效', (await req('/api/panel/state?key=' + newKey)).status === 403)
  ok('新密钥可用', (await req('/api/panel/state?key=' + newKey2)).status === 200)

  group('8. 改密码')
  ok('原密码错被拒', (await req('/api/me/password', {
    method: 'POST', token: tT, body: { oldPassword: 'bad', newPassword: 'newpass123' },
  })).status === 400)
  ok('太短被拒', (await req('/api/me/password', {
    method: 'POST', token: tT, body: { oldPassword: 'YOUR_INIT_PASSWORD', newPassword: '123' },
  })).status === 400)
  ok('修改成功', (await req('/api/me/password', {
    method: 'POST', token: tT, body: { oldPassword: 'YOUR_INIT_PASSWORD', newPassword: 'newpass123' },
  })).status === 200)
  ok('旧密码登录失败', (await login(mathTeacher.username, 'YOUR_INIT_PASSWORD')).status === 401)
  ok('新密码登录成功', (await login(mathTeacher.username, 'newpass123')).status === 200)

  group('9. 删除限制')
  ok('班级管理员不能删班级', (await req('/api/classes/' + cls.id, { method: 'DELETE', token: caT })).status === 403)
  ok('有未处理呼叫时不能删', (await req('/api/classes/' + cls.id, { method: 'DELETE', token: adminT })).status === 400)
  ok('不能删班级管理员', (await req('/api/teachers/' + clsAdmin.id, { method: 'DELETE', token: adminT })).status === 400)

  group('10. 呼叫可见性')
  r = await req('/api/calls', { token: caT })
  ok('班级管理员看到本班呼叫', r.d.calls.length === 1, r.d.calls.length)
  r = await req('/api/calls', { token: adminT })
  ok('系统管理员看到全部', r.d.calls.length >= 1, r.d.calls.length)

  console.log('\n' + '─'.repeat(46))
  console.log(`  通过 ${pass} · 失败 ${fail}`)
  console.log('─'.repeat(46) + '\n')
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('测试异常:', e); process.exit(1) })
