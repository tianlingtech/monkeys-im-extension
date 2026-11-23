# 子 session 观测规格

## Purpose

定义浏览器子 session 和 worker 的来源确认, 递归采集, 有界缓存及详情路由, 明确 service worker 多页面关联和独立连接的清理边界, 并规范后连接客户端的有效状态同步, 防止旧来源或在途数据跨越失效边界.

## Requirements

### Requirement: 来源与递归子 session 观测

includeSubSessions=true SHALL 依据原生 Target.attachedToTarget 的 root tab 与父 session 关系采集 iframe, worker 和 service_worker.  nested worker SHALL 递归启用.  子条目 source SHALL 包含 sessionId, targetId, targetType(iframe/worker/service_worker 枚举) 与 parentSessionId(根父为 null), 字符串标识长度 1..1024.  sessionId 是该 tab 内的观测关联标识, 详情由内部当前连接路由, 不承诺调用方能用该值直接发任意 CDP 命令.  不按 URL 或全局 target 枚举推断归属, 不采集无原生关联的 shared worker.

#### Scenario: 多来源及同请求标识
- **WHEN** 根, 两个 child 和另一 tab 产生相同 requestId 的不同请求
- **THEN** 各自响应更新/详情严格按来源匹配, 缺省详情只查根, 显式 child 查询不返回其它来源内容

#### Scenario: 可见初始化失败
- **WHEN** 子 session 域启用, 私有连接附着或递归附着失败, 或登记达到容量
- **THEN** includeSubSessions 响应附加 subSessions 对象, 每次均含 active/非负整数, errors/数组 与 truncated/布尔值; includeSubSessions=false 时不输出 subSessions; errors 最多 20 项, 每项包含 operation, message(最多400字符)及可选 sessionId, 不输出任意原始事件或敏感字段; 初始化中不声称已就绪, 下次显式读取可重试

### Requirement: Service worker 关联与独立连接

service worker 来源 SHALL 表示原生调试关联而非页面独占活动.  Playwright 不消费的 service worker 可由观测方持有独立 targetId 连接, 不借用已被 Playwright 断开的 SID 执行命令.  同一 target 的私有连接 SHALL 共享管理, 最后一个关联退出后释放; 根导航, detach, tab close 与目标结束 SHALL 使对应关联失效.  本方未成功附着的连接 MUST NOT 释放.  释放错误必须显式记录并重试可安全重试的清理, 不自动重放页面请求.

#### Scenario: 同 service worker 关联多个页面
- **WHEN** A/B 原生关联同一个 target, B 触发一次 service worker 活动
- **THEN** A/B 可以分别观测到同一活动, 文档与 scope 明确这不证明 A 发起请求, 关闭 A 不破坏 B 的连接, 两者退出后释放本方私有连接

### Requirement: 缓存和生命周期隔离

仅显式开启过子 session 观测的类别 SHALL 采集 child 事件.  后续 includeSubSessions=false 仅隐藏 child 条目, clear 仍清该 tab 类别全部缓存与计数.  子关联失效后旧摘要可按原缓存规则保留, 详情必须拒绝; 根缓存与其它 tab 不误清.  迟到事件和在途查询不得复活旧实例.  元数据, 错误与摘要整体仍受 50000 字符上限约束.

#### Scenario: 清空与失效
- **WHEN** 带过滤或隐藏 child 的 clear 发生, 随后旧 response 到达, 或 child detach 时 body 在途
- **THEN** 清空覆盖整类, 迟到事件不恢复记录, 在途详情拒绝, 根和其它 tab 继续可用
