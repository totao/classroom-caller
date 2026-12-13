#!/usr/bin/env node
'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const os = require('node:os')

// ---------------------------------------------------------------- 配置
const PORT = Number(process.env.PORT || 8080)
const HOST = process.env.HOST || '0.0.0.0'
const SHOW_TIMEOUT_MS = Number(process.env.SHOW_TIMEOUT_MS || 90000)
const MAX_RETRY = Number(process.env.MAX_RETRY || 3)
const RETRY_GAP_MS = Number(process.env.RETRY_GAP_MS || 300000)
// 上课期间排队的呼叫,要等「本次课间开始」满这么久才弹出(默认 3 分钟)。
// 只作用于排队/课间重推;课间当场发的呼叫与紧急呼叫不受影响。
// 课间窗口短于该值时,这个课间不弹,顺延到下个课间。
const BREAK_POP_DELAY_MS = Number(process.env.BREAK_POP_DELAY_MS || 180000)
const TICK_MS = 3000
// 仅自动化测试用:跳过"必须改初始密码"的闸门。默认关闭。
const ALLOW_INIT_PWD = process.env.ALLOW_INIT_PWD === '1'

// 过渡期兼容:配了 BREAKS 就全校园统一用这段固定课间,不读作息表。
// 正式使用应该在管理后台维护「上课时间」,那段是空的时候才用固定课间。
const BREAKS = (process.env.BREAKS || '')
  .split(';')
  .filter(Boolean)
  .map((s) => s.split('-').map((x) => x.trim()))

const ROOT = __dirname
const PUBLIC_DIR = path.join(ROOT, 'public')
const DB_PATH = process.env.DB || path.join(ROOT, 'db.json')

const STAGES = ['小学', '初中', '高中']

// ---------------------------------------------------------------- 数据层
let db = null

function hashPwd(pwd, salt) {
  return crypto.scryptSync(pwd, salt, 32).toString('hex')
}

function makePwd(pwd) {
  const salt = crypto.randomBytes(8).toString('hex')
  return { salt, hash: hashPwd(pwd, salt) }
}

function newKey() {
  return crypto.randomBytes(16).toString('hex')
}

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')
}

const SUBJECT_SEED = [
  ['语文', 1], ['数学', 2], ['英语', 3], ['物理', 4], ['化学', 5], ['生物', 6],
  ['政治', 7], ['历史', 8], ['地理', 9], ['体育', 10], ['音乐', 11], ['美术', 12], ['信息技术', 13],
]

function defaultPeriods(stage) {
  if (stage === '小学') {
    return [
      ['第1节', '08:00', '08:40'], ['第2节', '08:50', '09:30'], ['第3节', '10:00', '10:40'],
      ['第4节', '10:50', '11:30'], ['第5节', '14:00', '14:40'], ['第6节', '14:50', '15:30'],
      ['第7节', '15:50', '16:30'],
    ]
  }
  if (stage === '初中') {
    return [
      ['第1节', '08:00', '08:45'], ['第2节', '08:55', '09:40'], ['第3节', '10:00', '10:45'],
      ['第4节', '10:55', '11:40'], ['第5节', '14:00', '14:45'], ['第6节', '14:55', '15:40'],
      ['第7节', '15:50', '16:35'], ['第8节', '16:45', '17:30'],
    ]
  }
  return [
    ['第1节', '08:00', '08:45'], ['第2节', '08:55', '09:40'], ['第3节', '10:00', '10:45'],
    ['第4节', '10:55', '11:40'], ['第5节', '14:00', '14:45'], ['第6节', '14:55', '15:40'],
    ['第7节', '15:50', '16:35'], ['第8节', '16:45', '17:30'], ['晚自习1', '19:00', '19:50'],
    ['晚自习2', '20:00', '20:50'],
  ]
}

function seedTimetables() {
  const t = {}
  for (const s of STAGES) {
    t[s] = {
      periods: defaultPeriods(s).map(([name, start, end], i) => ({ id: 'p' + (i + 1), name, start, end })),
    }
  }
  return t
}

function seedDB() {
  const classes = [
    { id: 'c1', name: '高二(1)班', stage: '高中', grade: '高二', classNo: 1 },
    { id: 'c2', name: '高二(2)班', stage: '高中', grade: '高二', classNo: 2 },
    { id: 'c3', name: '高二(3)班', stage: '高中', grade: '高二', classNo: 3 },
  ]
  const roster = ['张子墨', '李思远', '王雨桐', '陈亦然', '周可欣', '赵沐阳', '孙嘉禾', '吴柏舟']
  const students = []
  classes.forEach((c, ci) => {
    roster.forEach((name, i) => {
      students.push({ id: `s${ci + 1}_${i + 1}`, classId: c.id, seatNo: i + 1, name })
    })
  })

  const subjects = SUBJECT_SEED.map(([name, order], i) => ({ id: 'sub' + (i + 1), name, order }))
  const yuwen = subjects[0].id

  // 系统管理员
  const adminPwd = makePwd('YOUR_ADMIN_PASSWORD')
  const users = [{
    id: 'u_admin',
    username: 'admin',
    name: '系统管理员',
    role: 'admin',
    subjectId: '',
    classIds: [],
    ...adminPwd,
    mustChangePwd: true,
    createdAt: Date.now(),
  }]

  // 每个班配一个班级管理员,默认语文老师
  classes.forEach((c) => {
    const pwd = makePwd('YOUR_INIT_PASSWORD')
    const u = {
      id: uid('u'),
      username: 'yw' + c.classNo,
      name: c.name + '语文老师',
      role: 'teacher',
      subjectId: yuwen,
      classIds: [c.id],
      ...pwd,
      mustChangePwd: true,
      createdAt: Date.now(),
    }
    users.push(u)
    c.adminUserId = u.id
  })

  const devices = classes.map((c, i) => ({
    id: `d${i + 1}`,
    classId: c.id,
    name: `${c.name} 一体机`,
    key: newKey(),
    lastSeen: 0,
  }))

  return {
    meta: { secret: crypto.randomBytes(32).toString('hex'), createdAt: Date.now(), version: 2 },
    users,
    subjects,
    classes,
    students,
    devices,
    timetables: seedTimetables(),
    calls: [],
  }
}

// 从旧结构(teachers + 手机号登录)迁到新结构(users + 用户名登录)。
// 关键:设备密钥原样保留,否则所有一体机链接都会失效。
function migrate() {
  let changed = false

  if (!db.users) {
    db.users = (db.teachers || []).map((t) => ({
      id: t.id,
      username: t.phone || t.username || t.id,
      name: t.name,
      role: t.role === 'admin' ? 'admin' : 'teacher',
      phone: t.phone || '',
      subjectId: '',
      classIds: t.classIds || [],
      salt: t.salt,
      hash: t.hash,
      createdAt: Date.now(),
    }))
    delete db.teachers
    changed = true
  }

  if (!db.subjects || !db.subjects.length) {
    db.subjects = SUBJECT_SEED.map(([name, order], i) => ({ id: 'sub' + (i + 1), name, order }))
    changed = true
  }

  if (!db.timetables) {
    db.timetables = seedTimetables()
    changed = true
  }
  for (const s of STAGES) {
    if (!db.timetables[s] || !Array.isArray(db.timetables[s].periods)) {
      db.timetables[s] = { periods: defaultPeriods(s).map(([name, start, end], i) => ({ id: 'p' + (i + 1), name, start, end })) }
      changed = true
    }
  }

  // 班级补齐学段/年级/班号/班级管理员
  for (const c of db.classes) {
    if (!c.stage) {
      c.stage = /小/.test(c.name) ? '小学' : /初/.test(c.name) ? '初中' : '高中'
      const m = c.name.match(/^(小[一二三四五六]|初[一二三]|高[一二三])/)
      c.grade = m ? m[1] : ''
      const n = c.name.match(/\((\d+)\)/)
      c.classNo = n ? Number(n[1]) : 1
      changed = true
    }
    if (!c.adminUserId) {
      const owner = (db.users || []).find((u) => u.classIds && u.classIds.includes(c.id))
      if (owner) {
        c.adminUserId = owner.id
        changed = true
      }
    }
  }

  // 必须有一个用户名为 admin 的系统管理员账号
  if (!db.users.some((u) => u.role === 'admin' && String(u.username).toLowerCase() === 'admin')) {
    const pwd = makePwd('YOUR_ADMIN_PASSWORD')
    db.users.push({
      id: uid('u'), username: 'admin', name: '系统管理员', role: 'admin',
      subjectId: '', classIds: [], ...pwd, mustChangePwd: true, createdAt: Date.now(),
    })
    changed = true
  }

  db.meta.version = 2
  if (changed) save()
}

function load() {
  if (fs.existsSync(DB_PATH)) {
    db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'))
    if (!db.meta || !db.meta.secret) throw new Error('db.json 结构异常,请删除后重启')
    migrate()
  } else {
    db = seedDB()
    save()
    console.log('[db] 已初始化演示数据 ->', DB_PATH)
  }
  ensureSecret()
}

// 签名密钥独立存放。否则运维一删 db.json,全校老师的登录态会一起失效。
const SECRET_PATH = path.join(ROOT, 'secret.key')
function ensureSecret() {
  if (process.env.SECRET) {
    db.meta.secret = process.env.SECRET
    return
  }
  if (fs.existsSync(SECRET_PATH)) {
    const s = fs.readFileSync(SECRET_PATH, 'utf8').trim()
    if (s) db.meta.secret = s
  } else {
    fs.writeFileSync(SECRET_PATH, db.meta.secret, { mode: 0o600 })
  }
}

function save() {
  const tmp = DB_PATH + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1))
  fs.renameSync(tmp, DB_PATH)
}

// ---------------------------------------------------------------- 令牌
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.createHmac('sha256', db.meta.secret).update(body).digest('base64url')
  return body + '.' + sig
}

function verify(token) {
  if (!token || typeof token !== 'string') return null
  const i = token.lastIndexOf('.')
  if (i < 0) return null
  const body = token.slice(0, i)
  const sig = token.slice(i + 1)
  const expect = crypto.createHmac('sha256', db.meta.secret).update(body).digest('base64url')
  const a = Buffer.from(sig)
  const b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (p.exp && Date.now() > p.exp) return null
    return p
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- 课间判断
function hmNow() {
  const d = new Date()
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

function stageOf(classId) {
  const c = db.classes.find((x) => x.id === classId)
  return c && c.stage ? c.stage : '高中'
}

function currentPeriod(classId) {
  const tt = db.timetables[stageOf(classId)]
  if (!tt || !tt.periods || !tt.periods.length) return null
  const hm = hmNow()
  return tt.periods.find((p) => hm >= p.start && hm < p.end) || null
}

// 上课中 = 现在落在某个节次里。其余时间(含午休、早读前、放学后)都算课间,可以弹窗。
function isBreakFor(classId) {
  if (BREAKS.length) {
    const hm = hmNow()
    return BREAKS.some(([s, e]) => hm >= s && hm < e)
  }
  const tt = db.timetables[stageOf(classId)]
  if (!tt || !tt.periods || !tt.periods.length) return true
  return !currentPeriod(classId)
}

// 本次课间窗口的起始时间戳。作息表模式取「最近一次下课」,固定 BREAKS 模式取该段起点;
// 没有明确起点(早读前、无课表、不在任何课间)返回 null。
function breakStartedAt(classId) {
  const d = new Date()
  const hm = hmNow()
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const at = (hhmm) => {
    const parts = String(hhmm).split(':')
    return midnight + (Number(parts[0]) * 60 + Number(parts[1])) * 60000
  }
  if (BREAKS.length) {
    const seg = BREAKS.find(([s, e]) => hm >= s && hm < e)
    return seg ? at(seg[0]) : null
  }
  const tt = db.timetables[stageOf(classId)]
  if (!tt || !tt.periods || !tt.periods.length) return null
  let lastEnd = null
  for (const p of tt.periods) {
    if (p.end <= hm && (!lastEnd || p.end > lastEnd)) lastEnd = p.end
  }
  return lastEnd ? at(lastEnd) : null
}

// 排队呼叫此刻能否弹出:必须在课间,且本次课间已开始满 BREAK_POP_DELAY_MS
function popGate(classId) {
  if (!isBreakFor(classId)) return { ready: false, popAt: null, popDelayMs: 0 }
  const started = breakStartedAt(classId)
  if (started === null) return { ready: true, popAt: Date.now(), popDelayMs: 0 }
  const popAt = started + BREAK_POP_DELAY_MS
  const popDelayMs = Math.max(0, popAt - Date.now())
  return { ready: popDelayMs === 0, popAt, popDelayMs }
}

// ---------------------------------------------------------------- 权限
function isAdmin(u) {
  return !!u && u.role === 'admin'
}

function classOf(classId) {
  return db.classes.find((c) => c.id === classId) || null
}

// 班级管理员 = 这个班的 adminUserId;系统管理员管所有班
function canManageClass(u, classId) {
  if (!u) return false
  if (isAdmin(u)) return true
  const c = classOf(classId)
  return !!c && c.adminUserId === u.id
}

function visibleClassIds(u) {
  if (!u) return []
  if (isAdmin(u)) return db.classes.map((c) => c.id)
  return u.classIds || []
}

function manageableClassIds(u) {
  if (!u) return []
  if (isAdmin(u)) return db.classes.map((c) => c.id)
  return db.classes.filter((c) => c.adminUserId === u.id).map((c) => c.id)
}

function subjectList() {
  return db.subjects
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ ...s, teacherCount: db.users.filter((u) => u.subjectId === s.id).length }))
}

function subjectName(id) {
  const s = db.subjects.find((x) => x.id === id)
  return s ? s.name : ''
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    subjectId: u.subjectId || '',
    subject: subjectName(u.subjectId),
    classIds: u.classIds || [],
    adminClassIds: manageableClassIds(u),
    mustChangePwd: !!u.mustChangePwd,
  }
}

// ---------------------------------------------------------------- SSE
const panelClients = new Map()   // res -> { classId }
const teacherClients = new Map() // res -> { userId }

function sseStart(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.write(': connected\n\n')
  if (res.socket) res.socket.setNoDelay(true)
}

function sseSend(res, event, data) {
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')
  } catch {
    /* 客户端已断开,tick 里会清理 */
  }
}

setInterval(() => {
  for (const res of panelClients.keys()) {
    try { res.write(': ping\n\n') } catch { panelClients.delete(res) }
  }
  for (const res of teacherClients.keys()) {
    try { res.write(': ping\n\n') } catch { teacherClients.delete(res) }
  }
}, 20000)

// ---------------------------------------------------------------- 视图
const ACTIVE = new Set(['queued', 'showing', 'overdue'])

function publicCall(c) {
  const names = c.studentIds.map((id) => {
    const s = db.students.find((x) => x.id === id)
    return { id, name: s ? s.name : '?' }
  })
  const t = db.users.find((x) => x.id === c.teacherId)
  // 优先用呼叫发生时的快照,老数据没有快照则回落到老师当前资料
  const tName = c.teacherName || (t ? t.name : '老师')
  const sName = c.subjectName !== undefined
    ? (c.subjectName || '')
    : (t ? subjectName(t.subjectId) : '')
  return {
    id: c.id,
    classId: c.classId,
    teacher: tName,
    teacherName: tName,
    subject: sName,
    teacherSubject: sName,
    message: c.message,
    priority: c.priority,
    status: c.status,
    students: names,
    acks: c.acks || [],
    createdAt: c.createdAt,
    shownAt: c.shownAt || null,
    retryCount: c.retryCount || 0,
  }
}

function panelState(classId) {
  const cls = classOf(classId)
  const active = db.calls
    .filter((c) => c.classId === classId && ACTIVE.has(c.status))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(publicCall)
  const period = currentPeriod(classId)
  const gate = popGate(classId)
  return {
    class: cls ? { id: cls.id, name: cls.name, stage: cls.stage } : null,
    active,
    isBreak: isBreakFor(classId),
    period: period ? { name: period.name, start: period.start, end: period.end } : null,
    popAt: gate.popAt,
    popDelayMs: gate.popDelayMs,
    serverTime: Date.now(),
  }
}

function teacherState(userId) {
  const u = db.users.find((x) => x.id === userId)
  if (!u) return { calls: [] }
  const ids = visibleClassIds(u)
  const calls = db.calls
    .filter((c) => ids.includes(c.classId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 60)
    .map(publicCall)
  const gate = ids.length ? popGate(ids[0]) : { popAt: null, popDelayMs: 0 }
  return {
    calls,
    isBreak: ids.length ? isBreakFor(ids[0]) : true,
    popAt: gate.popAt,
    popDelayMs: gate.popDelayMs,
    serverTime: Date.now(),
  }
}

function broadcast() {
  for (const [res, meta] of panelClients) sseSend(res, 'state', panelState(meta.classId))
  for (const [res, meta] of teacherClients) sseSend(res, 'state', teacherState(meta.userId))
}

// ---------------------------------------------------------------- 状态机
// queued -> showing -> overdue -> showing(重试) -> acked / closed
function advance() {
  const now = Date.now()
  let changed = false

  for (const c of db.calls) {
    if (c.status === 'queued' && popGate(c.classId).ready) {
      c.status = 'showing'
      c.shownAt = now
      c.lastShownAt = now
      changed = true
      continue
    }
    if (c.status === 'showing' && now - (c.shownAt || now) > SHOW_TIMEOUT_MS) {
      c.status = 'overdue'
      c.overdueAt = now
      changed = true
      continue
    }
    if (
      c.status === 'overdue' &&
      popGate(c.classId).ready &&
      (c.retryCount || 0) < MAX_RETRY &&
      now - (c.overdueAt || 0) > RETRY_GAP_MS
    ) {
      c.status = 'showing'
      c.shownAt = now
      c.lastShownAt = now
      c.retryCount = (c.retryCount || 0) + 1
      changed = true
    }
  }

  if (changed) {
    save()
    broadcast()
  }
}

// ---------------------------------------------------------------- HTTP 工具
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''
    req.on('data', (chunk) => {
      d += chunk
      if (d.length > 1e6) {
        req.destroy()
        reject(new Error('body too large'))
      }
    })
    req.on('end', () => {
      if (!d) return resolve({})
      try {
        resolve(JSON.parse(d))
      } catch {
        reject(new Error('bad json'))
      }
    })
    req.on('error', reject)
  })
}

function auth(req, url) {
  // 顺序很重要:托管平台的反向代理会注入自己的 Authorization 头,
  // 把前端的令牌覆盖掉。所以优先认自定义头 X-Caller-Token 和查询参数,
  // 最后才回退到标准 Authorization(内网/裸机部署时走这条)。
  const cands = []
  const custom = req.headers['x-caller-token']
  if (custom) cands.push(String(custom))
  const q = url.searchParams.get('token')
  if (q) cands.push(q)
  const h = req.headers.authorization || ''
  if (h.startsWith('Bearer ')) cands.push(h.slice(7))

  for (const token of cands) {
    const p = verify(token)
    if (!p) continue
    const u = db.users.find((x) => x.id === p.uid)
    if (u) return u
  }
  return null
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/teacher.html' : urlPath
  const file = path.resolve(PUBLIC_DIR, '.' + decodeURIComponent(rel))
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJSON(res, 403, { error: 'forbidden' })
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return sendJSON(res, 404, { error: 'not found' })
  }
  const body = fs.readFileSync(file)
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

// ---------------------------------------------------------------- 公网适配
function baseUrl(req) {
  const proto =
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ||
    (req.socket.encrypted ? 'https' : 'http')
  const host =
    String(req.headers['x-forwarded-host'] || '').split(',')[0].trim() ||
    req.headers.host ||
    'localhost:' + PORT
  return proto + '://' + host
}

function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',').shift()
  return String(xf || req.socket.remoteAddress || '').trim() || 'unknown'
}

// 登录失败限频。公网部署必须要有,否则默认密码会被扫穿。
const LOGIN_MAX_FAILS = Number(process.env.LOGIN_MAX_FAILS || 5)
const LOGIN_WINDOW_MS = Number(process.env.LOGIN_WINDOW_MS || 10 * 60000)
const LOGIN_LOCK_MS = Number(process.env.LOGIN_LOCK_MS || 10 * 60000)
const loginFails = new Map()

function loginBlockedFor(req) {
  const rec = loginFails.get(clientIp(req))
  if (!rec) return 0
  const now = Date.now()
  if (rec.until && rec.until > now) return Math.ceil((rec.until - now) / 1000)
  if (now - rec.first > LOGIN_WINDOW_MS) {
    loginFails.delete(clientIp(req))
    return 0
  }
  return 0
}

function noteLoginFail(req) {
  const ip = clientIp(req)
  const now = Date.now()
  let rec = loginFails.get(ip)
  if (!rec || now - rec.first > LOGIN_WINDOW_MS) rec = { count: 0, first: now, until: 0 }
  rec.count++
  if (rec.count >= LOGIN_MAX_FAILS) rec.until = now + LOGIN_LOCK_MS
  loginFails.set(ip, rec)
  return rec
}

// ---------------------------------------------------------------- 校验小工具
function bad(res, code, msg) {
  return sendJSON(res, code, { error: msg })
}

function cleanStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 40)
}

function validUsername(u) {
  return /^[A-Za-z0-9_.@-]{2,32}$/.test(u)
}

function usernameTaken(u, exceptId) {
  const low = u.toLowerCase()
  return db.users.some((x) => x.id !== exceptId && String(x.username).toLowerCase() === low)
}

function autoUsername(prefix) {
  let i = 1
  while (usernameTaken(prefix + i)) i++
  return prefix + i
}

// ---------------------------------------------------------------- 路由
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'))
  const p = url.pathname
  const method = req.method

  try {
    // ---- 登录(用户名 + 密码)
    if (p === '/api/login' && method === 'POST') {
      const wait = loginBlockedFor(req)
      if (wait) {
        res.setHeader('Retry-After', String(wait))
        return bad(res, 429, `尝试次数过多,请 ${Math.ceil(wait / 60)} 分钟后再试`)
      }
      const body = await readBody(req)
      const uname = cleanStr(body.username || body.phone, 32).toLowerCase()
      const pwd = String(body.password || '')
      const u = db.users.find((x) => String(x.username).toLowerCase() === uname)
      if (!u || hashPwd(pwd, u.salt) !== u.hash) {
        const rec = noteLoginFail(req)
        const left = Math.max(0, LOGIN_MAX_FAILS - rec.count)
        return bad(res, 401, left > 0 ? `用户名或密码错误,还可尝试 ${left} 次` : '尝试次数过多,已临时锁定')
      }
      loginFails.delete(clientIp(req))
      const token = sign({ uid: u.id, exp: Date.now() + 7 * 86400 * 1000 })
      return sendJSON(res, 200, { token, user: publicUser(u) })
    }

    // ---- 一体机:拉初始状态(用 device key,不用令牌)
    if (p === '/api/panel/state' && method === 'GET') {
      const key = url.searchParams.get('key')
      const dev = db.devices.find((d) => d.key === key)
      if (!dev) return bad(res, 403, 'device not bound')
      dev.lastSeen = Date.now()
      return sendJSON(res, 200, panelState(dev.classId))
    }

    if (p === '/api/panel/stream' && method === 'GET') {
      const key = url.searchParams.get('key')
      const dev = db.devices.find((d) => d.key === key)
      if (!dev) return bad(res, 403, 'device not bound')
      dev.lastSeen = Date.now()
      sseStart(res)
      panelClients.set(res, { classId: dev.classId, deviceId: dev.id })
      sseSend(res, 'state', panelState(dev.classId))
      req.on('close', () => panelClients.delete(res))
      return
    }

    // ---- 学生确认:一体机调用,用 device key 鉴权
    if (/^\/api\/calls\/[^/]+\/ack$/.test(p) && method === 'POST') {
      const callId = p.split('/')[3]
      const body = await readBody(req)
      const key = url.searchParams.get('key') || body.key
      const dev = db.devices.find((d) => d.key === key)
      if (!dev) return bad(res, 403, 'device not bound')
      const call = db.calls.find((c) => c.id === callId)
      if (!call || call.classId !== dev.classId) return bad(res, 404, '呼叫不存在')
      const sid = String(body.studentId || '')
      if (!call.studentIds.includes(sid)) return bad(res, 400, '该学生不在此呼叫中')
      call.acks = call.acks || []
      if (!call.acks.some((a) => a.studentId === sid)) {
        call.acks.push({ studentId: sid, at: Date.now(), by: 'screen' })
      }
      if (call.acks.length >= call.studentIds.length) {
        call.status = 'acked'
        call.ackedAt = Date.now()
      }
      save()
      broadcast()
      return sendJSON(res, 200, { ok: true, call: publicCall(call) })
    }

    // ---- 以下都需要登录
    const me = auth(req, url)
    if (p.startsWith('/api/') && !me) return bad(res, 401, '未登录或登录已过期')

    // 还是初始密码的账号:只允许"看自己信息"和"改自己密码",别的一律挡住。
    // 否则初始密码人手一份,谁都能拿 admin 进去改结构。
    // ALLOW_INIT_PWD=1 只给自动化测试用,默认关闭,生产环境绝不要开。
    if (!ALLOW_INIT_PWD && me && me.mustChangePwd && p !== '/api/me' && p !== '/api/me/password') {
      return bad(res, 403, '请先修改初始密码,再使用其他功能')
    }

    if (p === '/api/me' && method === 'GET') {
      const ids = visibleClassIds(me)
      const classes = db.classes
        .filter((c) => ids.includes(c.id))
        .map((c) => {
          const adm = db.users.find((u) => u.id === c.adminUserId)
          return {
            id: c.id,
            name: c.name,
            stage: c.stage,
            grade: c.grade,
            classNo: c.classNo,
            studentCount: db.students.filter((s) => s.classId === c.id).length,
            teacherCount: db.users.filter((u) => (u.classIds || []).includes(c.id)).length,
            adminName: adm ? adm.name : '',
            isMine: c.adminUserId === me.id,
            deviceOnline: db.devices.some((d) => d.classId === c.id && Date.now() - (d.lastSeen || 0) < 60000),
            isBreak: isBreakFor(c.id),
          }
        })
      return sendJSON(res, 200, {
        user: publicUser(me),
        classes,
        isBreak: ids.length ? isBreakFor(ids[0]) : true,
        stages: STAGES,
        subjects: subjectList(),
      })
    }

    // ---- 修改自己的密码
    if (p === '/api/me/password' && method === 'POST') {
      const body = await readBody(req)
      const oldPwd = String(body.oldPassword || '')
      const newPwd = String(body.newPassword || '')
      if (hashPwd(oldPwd, me.salt) !== me.hash) {
        return bad(res, 400, '原密码不正确')
      }
      if (newPwd.length < 6) return bad(res, 400, '新密码至少 6 位')
      if (newPwd === oldPwd) return bad(res, 400, '新密码不能和原密码相同')
      const pwd = makePwd(newPwd)
      me.salt = pwd.salt
      me.hash = pwd.hash
      me.mustChangePwd = false
      save()
      return sendJSON(res, 200, { ok: true })
    }

    // ---- 学科管理
    if (p === '/api/subjects' && method === 'GET') {
      return sendJSON(res, 200, { subjects: subjectList() })
    }

    if (p === '/api/subjects' && method === 'POST') {
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')
      const body = await readBody(req)
      const name = cleanStr(body.name, 12)
      if (!name) return bad(res, 400, '学科名称不能为空')
      if (db.subjects.some((s) => s.name === name)) return bad(res, 400, '学科已存在')
      const maxOrder = db.subjects.reduce((m, s) => Math.max(m, s.order || 0), 0)
      const sub = { id: uid('sub'), name, order: maxOrder + 1 }
      db.subjects.push(sub)
      save()
      return sendJSON(res, 201, { subject: sub })
    }

    if (/^\/api\/subjects\/[^/]+$/.test(p) && (method === 'PATCH' || method === 'DELETE')) {
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')
      const id = p.split('/')[3]
      const sub = db.subjects.find((s) => s.id === id)
      if (!sub) return bad(res, 404, '学科不存在')
      if (method === 'DELETE') {
        const used = db.users.filter((u) => u.subjectId === id).length
        if (used) return bad(res, 400, `还有 ${used} 位老师属于该学科,不能删除`)
        db.subjects = db.subjects.filter((s) => s.id !== id)
        save()
        return sendJSON(res, 200, { ok: true })
      }
      const body = await readBody(req)
      if (body.name !== undefined) {
        const name = cleanStr(body.name, 12)
        if (!name) return bad(res, 400, '学科名称不能为空')
        if (db.subjects.some((s) => s.id !== id && s.name === name)) return bad(res, 400, '学科已存在')
        sub.name = name
      }
      if (body.order !== undefined) sub.order = Number(body.order) || sub.order
      save()
      return sendJSON(res, 200, { subject: sub })
    }

    // ---- 上课时间管理(按学段)
    if (p === '/api/timetable' && method === 'GET') {
      const stage = url.searchParams.get('stage')
      if (stage) {
        if (!STAGES.includes(stage)) return bad(res, 400, '学段不正确')
        return sendJSON(res, 200, { stage, periods: db.timetables[stage].periods })
      }
      return sendJSON(res, 200, db.timetables)
    }

    if (/^\/api\/timetable\/[^/]+$/.test(p) && method === 'PUT') {
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')
      const stage = decodeURIComponent(p.split('/')[3])
      if (!STAGES.includes(stage)) return bad(res, 400, '学段不正确')
      const body = await readBody(req)
      const list = Array.isArray(body.periods) ? body.periods : null
      if (!list) return bad(res, 400, '缺少 periods')
      const periods = []
      for (const raw of list) {
        const name = cleanStr(raw.name, 12)
        const start = cleanStr(raw.start, 5)
        const end = cleanStr(raw.end, 5)
        if (!name) return bad(res, 400, '节次名称不能为空')
        if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) {
          return bad(res, 400, `「${name}」时间格式应为 HH:MM`)
        }
        if (start >= end) return bad(res, 400, `「${name}」结束时间要晚于开始时间`)
        periods.push({ id: raw.id || uid('p'), name, start, end })
      }
      periods.sort((a, b) => (a.start < b.start ? -1 : 1))
      for (let i = 1; i < periods.length; i++) {
        if (periods[i].start < periods[i - 1].end) {
          return bad(res, 400, `「${periods[i - 1].name}」与「${periods[i].name}」时间重叠`)
        }
      }
      db.timetables[stage] = { periods }
      save()
      broadcast()
      return sendJSON(res, 200, { stage, periods })
    }

    // ---- 恢复某学段的出厂课表(改坏了能一键还原)
    if (/^\/api\/timetable\/[^/]+\/reset$/.test(p) && method === 'POST') {
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')
      const stage = decodeURIComponent(p.split('/')[3])
      if (!STAGES.includes(stage)) return bad(res, 400, '学段不正确')
      const periods = defaultPeriods(stage).map(([name, start, end], i) => ({ id: 'p' + (i + 1), name, start, end }))
      db.timetables[stage] = { periods }
      save()
      broadcast()
      return sendJSON(res, 200, { stage, periods })
    }

    // 各学段课表的默认模板(前端"恢复默认"前先展示,让管理员看清会变成什么)
    if (p === '/api/timetable/defaults' && method === 'GET') {
      const out = {}
      for (const s of STAGES) {
        out[s] = defaultPeriods(s).map(([name, start, end], i) => ({ id: 'p' + (i + 1), name, start, end }))
      }
      return sendJSON(res, 200, { defaults: out })
    }

    // ---- 班级列表(全部可见)
    if (p === '/api/classes' && method === 'GET') {
      const ids = visibleClassIds(me)
      const list = db.classes
        .filter((c) => ids.includes(c.id))
        .map((c) => {
          const adm = db.users.find((u) => u.id === c.adminUserId)
          return {
            id: c.id,
            name: c.name,
            stage: c.stage,
            grade: c.grade,
            classNo: c.classNo,
            adminUserId: c.adminUserId || '',
            adminName: adm ? adm.name : '',
            studentCount: db.students.filter((s) => s.classId === c.id).length,
            teacherCount: db.users.filter((u) => (u.classIds || []).includes(c.id)).length,
            deviceKey: (db.devices.find((d) => d.classId === c.id) || {}).key || '',
            deviceOnline: db.devices.some((d) => d.classId === c.id && Date.now() - (d.lastSeen || 0) < 60000),
            canManage: canManageClass(me, c.id),
          }
        })
        .sort((a, b) => (a.stage + a.grade + a.classNo).localeCompare(b.stage + b.grade + b.classNo))
      return sendJSON(res, 200, { classes: list, stages: STAGES })
    }

    // ---- 新建班级(同时建班级管理员,默认语文老师)
    if (p === '/api/classes' && method === 'POST') {
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')
      const body = await readBody(req)
      const stage = cleanStr(body.stage, 4)
      const grade = cleanStr(body.grade, 6)
      const classNo = Number(body.classNo)
      if (!STAGES.includes(stage)) return bad(res, 400, '请选择学段')
      if (!grade) return bad(res, 400, '请填写年级,如 高二')
      if (!classNo || classNo < 1 || classNo > 99) return bad(res, 400, '班号应为 1-99')
      const name = `${grade}(${classNo})班`
      if (db.classes.some((c) => c.name === name)) return bad(res, 400, '该班级已存在')

      const yuwen = db.subjects.find((s) => s.name === '语文') || db.subjects[0]
      const adminName = cleanStr(body.adminName, 20) || `${name}语文老师`
      let adminUsername = cleanStr(body.adminUsername, 32).toLowerCase() || autoUsername('yw')
      if (!validUsername(adminUsername)) return bad(res, 400, '登录名只能用字母/数字/下划线,2-32 位')
      if (usernameTaken(adminUsername)) return bad(res, 400, '登录名已被占用')
      const initPwd = String(body.adminPassword || '') || 'YOUR_INIT_PASSWORD'
      if (initPwd.length < 6) return bad(res, 400, '初始密码至少 6 位')

      const cls = {
        id: uid('c'),
        name,
        stage,
        grade,
        classNo,
        adminUserId: '',
        createdAt: Date.now(),
      }
      const pwd = makePwd(initPwd)
      const owner = {
        id: uid('u'),
        username: adminUsername,
        name: adminName,
        role: 'teacher',
        subjectId: yuwen ? yuwen.id : '',
        classIds: [cls.id],
        ...pwd,
        mustChangePwd: true,
        createdAt: Date.now(),
      }
      cls.adminUserId = owner.id
      db.classes.push(cls)
      db.users.push(owner)
      const dev = { id: uid('d'), classId: cls.id, name: `${name} 一体机`, key: newKey(), lastSeen: 0 }
      db.devices.push(dev)
      save()
      return sendJSON(res, 201, {
        class: cls,
        admin: { id: owner.id, username: owner.username, name: owner.name, initPassword: initPwd },
        deviceKey: dev.key,
        // 这个班自动套用哪套课表,让管理员心里有数
        timetable: { stage, periods: (db.timetables[stage] || { periods: [] }).periods },
      })
    }

    if (/^\/api\/classes\/[^/]+$/.test(p) && (method === 'PATCH' || method === 'DELETE')) {
      const id = p.split('/')[3]
      const cls = classOf(id)
      if (!cls) return bad(res, 404, '班级不存在')
      if (!isAdmin(me)) return bad(res, 403, '需要系统管理员')

      if (method === 'DELETE') {
        const active = db.calls.filter((c) => c.classId === id && ACTIVE.has(c.status)).length
        if (active) return bad(res, 400, '该班还有未处理的呼叫')
        db.classes = db.classes.filter((c) => c.id !== id)
        db.students = db.students.filter((s) => s.classId !== id)
        db.devices = db.devices.filter((d) => d.classId !== id)
        db.calls = db.calls.filter((c) => c.classId !== id)
        db.users.forEach((u) => {
          u.classIds = (u.classIds || []).filter((x) => x !== id)
        })
        // 只教这个班的老师,删班后就没有任何班了,账号一并清掉,避免留一堆登不进去的孤儿号
        db.users = db.users.filter((u) => u.role === 'admin' || (u.classIds || []).length > 0)
        save()
        return sendJSON(res, 200, { ok: true })
      }

      const body = await readBody(req)
      if (body.grade !== undefined || body.classNo !== undefined) {
        const grade = body.grade !== undefined ? cleanStr(body.grade, 6) : cls.grade
        const classNo = body.classNo !== undefined ? Number(body.classNo) : cls.classNo
        const name = `${grade}(${classNo})班`
        if (db.classes.some((c) => c.id !== id && c.name === name)) return bad(res, 400, '该班级已存在')
        cls.grade = grade
        cls.classNo = classNo
        cls.name = name
      }
      if (body.stage !== undefined) {
        if (!STAGES.includes(body.stage)) return bad(res, 400, '学段不正确')
        cls.stage = body.stage
      }
      if (body.adminUserId !== undefined) {
        const u = db.users.find((x) => x.id === body.adminUserId)
        if (!u) return bad(res, 400, '指定的老师不存在')
        if (!(u.classIds || []).includes(id)) u.classIds = (u.classIds || []).concat(id)
        cls.adminUserId = u.id
      }
      save()
      return sendJSON(res, 200, { class: cls })
    }

    // ---- 班级老师名单
    if (/^\/api\/classes\/[^/]+\/teachers$/.test(p) && method === 'GET') {
      const classId = p.split('/')[3]
      if (!visibleClassIds(me).includes(classId)) return bad(res, 403, '无权访问该班级')
      const list = db.users
        .filter((u) => (u.classIds || []).includes(classId))
        .map((u) => ({
          id: u.id,
          username: u.username,
          name: u.name,
          subjectId: u.subjectId || '',
          subject: subjectName(u.subjectId),
          isClassAdmin: classOf(classId) && classOf(classId).adminUserId === u.id,
          mustChangePwd: !!u.mustChangePwd,
        }))
        .sort((a, b) => (b.isClassAdmin ? 1 : 0) - (a.isClassAdmin ? 1 : 0) || a.name.localeCompare(b.name))
      return sendJSON(res, 200, { teachers: list, canManage: canManageClass(me, classId) })
    }

    // ---- 给班级添加老师(班级管理员即可操作)
    if (/^\/api\/classes\/[^/]+\/teachers$/.test(p) && method === 'POST') {
      const classId = p.split('/')[3]
      if (!canManageClass(me, classId)) return bad(res, 403, '只有该班管理员可以添加老师')
      const body = await readBody(req)
      const name = cleanStr(body.name, 20)
      if (!name) return bad(res, 400, '请填写老师姓名')
      const subjectId = cleanStr(body.subjectId, 40)
      if (subjectId && !db.subjects.some((s) => s.id === subjectId)) return bad(res, 400, '学科不存在')
      let uname = cleanStr(body.username, 32).toLowerCase() || autoUsername('t')
      if (!validUsername(uname)) return bad(res, 400, '登录名只能用字母/数字/下划线,2-32 位')
      if (usernameTaken(uname)) return bad(res, 400, '登录名已被占用')
      const initPwd = String(body.password || '') || 'YOUR_INIT_PASSWORD'
      if (initPwd.length < 6) return bad(res, 400, '初始密码至少 6 位')

      const pwd = makePwd(initPwd)
      const u = {
        id: uid('u'),
        username: uname,
        name,
        role: 'teacher',
        subjectId,
        classIds: [classId],
        ...pwd,
        mustChangePwd: true,
        createdAt: Date.now(),
      }
      db.users.push(u)
      save()
      return sendJSON(res, 201, { teacher: publicUser(u), initPassword: initPwd })
    }

    // ---- 编辑/删除老师
    if (/^\/api\/teachers\/[^/]+$/.test(p) && (method === 'PATCH' || method === 'DELETE')) {
      const tid = p.split('/')[3]
      const target = db.users.find((u) => u.id === tid)
      if (!target) return bad(res, 404, '老师不存在')

      if (method === 'DELETE') {
        if (target.role === 'admin') return bad(res, 400, '不能删除系统管理员')
        const owned = manageableClassIds(target)
        if (owned.length) return bad(res, 400, '该老师是班级管理员,请先更换班级管理员')
        const can = isAdmin(me) || (target.classIds || []).some((cid) => canManageClass(me, cid))
        if (!can) return bad(res, 403, '无权删除该老师')
        db.users = db.users.filter((u) => u.id !== tid)
        save()
        return sendJSON(res, 200, { ok: true })
      }

      const body = await readBody(req)
      const can = isAdmin(me) || me.id === target.id || (target.classIds || []).some((cid) => canManageClass(me, cid))
      if (!can) return bad(res, 403, '无权修改该老师')

      if (body.name !== undefined) {
        const name = cleanStr(body.name, 20)
        if (!name) return bad(res, 400, '姓名不能为空')
        target.name = name
      }
      if (body.subjectId !== undefined) {
        const sid = cleanStr(body.subjectId, 40)
        if (sid && !db.subjects.some((s) => s.id === sid)) return bad(res, 400, '学科不存在')
        target.subjectId = sid
      }
      if (body.username !== undefined) {
        const uname = cleanStr(body.username, 32).toLowerCase()
        if (!validUsername(uname)) return bad(res, 400, '登录名只能用字母/数字/下划线,2-32 位')
        if (usernameTaken(uname, target.id)) return bad(res, 400, '登录名已被占用')
        target.username = uname
      }
      if (body.password) {
        const pwd = String(body.password)
        if (pwd.length < 6) return bad(res, 400, '密码至少 6 位')
        const h = makePwd(pwd)
        target.salt = h.salt
        target.hash = h.hash
        target.mustChangePwd = true
      }
      save()
      return sendJSON(res, 200, { teacher: publicUser(target) })
    }

    // ---- 学生名单
    if (p.startsWith('/api/classes/') && p.endsWith('/students') && method === 'GET') {
      const classId = p.split('/')[3]
      if (!visibleClassIds(me).includes(classId)) return bad(res, 403, '无权访问该班级')
      const list = db.students
        .filter((s) => s.classId === classId)
        .sort((a, b) => a.seatNo - b.seatNo)
        .map((s) => ({ id: s.id, name: s.name, seatNo: s.seatNo, ...(s.gender ? { gender: s.gender } : {}) }))
      return sendJSON(res, 200, { students: list, canManage: canManageClass(me, classId) })
    }

    // ---- 批量添加学生(一行一个姓名)
    if (p.startsWith('/api/classes/') && p.endsWith('/students') && method === 'POST') {
      const classId = p.split('/')[3]
      if (!canManageClass(me, classId)) return bad(res, 403, '只有该班管理员可以维护名单')
      const body = await readBody(req)
      const raw = Array.isArray(body.names) ? body.names : String(body.text || '').split(/\r?\n/)
      const names = raw.map((x) => cleanStr(x, 20)).filter(Boolean)
      if (!names.length) return bad(res, 400, '请填写学生姓名')
      if (names.length > 200) return bad(res, 400, '一次最多添加 200 人')
      let seat = db.students.filter((s) => s.classId === classId).reduce((m, s) => Math.max(m, s.seatNo || 0), 0)
      const added = names.map((name) => {
        seat += 1
        const s = { id: uid('s'), classId, seatNo: seat, name }
        db.students.push(s)
        return s
      })
      save()
      broadcast()
      return sendJSON(res, 201, { added: added.length, students: added })
    }

    if (/^\/api\/students\/[^/]+$/.test(p) && method === 'DELETE') {
      const sid = p.split('/')[3]
      const s = db.students.find((x) => x.id === sid)
      if (!s) return bad(res, 404, '学生不存在')
      if (!canManageClass(me, s.classId)) return bad(res, 403, '只有该班管理员可以维护名单')
      db.students = db.students.filter((x) => x.id !== sid)
      save()
      broadcast()
      return sendJSON(res, 200, { ok: true })
    }

    // ---- 发呼叫
    if (p === '/api/calls' && method === 'POST') {
      const body = await readBody(req)
      const classId = String(body.classId || '')
      const studentIds = Array.isArray(body.studentIds) ? body.studentIds : []
      if (!visibleClassIds(me).includes(classId)) return bad(res, 403, '无权呼叫该班级')
      if (!studentIds.length) return bad(res, 400, '请至少选择一名学生')
      const valid = studentIds.filter((id) => db.students.some((s) => s.id === id && s.classId === classId))
      if (!valid.length) return bad(res, 400, '学生不在该班级')

      // 学科：优先用本次显式指定的，否则取老师本人的任教学科
      const wantSub = String(body.subjectId || '')
      if (wantSub && !db.subjects.some((s) => s.id === wantSub)) {
        return bad(res, 400, '学科不存在')
      }
      const subjId = wantSub || me.subjectId || ''

      const now = Date.now()
      const urgent = body.priority === 'urgent'
      const brk = isBreakFor(classId)
      const call = {
        id: uid('call'),
        classId,
        teacherId: me.id,
        // 快照:老师改了任教学科或改名字,历史记录里仍是当时的学科和姓名
        teacherName: me.name,
        subjectId: subjId,
        subjectName: subjectName(subjId),
        studentIds: valid,
        message: cleanStr(body.message, 60) || '请到教师办公室',
        priority: urgent ? 'urgent' : 'normal',
        status: urgent || brk ? 'showing' : 'queued',
        createdAt: now,
        shownAt: urgent || brk ? now : null,
        lastShownAt: urgent || brk ? now : null,
        retryCount: 0,
        acks: [],
      }
      db.calls.push(call)
      if (db.calls.length > 500) db.calls = db.calls.slice(-500)
      save()
      broadcast()
      return sendJSON(res, 201, { call: publicCall(call), queued: call.status === 'queued' })
    }

    if (p === '/api/calls' && method === 'GET') {
      return sendJSON(res, 200, teacherState(me.id))
    }

    if (/^\/api\/calls\/[^/]+\/(close|retry)$/.test(p) && method === 'POST') {
      const parts = p.split('/')
      const callId = parts[3]
      const action = parts[4]
      const call = db.calls.find((c) => c.id === callId)
      if (!call) return bad(res, 404, '呼叫不存在')
      if (!visibleClassIds(me).includes(call.classId)) return bad(res, 403, '无权操作')

      if (action === 'close') {
        call.status = 'closed'
        call.closedAt = Date.now()
        call.closedBy = me.id
      } else {
        if (call.status === 'acked') return bad(res, 400, '已确认,无需重推')
        call.status = 'showing'
        call.shownAt = Date.now()
        call.lastShownAt = Date.now()
        call.retryCount = (call.retryCount || 0) + 1
      }
      save()
      broadcast()
      return sendJSON(res, 200, { call: publicCall(call) })
    }

    // 老师端 SSE
    if (p === '/api/stream' && method === 'GET') {
      sseStart(res)
      teacherClients.set(res, { userId: me.id })
      sseSend(res, 'state', teacherState(me.id))
      req.on('close', () => teacherClients.delete(res))
      return
    }

    // ---- 设备管理(一体机链接 / 重置密钥)
    if (p === '/api/devices' && method === 'GET') {
      const ids = visibleClassIds(me)
      const base = baseUrl(req)
      const sc = url.searchParams.get('sharecode')
      const q = sc ? `&sharecode=${encodeURIComponent(sc)}` : ''
      const links = db.devices
        .filter((d) => ids.includes(d.classId))
        .map((d) => {
          const cls = classOf(d.classId)
          return {
            deviceId: d.id,
            classId: d.classId,
            class: cls ? cls.name : d.classId,
            key: d.key,
            url: `${base}/panel.html?key=${d.key}${q}`,
            lastSeen: d.lastSeen || 0,
            online: Date.now() - (d.lastSeen || 0) < 60000,
          }
        })
      return sendJSON(res, 200, { links })
    }

    if (/^\/api\/devices\/[^/]+\/rotate$/.test(p) && method === 'POST') {
      const did = p.split('/')[3]
      const dev = db.devices.find((d) => d.id === did)
      if (!dev) return bad(res, 404, '设备不存在')
      if (!canManageClass(me, dev.classId)) return bad(res, 403, '无权操作该设备')
      dev.key = newKey()
      dev.lastSeen = 0
      save()
      return sendJSON(res, 200, { deviceId: dev.id, key: dev.key })
    }

    // 兼容旧运维脚本
    if (p === '/api/admin/links' && method === 'GET') {
      if (!isAdmin(me)) return bad(res, 403, '需要管理员')
      const base = baseUrl(req)
      const sc = url.searchParams.get('sharecode')
      const q = sc ? `&sharecode=${encodeURIComponent(sc)}` : ''
      const links = db.devices.map((d) => {
        const cls = classOf(d.classId)
        return {
          class: cls ? cls.name : d.classId,
          deviceId: d.id,
          url: `${base}/panel.html?key=${d.key}${q}`,
          lastSeen: d.lastSeen || 0,
          online: Date.now() - (d.lastSeen || 0) < 60000,
        }
      })
      return sendJSON(res, 200, { links })
    }

    if (p.startsWith('/api/')) return bad(res, 404, 'not found')

    return serveStatic(res, p)
  } catch (err) {
    console.error('[err]', req.method, p, err.message)
    if (!res.headersSent) sendJSON(res, 500, { error: '服务端错误' })
  }
})

// ---------------------------------------------------------------- 启动
load()
setInterval(advance, TICK_MS)

server.listen(PORT, HOST, () => {
  const nets = os.networkInterfaces()
  const ips = []
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) ips.push(n.address)
    }
  }
  const admin = db.users.find((u) => u.role === 'admin')
  console.log('')
  console.log('  班级呼叫器')
  console.log('  ├─ 老师端   http://' + (ips[0] || 'localhost') + ':' + PORT + '/')
  console.log('  ├─ 管理端   http://' + (ips[0] || 'localhost') + ':' + PORT + '/admin.html')
  console.log('  ├─ 一体机   http://' + (ips[0] || 'localhost') + ':' + PORT + '/panel.html?key=<设备密钥>')
  console.log('  ├─ 管理员   ' + (admin ? admin.username : 'admin') + '（初始密码见 README，首登强制改密）')
  console.log('  ├─ 班级     ' + db.classes.length + ' 个 · 学科 ' + db.subjects.length + ' 个')
  console.log('  ├─ 排队弹出  课间开始 ' + (BREAK_POP_DELAY_MS / 60000) + ' 分钟后(仅排队/重推)')
  console.log('  └─ 作息     ' + (BREAKS.length ? '固定课间 ' + BREAKS.map((b) => b.join('-')).join(' ') : '按学段作息表判断上课/课间'))
  if (process.env.DB || process.env.SECRET || process.env.LOGIN_MAX_FAILS) {
    console.log('')
    console.log('  [配置] DB=' + DB_PATH)
    console.log('  [配置] 登录失败上限 ' + LOGIN_MAX_FAILS + ' 次 / ' + Math.round(LOGIN_WINDOW_MS / 60000) + ' 分钟')
  }
  if (ALLOW_INIT_PWD) {
    console.log('')
    console.log('  ⚠️  ALLOW_INIT_PWD=1：已跳过"必须改初始密码"的限制，仅限自动化测试使用！')
  }
  console.log('')
})
