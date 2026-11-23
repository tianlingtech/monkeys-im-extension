# 本地观测历史规格

## Purpose

定义默认关闭的本地观测摘要历史, 通过明确配置和有界存储支持重启后的回溯查询, 规范数据投影, 分页, 实际写入确认, 清理和异常恢复, 并将历史来源与实时调试资格隔离, 避免旧记录或未持久化内容被当作当前事实.

## Requirements

### Requirement: 公开历史操作

系统 SHALL 提供 observation_history, action 必填且为 status/configure/read/clear.  configure 必须有 enabled:boolean, 其它 action 不得有 enabled.  read 可有 tabId/正整数, captureId/UUID, kind/console或network, beforeId/UUID, limit/1..200整数, handler 默认 limit=100; 其它 action 不得有这些查询字段.  未知字段和非法组合 MUST 在共享边界拒绝.  工具返回 {content:string}, content 为 JSON 且不超过 50000 字符.

#### Scenario: 非法操作与状态
- **WHEN** 缺 action, configure 缺 enabled, status/clear 带查询字段, read 带 enabled 或字段非法
- **THEN** 公共边界拒绝; 合法 status 不附着浏览器并返回当前历史状态

### Requirement: 默认关闭与安全摘要

持久化 SHALL 默认关闭, 仅记录开启后有效 live 观测事件的摘要快照.  每条含 id/UUID, captureId/UUID, tabId, kind, capturedAt/Unix毫秒, entry; captureId 标识 root 观测实例, child source 保留原历史关系.  网络每次有效状态变化可以追加独立快照.  不归档旧缓存, headers, body, 原始 CDP payload 或远程对象.  已知 JSON 敏感键和 Bearer/Basic 凭据 SHALL 在持久化前脱敏.  URL 去除 userinfo/query/fragment, 非HTTP(S)仅保留scheme标记.  不保证消除任意未知敏感文本, 文档明确默认关闭与记录内容.

#### Scenario: 开关和数据投影
- **WHEN** 关闭时产生事件, 随后开启并产生 console/网络和带合成认证字段的记录
- **THEN** 关闭阶段不归档; 开启阶段持久化白名单摘要, 无 headers/body, 已知凭据脱敏且 URL 去掉指定部分

### Requirement: 有界历史与游标查询

每条快照的 JSON 字符数 SHALL 不超过 40000, 过大记录明确报错而不写入不可读取数据.  记录 SHALL 合计最多 1000 条, 持久化 JSON 的 UTF-8 大小不超过 2000000 字节, 超限移除最旧并累加 dropped.  read 按追加顺序新到旧, tabId/captureId/kind 取交集, beforeId 指定该记录之前的旧记录; 未知或已淘汰游标 MUST 报错.  输出含 records, nextCursor/UUID或null, omitted/未返回匹配数以及状态字段.  超过limit或总字符预算时截掉较旧的整条记录, 有更多匹配时 nextCursor 为最后返回记录的 id.  历史读取不调用 CDP, 不要求原 tab 存在, 不使历史 requestId 或 ref 恢复为 live 可操作引用.

#### Scenario: 关闭页面后分页
- **WHEN** 保存多个 tab/category 的记录后关闭原 tab, 按过滤和 beforeId 分页
- **THEN** 历史仍可读, 顺序稳定且无重复, 状态与来源明确; live 详情不因历史存在而恢复

#### Scenario: 数量与字节预算
- **WHEN** 产生超过容量或包含多字节文本的大量快照
- **THEN** 数量和UTF-8字节均受限, dropped递增, 输出不超过50000字符且游标连续

### Requirement: 写入与清理一致性

status SHALL 含 enabled/boolean, count/dropped/bytes/非负整数, maxRecords/maxBytes/固定上限, pendingWrite/boolean, error/null或400字符内通用错误.  read/configure/clear 必须等待其调用时相关版本写入完成, read必须从实际写入成功的快照查询, 可包含合并写入期间到达的事件, 不返回已被合并淘汰且从未落盘的记录, 不无限等待后来追加的事件.  实际存储写入 MUST 串行并合并事件.  configure false 停止未来历史记录但保留旧记录.  history clear 清记录及 dropped, 正常保留 enabled, 不修改 live 缓存或其它 storage key.  clear 之后的新事件可以继续记录, 旧在途写入不得复活已清内容; 在途 read 跨 clear 返回明确失效错误.  live clear 不清历史且描述必须说明.

#### Scenario: 清理与写入竞态
- **WHEN** 旧写入尚在途时 clear 或关闭配置, 或历史 read 等待期间 clear
- **THEN** clear/配置按序持久化, 不被旧写覆盖; 已跨 clear 的旧 read 不返回旧记录, 其它存储key及live缓存不变

### Requirement: 重启与存储失败

已完成写入的配置和记录 SHALL 在同profile扩展重启后恢复, 不恢复旧live缓存/调试session, 新live实例使用新captureId.  加载必须验证格式版本, 白名单结构和预算.  无效或不支持版本 MUST 显式报错并保持原存储, 只有显式 clear 可以重置为 disabled 空历史.  写入失败 MUST 暂停历史采集并公开错误, 不声称持久化成功, 其它live工具继续可用; 显式configure或clear可重试.  不保证突然终止前尚未完成的写入.

#### Scenario: 重启回读
- **WHEN** 历史read已确认写入, 扩展或隔离profile重启后再次查询历史
- **THEN** 原记录和配置恢复, 旧captureId可过滤, 新观测captureId不同, 历史查询不重新附着旧tab

#### Scenario: 存储异常和修复
- **WHEN** 存储读取/写入拒绝, 或存储包含非法结构/不支持版本
- **THEN** status或操作返回明确错误, 不输出原始存储载荷到诊断, 不自动覆盖损坏数据; 显式清理成功后恢复可用
