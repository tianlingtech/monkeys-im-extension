# 从本机文件设置密码框

`set_password_from_file` 从本机显式授权的单个文件读取内容, 仅设置顶层页面的 `input[type=password]`.  模型工具参数不携带明文, 不点击提交, 不创建或更新业务记录, 不自动重放请求.

公开参数包含 `tabId`, `backendNodeId`, `filePath`, `expectedOrigin`, `expectedPathname` 五个必填字段, 以及可选 `profile`.  `backendNodeId` 来自目标 profile 的最新 `read_page` 或 `find`; 不支持 `frameId`, `value`, `text`, `secret`.  `expectedOrigin` 为精确 HTTP(S) origin, 不带末尾斜杠或用户信息; pathname 精确匹配, 不含 query 或 fragment.  query 和 fragment 不属于授权匹配范围.

本机 bridge 每次请求读取 `~/.config/mie/password-grants.json`.  文件由用户或获明确授权的本机操作配置, 没有工具可远程创建 grant.  格式如下, 路径仅为示例:

grant 可包含 `profile`, 省略时仅适用于 `default`.  命名 profile 必须显式授权对应名称, bridge 用自身已注册的名称校验, 不允许请求伪装为其它 profile.  下例授权 default; 如需 profile1, 在该 grant 增加 `"profile":"profile1"`.

```json
{
  "version": 1,
  "grants": [
    {
      "filePath": "/private/tmp/example-password.key",
      "expectedOrigin": "https://example.test",
      "expectedPathname": "/settings"
    }
  ]
}
```

grant 必须精确绑定文件、origin、pathname 和 profile, profile 省略时只匹配 default.  调用者不能通过传入参数授权新文件或新页面.  grant 文件和密码文件都必须是当前 uid 所有、权限恰好 `0600` 的普通文件.  路径必须为规范绝对路径, 不允许符号链接.  grant 上限 64 KiB, 最多 16 条; 密码文件为非空严格 UTF-8, 最多 4096 bytes, 不允许 NUL, 不隐式 trim 或去 BOM.  末尾换行也不会移除; 页面密码框可能拒绝精确保留换行, 此时操作失败而不是静默改写内容.

父目录链必须由当前 uid 或 root 所有, 拒绝 group/other 可写且没有 sticky bit 的目录, 允许可信 owner 的 sticky 临时目录.  读取通过 no-follow 文件描述符完成, 先核验类型、所有者、权限和大小, 打开后核对规范路径与 dev/ino, 有界读取后再检查文件是否变化.  不将能直接修改 grant 的同 uid 进程当作隔离对象.  文件读取错误和 schema 校验错误不会输出文件内容或原始异常.  grant 修改或撤销对下一次调用生效; 不撤回已经读入或发送的在途请求.  任务结束由授权方撤销 grant 并清理凭据文件, 工具本身不删除用户文件.

内部 native 请求携带准备后的明文, 不携带文件路径.  插件在隔离执行环境中解析目标节点, 在同一同步执行内检查顶层 document、节点连接状态、精确 origin/pathname、真实 INPUT/password、非 disabled/readOnly, 然后使用原生 setter 并发送 input/change.  成功仅返回 `{"ok":true,"backendNodeId":123}`, 不返回值、长度或 hash.  实际赋值后回读只在页面函数内部比较, 不把值回传.

| 错误码 | 含义 |
| --- | --- |
| `INVALID_SECRET_SOURCE` | 文件或 grant 缺失、未授权或不合法 |
| `SECRET_TARGET_MISMATCH` | 执行时目标不符合授权页面或密码框限制 |
| `SECRET_INPUT_FAILED` | 设置或清理失败, 结果可能未知 |
| `NOT_SENT` | native 发送前链路不可用 |
| `TIMEOUT` | 准备或执行超时, 已发送时不保证未赋值 |
| `SENT_LINK_LOST` | 发送后失联, 不自动重试 |

前三个错误仅使用固定 message.  bridge 对该工具的 native 回包使用白名单, 不转发页面异常、额外字段或原始 schema 错误.  异步准备完成时重新核验 native 连接代次、客户端及预算, 防止断线后重放.

保证范围是 MIE 设置链路的 password-only/no-echo.  明文仍会存在于本机进程内存、native 帧、CDP 参数和目标页面中, 不承诺 JavaScript 字符串的可靠擦除.  页面 input/change 监听器仍会执行, 可能联网、记录或复制值.  后续 AX、截图、console、network、观测历史、CDP relay 也不自动具有 secret-free 保证.  使用前必须确认目标页面已获授权及其事件行为, 不把 localhost transport 误认为目标页面被限制为本机.  需要全生命周期隔离时, 此工具不足以满足要求.

该工具从 `tool-defs` 0.15.0 开始提供, 0.16.0 增加可选 profile 及按 profile 的 grant 限制, 协议版本保持 1.  插件与 bridge 更新需重新构建并 Reload MIE, MCP 客户端需刷新工具列表.  开发只使用可丢弃的假凭据和隔离页面.
