# 文件输入规格

## Purpose

定义通过本机文件路径选择浏览器文件控件的公开契约, 统一 bridge 文件预检、控件状态限制、选择结果回读和清空行为, 明确超时与连接失效边界, 确保调用方能够识别失败并避免自动重试产生重复页面副作用.

## Requirements

### Requirement: 文件选择公开输入与输出

系统 SHALL 提供 set_input_files({tabId,backendNodeId,files,frameId?}).  两个 ID 为正整数, files 为必填数组、长度 0..10, 每项绝对路径长度 1..4096 且无 NUL.  路径顺序、空格、Unicode 与重复项 SHALL 保留, 相对路径、未知字段及伪造 verifiedFiles MUST 拒绝.  成功返回 {content:string}, 无 frameId 时 content 为 JSON {backendNodeId,files,cleared}, 显式 frameId 时额外回显 frameId, backendNodeId 为签发的 opaque ref, 每个文件含 name/string、size/非负整数、type/string、lastModified/整数, cleared 为是否请求空数组.

可选 frameId SHALL 按 frame-element-actions 规格选择当前 frame 并验证引用归属, 长度 1..256, 省略保持原行为.  computer 的 frameId 仅支持 backendNodeId click.

#### Scenario: 单文件、多文件与空文件
- **WHEN** 向可用 file input 选择有效普通文件, 含合法空文件, 或向 multiple input 选择多项
- **THEN** 浏览器文件名称/大小与本机预检一致, 顺序保留, 页面能够读取所选文件内容, 返回实际元数据

#### Scenario: 非法输入
- **WHEN** files 缺失、类型错误、超过 10 项, 路径相对/空/NUL/超过4096, ID 非法或含额外字段
- **THEN** 在边界拒绝, 不发送 DOM 文件设置命令

### Requirement: 控件与选择结果校验

extension SHALL 在设置前验证节点为连接中的 input[type=file], 非 disabled(包括禁用 fieldset) 且不启用 webkitdirectory.  非 multiple 控件 MUST 拒绝多文件, 隐藏控件 SHALL 可操作.  非空选择 MUST 采用原生 DOM.setFileInputFiles, 不另发重复 input/change; 设置后名称/大小与预检不符、节点消失或被页面清空 MUST 明确报错, 不自动重试.

#### Scenario: 受限控件不修改
- **WHEN** 节点非 file input、disabled、directory 或 single 控件收到多文件
- **THEN** 返回 TOOL_ERROR, 保留原选择, 不发文件设置命令

#### Scenario: 页面拒绝选择
- **WHEN** change 处理器清空选区或移除控件
- **THEN** 返回明确结果不匹配/节点失效错误, 不声称未发生副作用或自动重放

### Requirement: 明确清空与远程对象清理

files=[] SHALL 使用原生 value setter 清空并派发可冒泡 input/change, 回读 files 为空后返回 cleared=true.  程序清空事件 MUST NOT 被描述为 isTrusted=true.  成功与失败均 SHALL 释放本次 DOM.resolveNode 创建的 remote object, 清理失败与操作失败需显式保留.

#### Scenario: 清空已选文件
- **WHEN** 控件已选择文件后调用 files=[]
- **THEN** files.length=0, value为空, input/change监听收到程序事件, 无自动表单提交

#### Scenario: 异常与对象释放
- **WHEN** 控件查询、设置或回读失败
- **THEN** 返回原错误并尝试释放本次 remote object, 不遗留本次引用; 释放失败时错误可见
