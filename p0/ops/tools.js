#!/usr/bin/env node
'use strict'

// 运维小工具
//   node ops/tools.js devices              列出所有一体机链接与在线状态
//   node ops/tools.js passwd 用户名 新密码   重置密码
//   node ops/tools.js classes              列出班级与人数

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const DB = process.env.DB || path.join(__dirname, '..', 'db.json')
if (!fs.existsSync(DB)) {
  console.error('找不到数据库文件:', DB, '\n请先启动一次服务器生成数据。')
  process.exit(1)
}
const db = JSON.parse(fs.readFileSync(DB, 'utf8'))

function save() {
  const tmp = DB + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(db, null, 1))
  fs.renameSync(tmp, DB)
}

const cmd = process.argv[2]

if (cmd === 'devices') {
  const host = process.argv[3] || `http://<服务器IP>:${process.env.PORT || 8080}`
  // 云端托管时平台网关要求带 sharecode,作为第 4 个参数传入即可
  const sc = process.argv[4]
  const q = sc ? '&sharecode=' + encodeURIComponent(sc) : ''
  console.log('\n班级\t\t状态\t设备密钥\t\t一体机链接')
  console.log('-'.repeat(90))
  db.devices.forEach((d) => {
    const cls = db.classes.find((c) => c.id === d.classId)
    const online = d.lastSeen && Date.now() - d.lastSeen < 60000 ? '在线' : '离线'
    const seen = d.lastSeen ? new Date(d.lastSeen).toLocaleString('zh-CN') : '从未连接'
    console.log(
      (cls ? cls.name : d.classId) + '\t' + online + '\t' + d.key + '\t' + host + '/panel.html?key=' + d.key + q
    )
    if (d.lastSeen) console.log('\t\t\t\t上次心跳: ' + seen)
  })
  console.log('')
} else if (cmd === 'passwd') {
  const uname = process.argv[3]
  const pwd = process.argv[4]
  if (!uname || !pwd) {
    console.error('用法: node ops/tools.js passwd 用户名 新密码')
    process.exit(1)
  }
  if (pwd.length < 6) {
    console.error('密码至少 6 位')
    process.exit(1)
  }
  const t = (db.users || []).find((x) => String(x.username).toLowerCase() === uname.toLowerCase())
  if (!t) {
    console.error('没有这个用户名的账号:', uname)
    console.error('现有账号: ' + (db.users || []).map((u) => u.username).join(', '))
    process.exit(1)
  }
  const salt = crypto.randomBytes(8).toString('hex')
  t.salt = salt
  t.hash = crypto.scryptSync(pwd, salt, 32).toString('hex')
  t.mustChangePwd = false
  save()
  console.log('已重置 ' + t.name + '(' + t.username + ') 的密码')
} else if (cmd === 'users') {
  const subs = {}
  ;(db.subjects || []).forEach((x) => { subs[x.id] = x.name })
  const clsName = (id) => { const c = (db.classes || []).find((x) => x.id === id); return c ? c.name : id }
  console.log('')
  console.log('用户名\t\t姓名\t\t角色\t\t学科\t\t班级')
  console.log('-'.repeat(84))
  ;(db.users || []).forEach((u) => {
    const adminOf = (db.classes || []).filter((c) => c.adminUserId === u.id).map((c) => c.name)
    const role = u.role === 'admin' ? '系统管理员' : (adminOf.length ? '班级管理员' : '任课老师')
    console.log(
      u.username + '\t\t' + u.name + '\t\t' + role + '\t\t' + (subs[u.subjectId] || '-') +
        '\t\t' + (u.classIds || []).map(clsName).join('、')
    )
    if (adminOf.length) console.log('\t\t\t\t\t\t管理: ' + adminOf.join('、'))
  })
  console.log('')
} else if (cmd === 'classes') {
  console.log('')
  db.classes.forEach((c) => {
    const n = db.students.filter((s) => s.classId === c.id).length
    console.log('  ' + c.name + '\t' + n + ' 人')
  })
  console.log('')
} else {
  console.log(`
班级呼叫器 · 运维工具

  node ops/tools.js devices [服务器地址]     列出一体机链接与在线状态
  node ops/tools.js passwd <用户名> <新密码>  重置任意账号密码(含 admin)
  node ops/tools.js classes                 列出班级与人数
  node ops/tools.js users                   列出全部账号
`)
}
