// 全链路验证:①强制改密 ②班级管理员加老师 ③三学段课表
const BASE = process.env.BASE || 'http://127.0.0.1:8080'
let pass = 0, fail = 0
const bad = []

function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; bad.push(name); console.log('  ❌ ' + name + (extra ? ' → ' + JSON.stringify(extra) : '')) }
}

async function call(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers['X-Caller-Token'] = token
  const r = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const txt = await r.text()
  let data
  try { data = JSON.parse(txt) } catch (e) { data = { __raw: txt.slice(0, 120) } }
  return { status: r.status, data }
}

async function login(u, p) {
  return call('POST', '/api/login', { username: u, password: p })
}

;(async () => {
  console.log('\n═══ ⓪ 静态页面可用性(未登录也要能开) ═══')
  for (const page of ['/', '/admin.html', '/teacher.html', '/panel.html']) {
    const rr = await fetch(BASE + page)
    ok('GET ' + page + ' 返回页面', rr.status === 200, rr.status)
    const t = await rr.text()
    ok('GET ' + page + ' 不是错误 JSON', !/^\{"error"/.test(t.trim()), t.slice(0, 60))
  }

  console.log('\n═══ ① admin 首次登录强制改密 ═══')
  let r = await login('admin', 'YOUR_ADMIN_PASSWORD')
  ok('admin/YOUR_ADMIN_PASSWORD 能登录', r.status === 200, r.data)
  ok('返回 mustChangePwd=true', r.data.user && r.data.user.mustChangePwd === true)
  let tAdmin = r.data.token

  r = await call('GET', '/api/classes', undefined, tAdmin)
  ok('初始密码状态下 /api/classes 被拦(403)', r.status === 403, r.data)
  ok('拦截提示说明要先改密码', /初始密码/.test(r.data.error || ''), r.data)

  r = await call('GET', '/api/me', undefined, tAdmin)
  ok('/api/me 仍可访问(前端要知道为什么被拦)', r.status === 200, r.data)

  r = await call('POST', '/api/me/password', { oldPassword: 'wrongpwd', newPassword: 'newpass123' }, tAdmin)
  ok('原密码错误时改密失败(admin 也要校验原密码)', r.status === 400, r.data)

  r = await call('POST', '/api/me/password', { oldPassword: 'YOUR_ADMIN_PASSWORD', newPassword: 'YOUR_ADMIN_PASSWORD' }, tAdmin)
  ok('新旧密码相同被拒', r.status === 400 && /相同/.test(r.data.error || ''), r.data)

  r = await call('POST', '/api/me/password', { oldPassword: 'YOUR_ADMIN_PASSWORD', newPassword: 'newpass123' }, tAdmin)
  ok('正确原密码改密成功', r.status === 200, r.data)

  r = await login('admin', 'YOUR_ADMIN_PASSWORD')
  ok('旧密码登录失败', r.status === 401, r.data)
  r = await login('admin', 'newpass123')
  ok('新密码登录成功', r.status === 200, r.data)
  ok('改密后 mustChangePwd=false', r.data.user.mustChangePwd === false, r.data.user)
  tAdmin = r.data.token

  r = await call('GET', '/api/classes', undefined, tAdmin)
  ok('改密后 /api/classes 放行(200)', r.status === 200, r.data)

  console.log('\n═══ ③ 三学段课表默认模板 ═══')
  r = await call('GET', '/api/timetable', undefined, tAdmin)
  const tt = r.data
  ok('返回三个学段', tt['小学'] && tt['初中'] && tt['高中'], Object.keys(tt))
  ok('小学模板 7 节', tt['小学'].periods.length === 7, tt['小学'].periods.length)
  ok('初中模板 8 节', tt['初中'].periods.length === 8, tt['初中'].periods.length)
  ok('高中模板 10 节(含晚自习)', tt['高中'].periods.length === 10, tt['高中'].periods.length)
  ok('小学每节 40 分钟', (function () {
    const p = tt['小学'].periods[0]
    return (Number(p.end.slice(0, 2)) * 60 + Number(p.end.slice(3))) - (Number(p.start.slice(0, 2)) * 60 + Number(p.start.slice(3))) === 40
  })(), tt['小学'].periods[0])
  ok('初中每节 45 分钟', (function () {
    const p = tt['初中'].periods[0]
    return (Number(p.end.slice(0, 2)) * 60 + Number(p.end.slice(3))) - (Number(p.start.slice(0, 2)) * 60 + Number(p.start.slice(3))) === 45
  })(), tt['初中'].periods[0])
  ok('小学没有晚自习', !tt['小学'].periods.some((p) => /晚/.test(p.name)))
  ok('高中含晚自习', tt['高中'].periods.some((p) => /晚/.test(p.name)))

  r = await call('GET', '/api/timetable/defaults', undefined, tAdmin)
  ok('默认模板预览接口可用', r.status === 200 && r.data.defaults['小学'].length === 7, r.status)

  console.log('\n═══ 建小学班 → 自动套小学课表 + 语文管理员 ═══')
  r = await call('POST', '/api/classes', {
    stage: '小学', grade: '三年级', classNo: 7, adminName: '测试语文老师',
  }, tAdmin)
  ok('建班成功', r.status === 201, r.data)
  const cls = r.data.class
  const adm = r.data.admin
  const devKey = r.data.deviceKey
  ok('班级学段=小学', cls.stage === '小学', cls)
  ok('返回套用的课表 7 节', r.data.timetable && r.data.timetable.periods.length === 7, r.data.timetable)
  ok('自动生成语文管理员账号', !!adm && !!adm.username, adm)
  ok('新班生成了设备密钥', typeof devKey === 'string' && devKey.length === 32, devKey)

  r = await call('GET', '/api/classes', undefined, tAdmin)
  const created = r.data.classes.find((c) => c.id === cls.id)
  ok('列表里能看到新班且学段正确', created && created.stage === '小学', created)

  console.log('\n═══ 课表改 / 重置 ═══')
  r = await call('PUT', '/api/timetable/' + encodeURIComponent('小学'), {
    periods: [{ name: '第1节', start: '08:10', end: '08:50' }, { name: '第2节', start: '09:00', end: '09:40' }],
  }, tAdmin)
  ok('小学课表可改为 2 节', r.status === 200 && r.data.periods.length === 2, r.data)
  r = await call('GET', '/api/timetable?stage=' + encodeURIComponent('小学'), undefined, tAdmin)
  ok('改动立即生效', r.data.periods.length === 2, r.data.periods.length)
  r = await call('POST', '/api/timetable/' + encodeURIComponent('小学') + '/reset', undefined, tAdmin)
  ok('恢复默认后回到 7 节', r.status === 200 && r.data.periods.length === 7, r.data.periods && r.data.periods.length)

  console.log('\n═══ ② 班级管理员(语文老师)加学科老师 ═══')
  r = await login(adm.username, adm.initPassword)
  ok('语文管理员能用初始密码登录', r.status === 200, r.data)
  ok('语文管理员 mustChangePwd=true', r.data.user.mustChangePwd === true)
  let tYw = r.data.token
  ok('返回学科=语文', r.data.user.subject === '语文', r.data.user.subject)
  ok('adminClassIds 含本班', (r.data.user.adminClassIds || []).includes(cls.id), r.data.user.adminClassIds)

  r = await call('POST', '/api/classes/' + cls.id + '/teachers', { name: '李数学' }, tYw)
  ok('未改密前加老师被拦(403)', r.status === 403, r.data)

  r = await call('POST', '/api/me/password', { oldPassword: adm.initPassword, newPassword: 'ywYOUR_INIT_PASSWORD' }, tYw)
  ok('语文管理员改密成功', r.status === 200, r.data)
  r = await login(adm.username, 'ywYOUR_INIT_PASSWORD')
  tYw = r.data.token
  ok('改密后重新登录 OK', r.status === 200)

  r = await call('GET', '/api/me', undefined, tYw)
  const mathSub = (r.data.subjects || []).find((s) => s.name === '数学')
  ok('/api/me 带出学科列表', !!mathSub, (r.data.subjects || []).length)

  r = await call('POST', '/api/classes/' + cls.id + '/teachers', {
    name: '李数学', subjectId: mathSub.id, username: '', password: '',
  }, tYw)
  ok('语文管理员添加数学老师成功', r.status === 201, r.data)
  const math = r.data.teacher
  ok('数学老师自动生成登录名', !!math.username, math)
  ok('数学老师学科=数学', math.subject === '数学', math)
  ok('返回初始密码', r.data.initPassword === 'YOUR_INIT_PASSWORD', r.data.initPassword)

  r = await call('POST', '/api/classes/' + cls.id + '/teachers', {
    name: '王英语', subjectId: mathSub.id, username: math.username,
  }, tYw)
  ok('登录名重复被拦', r.status === 400 && /占用/.test(r.data.error || ''), r.data)

  r = await call('GET', '/api/classes/' + cls.id + '/teachers', undefined, tYw)
  ok('老师列表 2 位(语文管理员+数学)', r.data.teachers.length === 2, r.data.teachers.length)
  ok('列表标出班级管理员', r.data.teachers.some((t) => t.isClassAdmin), r.data.teachers)
  ok('canManage=true(本人是管理员)', r.data.canManage === true)

  console.log('\n═══ 新老师登录 → 发起呼叫 → 一体机收到 ═══')
  r = await login(math.username, 'YOUR_INIT_PASSWORD')
  ok('数学老师初始密码登录 OK', r.status === 200, r.data)
  let tMath = r.data.token
  r = await call('POST', '/api/me/password', { oldPassword: 'YOUR_INIT_PASSWORD', newPassword: 'mathYOUR_INIT_PASSWORD' }, tMath)
  ok('数学老师改密成功', r.status === 200, r.data)
  r = await login(math.username, 'mathYOUR_INIT_PASSWORD')
  tMath = r.data.token
  ok('数学老师新密码登录 OK', r.status === 200)

  r = await call('GET', '/api/me', undefined, tMath)
  ok('数学老师能看到本班', r.data.classes.length === 1 && r.data.classes[0].id === cls.id, r.data.classes)
  ok('数学老师不是班级管理员', (r.data.user.adminClassIds || []).length === 0, r.data.user.adminClassIds)

  r = await call('POST', '/api/classes/' + cls.id + '/teachers', { name: '偷加的' }, tMath)
  ok('普通老师不能加老师(403)', r.status === 403, r.data)

  r = await call('GET', '/api/classes/' + cls.id + '/students', undefined, tMath)
  const stu = (r.data.students || [])[0]
  ok('新班暂无学生(返回空数组)', r.status === 200 && Array.isArray(r.data.students), r.data)

  // 没有学生就没法发呼叫,先录两个学生(系统管理员,批量粘贴格式)
  r = await call('POST', '/api/classes/' + cls.id + '/students', { text: '测试甲\n测试乙' }, tAdmin)
  ok('批量录入学生成功', r.status === 201 && r.data.added === 2, r.data)
  r = await call('GET', '/api/classes/' + cls.id + '/students', undefined, tMath)
  ok('学生已录入', r.data.students.length === 2, r.data.students.length)
  const s1 = r.data.students[0]

  r = await call('POST', '/api/calls', {
    classId: cls.id, studentIds: [s1.id], message: '来拿作业本',
  }, tMath)
  ok('数学老师发起呼叫成功', r.status === 201, r.data)
  const callId = r.data.call && r.data.call.id

  r = await call('GET', '/api/panel/state?key=' + devKey)
  ok('一体机(新设备密钥)能拉到状态', r.status === 200, r.data)
  const onPanel = (r.data.active || []).find((c) => c.id === callId)
  ok('一体机看到这条呼叫', !!onPanel, (r.data.active || []).length)
  ok('课间发的呼叫直接进入 showing', onPanel && onPanel.status === 'showing', onPanel && onPanel.status)
  ok('一体机拿到班级名', r.data.class && r.data.class.name === cls.name, r.data.class)

  r = await call('POST', '/api/calls/' + callId + '/close', {}, tAdmin)
  ok('关闭呼叫', r.status === 200, r.data)

  console.log('\n═══ 清理:删测试班 ═══')
  r = await call('DELETE', '/api/classes/' + cls.id, undefined, tAdmin)
  ok('删除测试班成功', r.status === 200, r.data)
  r = await call('GET', '/api/classes', undefined, tAdmin)
  ok('列表里已没有测试班', !r.data.classes.some((c) => c.id === cls.id))
  r = await login(math.username, 'mathYOUR_INIT_PASSWORD')
  ok('测试班老师的账号一并清掉', r.status === 401, r.data)
  r = await call('GET', '/api/panel/state?key=' + devKey)
  ok('测试设备密钥失效(403)', r.status === 403, r.data)

  console.log('\n═══ 线上设备密钥未受影响 ═══')
  for (const k of ['00000000000000000000000000000001', '00000000000000000000000000000002', '00000000000000000000000000000003']) {
    const rr = await call('GET', '/api/panel/state?key=' + k)
    ok('老设备密钥仍有效 ' + k.slice(0, 6), rr.status === 200, rr.data)
  }

  // 还原 admin 密码为初始态,方便再次演示强制改密
  r = await login('admin', 'newpass123')
  if (r.status === 200) {
    await call('POST', '/api/me/password', { oldPassword: 'newpass123', newPassword: 'YOUR_ADMIN_PASSWORD' }, r.data.token)
  }

  console.log('\n────────────────────────────')
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项')
  if (fail) { console.log('失败项:'); bad.forEach((b) => console.log('  - ' + b)) }
  process.exit(fail ? 1 : 0)
})()
