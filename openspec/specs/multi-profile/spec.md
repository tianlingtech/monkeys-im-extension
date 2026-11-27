# multi-profile Specification

## Purpose
TBD - created by archiving change add-multi-profile-routing. Update Purpose after archive.
## Requirements
### Requirement: Profile 命名与默认兼容

MIE SHALL 在本 profile 的 local storage 保存稳定 UUID 与名称, 首次安装默认 default.  设置界面 MUST 允许合法名称修改并显示在线、连接中或错误状态.  名称 MUST 满足共享 schema.  改名 MUST 重建 native 连接, 不复制 cookie 或修改网站账号.

#### Scenario: 默认安装与持久化
- **WHEN** 首次安装或重启 extension
- **THEN** 首次自动使用 default, 重启保留原 UUID 与名称, 原不带 profile 调用仍可操作 default

#### Scenario: 修改名称
- **WHEN** 用户通过设置将 default 改为 profile1
- **THEN** 新请求只能按新名称访问该实例, UUID 保持, 旧连接不得转到其它 profile

#### Scenario: 自动默认名已被占用
- **WHEN** 使用自动默认名的 profile 首次注册时发生重名, 或 bridge 确认 default 被另一个 UUID 占用
- **THEN** 扩展使用原 UUID 和一个独立名称重试, 仅在 bridge 接受后保存新名称, 设置页和重启后均使用该名称

- 对已保存的 default, bridge 仅在握手确认另一个 UUID 占用了该名时发送 `profile_name_taken`, 再返回原有的 `PROFILE_CONFLICT`.  同一 UUID 或未确认原因的冲突继续用原名重试.

### Requirement: 每次调用显式路由

MCP SHALL 支持一个服务连接多个在线 profile.  每个浏览器工具接受可选 profile, 省略时固定 default, MUST NOT 使用全局当前 profile 或任意在线回退.  profiles_list SHALL 不依赖 default, 仅返回经过身份握手验证的在线列表, 不输出 token.

#### Scenario: 三种账号状态
- **WHEN** default/profile1/profile-no-login 同时在线, 同源分别具有账号 A/账号 B/无登录 cookie
- **THEN** 省略目标仅操作 default, 显式操作和观测限定所选 profile, 页面状态互不改变

#### Scenario: 同 Chrome 进程的 Cookie 隔离
- **WHEN** 同一 Chrome 进程的两个普通 profile 同源分别保存不同合成 Cookie, 通过各自命名 relay 调用 context.cookies/addCookies/clearCookies
- **THEN** 读取、写入、过滤清除和全部清除 SHALL 仅作用于对应 profile, 不读取或改变另一侧; 默认 context 的客户端读回必须与该侧页面/原生 Cookie 观察一致, 不以同一路由的自我读回代替隔离证据

#### Scenario: 默认离线
- **WHEN** default 离线而 profile1 在线
- **THEN** 省略 profile 的操作明确失败, profile1 的显式调用及列表仍可用

### Requirement: 身份与冲突保护

系统 SHALL 用 UUID/name/instanceId 验证发现记录与连接, 执行前再次验证请求目标.  活跃重名与重复 UUID MUST 拒绝第二次注册并显示冲突.  残留记录不得冒充在线.  关闭一侧 SHALL 不影响其它 profile, 已发送请求 MUST 不重放.

#### Scenario: 重名注册
- **WHEN** 第二个 profile 注册用户明确保存的已在线名称
- **THEN** 第二个显示 PROFILE_CONFLICT, 第一个连接及数据保持, 不覆盖其发现记录

#### Scenario: 改名或重启竞态
- **WHEN** 请求携带旧实例或错误 UUID/name
- **THEN** bridge 在 native 发送前返回 PROFILE_IDENTITY_MISMATCH, 不执行目标工具

#### Scenario: 连接独立
- **WHEN** 一个 profile 关闭且另一个仍在线
- **THEN** 仅关闭侧失败, 另一侧工具与 CDP 可继续使用

### Requirement: 密码授权按 profile 隔离

密码文件 grant SHALL 支持可选 profile, 省略只授权 default.  bridge MUST 使用自身已注册名称匹配授权, 命名 profile 需要显式匹配名称, 不扩大既有文件与页面授权范围.

#### Scenario: 原授权不扩散到其它账号
- **WHEN** profile1 请求使用省略 profile 的旧 grant, 即使来源文件与页面完全相同
- **THEN** bridge 在读取密码文件前返回 INVALID_SECRET_SOURCE, 显式授权 profile1 后才可使用

