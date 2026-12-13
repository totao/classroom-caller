# classroom-caller · 班级呼叫器

老师端用手机发布呼叫，教室希沃一体机大屏弹窗 + 语音播报；上课时段静默排队，课间开始满 3 分钟后统一弹出。

## 目录

| 路径 | 内容 |
|---|---|
| `p0/` | 可运行应用：零依赖 Node 服务 + 三个静态页面 + 测试 + 运维脚本 |
| `p0/README.md` | 完整部署、参数、接口与运维说明（**先读这个**） |
| `docs/` | 需求与技术方案 v0.1 |

## 快速启动

```bash
cd p0
npm start          # 默认 http://localhost:8080
```

首次启动会自动生成 `db.json`（示例班级/名单）、`secret.key` 与设备密钥，详见 `p0/README.md`。

## 关于数据

**本仓库不含任何真实班级、学生名单、教师账号、设备密钥或默认初始密码。** 运行期数据文件 `p0/db.json`、`secret.key` 及现场安装文档已由 `.gitignore` 排除。

所有部署凭据均为占位符，部署前需自行替换：

| 占位符 | 含义 |
|---|---|
| `YOUR_DEVICE_KEY` / 32 位占位 hex | 一体机设备密钥 |
| `YOUR_SHARECODE` | 应用 sharecode |
| `your-app.app.workbuddy.host` | 线上域名 |
| `YOUR_ADMIN_PASSWORD` | admin 初始密码 |
| `YOUR_INIT_PASSWORD` | 新建班级管理员 / 老师的默认初始密码 |

代码内置的示例班级与示例姓名是空库初始化的种子数据，非真实名单。测试脚本同样使用占位密码，本地运行测试时需自行设置。
