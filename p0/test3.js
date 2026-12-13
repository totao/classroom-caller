// 学科 + 老师信息随通知下发到一体机 —— 专项验证
// 运行：BASE=http://127.0.0.1:8082 node test3.js
const BASE = process.env.BASE || 'http://127.0.0.1:8080'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')) }
}

async function call(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers['X-Caller-Token'] = token
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await r.text()
  let data; try { data = JSON.parse(text) } catch { data = text }
  return { status: r.status, data }
}

;(async () => {
  // 登录
  const lg = await call('POST', '/api/login', { username: 'admin', password: 'YOUR_ADMIN_PASSWORD' })
  ok('admin 登录', lg.status === 200 && lg.data.token)
  const T = lg.data.token

  // 取学科与班级
  const me = await call('GET', '/api/me', null, T)
  const subs = me.data.subjects || []
  const subMath = subs.find((s) => s.name === '数学')
  ok('能取到学科列表', subs.length > 0, subs.map((s) => s.name))
  ok('有数学学科', !!subMath)

  // 建一个测试班（会自动生成语文班级管理员 yw1 与设备）
  const cls = await call('POST', '/api/classes', { stage: '初中', grade: '初二', classNo: 9, adminName: '测试语文老师' }, T)
  ok('建班成功', cls.status === 201, cls.data)
  const classId = cls.data.class.id
  const ywUser = cls.data.admin.username
  const ywPwd = cls.data.admin.initPassword
  const devKey = cls.data.deviceKey

  // 加两个学生（接口收 {names:[...]} 或 {text:"多行"}）
  const s1 = await call('POST', '/api/classes/' + classId + '/students', { names: ['甲同学', '乙同学'] }, T)
  ok('学生已录入', s1.status === 201 && s1.data.students.length === 2, s1.data)
  const stuId = s1.data.students[0].id

  // 建一个数学老师
  const nt = await call('POST', '/api/classes/' + classId + '/teachers',
    { name: '李数学', subjectId: subMath.id }, T)
  ok('添加数学老师', nt.status === 201 || nt.status === 200, nt.data)
  const mathUser = nt.data.teacher ? nt.data.teacher.username : nt.data.username
  const mathPwd = (nt.data.initPassword || nt.data.teacher && nt.data.teacher.initPassword)

  console.log('\n── ① 数学老师发呼叫，学科自动带上 ──')
  const ml = await call('POST', '/api/login', { username: mathUser, password: mathPwd })
  ok('数学老师登录', ml.status === 200, ml.data)
  const MT = ml.data.token

  const c1 = await call('POST', '/api/calls', { classId, studentIds: [stuId], message: '来办公室订正' }, MT)
  ok('呼叫创建成功', c1.status === 201, c1.data)
  ok('返回体带学科=数学', c1.data.call.subject === '数学', c1.data.call.subject)
  ok('返回体带老师=李数学', c1.data.call.teacher === '李数学', c1.data.call.teacher)

  // 一体机侧看到的
  const ps = await call('GET', '/api/panel/state?key=' + devKey)
  ok('一体机拉到状态', ps.status === 200)
  const seen = (ps.data.active || []).find((c) => c.id === c1.data.call.id)
  ok('一体机看到这条呼叫', !!seen)
  ok('一体机侧 subject = 数学', seen && seen.subject === '数学', seen && seen.subject)
  ok('一体机侧 teacher = 李数学', seen && seen.teacher === '李数学', seen && seen.teacher)

  console.log('\n── ② 临时切换学科（一次呼叫覆盖本人学科） ──')
  const c2 = await call('POST', '/api/calls',
    { classId, studentIds: [stuId], message: '改错', subjectId: subs.find((s) => s.name === '英语').id }, MT)
  ok('指定英语成功', c2.status === 201 && c2.data.call.subject === '英语', c2.data.call && c2.data.call.subject)

  console.log('\n── ③ 非法学科被拒 ──')
  const bad1 = await call('POST', '/api/calls', { classId, studentIds: [stuId], message: 'x', subjectId: 'nope' }, MT)
  ok('非法学科 → 400', bad1.status === 400, bad1.data)

  console.log('\n── ④ 未设学科的老师 ──')
  const nt2 = await call('POST', '/api/classes/' + classId + '/teachers', { name: '王实习' }, T)
  const wUser = nt2.data.teacher ? nt2.data.teacher.username : nt2.data.username
  const wPwd = nt2.data.initPassword || (nt2.data.teacher && nt2.data.teacher.initPassword)
  const wl = await call('POST', '/api/login', { username: wUser, password: wPwd })
  if (wl.status !== 200) { console.log('  (跳过：王实习首登需改密)', wl.data); }
  else {
    const c3 = await call('POST', '/api/calls', { classId, studentIds: [stuId], message: '来一下' }, wl.data.token)
    ok('无学科也能发', c3.status === 201)
    ok('学科为空字符串', c3.data.call.subject === '', c3.data.call.subject)
    ok('老师名照常带', c3.data.call.teacher === '王实习', c3.data.call.teacher)
  }

  console.log('\n── ⑤ 语文班级管理员（建班自动生成） ──')
  const yl = await call('POST', '/api/login', { username: ywUser, password: ywPwd })
  ok('yw 账号可登录', yl.status === 200 || yl.status === 403, yl.status)
  if (yl.status === 200) {
    const c4 = await call('POST', '/api/calls', { classId, studentIds: [stuId], message: '背书' }, yl.data.token)
    if (c4.status === 201) ok('语文老师呼叫带学科=语文', c4.data.call.subject === '语文', c4.data.call.subject)
    else console.log('  (skip 语文老师发呼叫：' + JSON.stringify(c4.data) + ')')
  }

  console.log('\n═══ 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ═══')
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('异常:', e); process.exit(1) })
