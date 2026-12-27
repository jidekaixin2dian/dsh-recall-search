# DSH Recall Search Host–Client 冻结契约 v1

适用 Host 为 DSH 0.2.3-alpha.2 与 DSH 0.3.0-rc.2 起的 0.3.x。H/ 指对应版本安装包中的 @deepseek-ai 包根。0.2.0 起未使用任何被 0.3.x 移除或重命名的 Host/Client 接口；Host 仍只依赖 `webServer`、`connection.rpc`、`sessionQuery`、`sessionPersistence`、`workspaceRegistry`、`profileContext` 与 `session/*` 事件，Client 仍只依赖 `slots`、`sessions`、`layout`、`uiWorkspace`、`connection`、`locale`、`shortcuts` 与 `react`/`react-dom`。


### 3.1 传输、域和通用类型

- RPC channel `/dsh-recall-search`。HTTP fallback `POST /plugins/dsh-recall-search/api/<endpoint>`，同源、DSH 认证、`Content-Type: application/json`、`Cache-Control: no-store`，拒绝 URL 参数、GET 写入和额外字段。两者的应用 envelope 都为 `{"ok":true,"value":{…}}` 或 `{"ok":false,"error":{"code":"recall/…","message":"recall/…","details":{…}}}`。RPC 由官方再加 wire frame。HTTP 构建受理用 202，其余成功用 200。本地 Desktop 的 `dsh-app:` 代理不传递 `Content-Length`，因此该入口直接走同源 HTTP。其他入口只在发出 RPC 前确认该渠道不可用时走 HTTP。客户端按错误码本地化，DSH 入口先返回的非 JSON 401/403/503 也映射为对应状态。
- JSON 必须是对象，无字符串/数字强制转换；空请求发 `{}`。逻辑 JSON 上限 16 KiB，RPC wire frame 20 KiB。fallback 流式计字节并将读入限制为 5 s；RPC HTTP carrier 在 DSH 预缓冲前校验单一 `Content-Length` 及体积，拒绝缺少长度或分块传输，不能把官方默认 300 MiB 当插件限额。未能验证 ingress guard 的 carrier 不开放该路径。两侧均传递中止。初始资源预算为每 Peer 每秒 8 次读请求、突发 12 次，搜索 Worker 全局最多 2 个并发、4 个排队；超出用 rate-limited。exact/smart 服务上限 1 s，fuzzy 1.5 s，超时作失败。`H/dsh-client-connection/src/http-bridge.ts:11,61` · `H/dsh-host-webserver/src/index.ts:650`
- 生产所有端点仅接受 Host 发放且仍有效的 owner Peer。请求、候选与响应均限制为当前 `profileContext`、当前可证明存在的非归档普通会话。scope 失效时不返回旧标题、正文、计数或页。索引缺失时授权现场预览仍可显式读取，读取动作不恢复或重建索引。生产不注册 `probe/seed/bench/semantics/index/sessions`；测试模块从打包名单排除，只有隔离 Profile 且 `process.env.DSH_RECALL_TEST_ENDPOINTS === '1'` 才挂载诊断。
- 以下每个请求均可带 `requestId?:string`（1–64 个 ASCII 字母、数字、`_`、`-`）。成功值均并入 `Base`，无 requestId 时回显 `null`。`?` 可省，其余必填。`UInt` 为非负安全整数，拒绝 `-0`。`Ms` 为 UTC epoch 毫秒 UInt。`Id` 是 Host 生成的 22 字符 base64url opaque token。`sessionId` 使用 DSH opaque 字符串，1–512 UTF-8 字节、无控制字符，不当作文件路径。`generation` 在可见索引代次、scope、clear 或服务重启变化时更换。

```ts
type Base = { requestId: string|null, generation: Id }
type Coverage = 'none'|'partial'|'complete'
type Mode = 'smart'|'exact'|'fuzzy'
type SearchField = 'title'|'text'|'attachment'
type Role = 'user'|'assistant'
type Surface = 'current'|'shadowed'|'log-only'
type Range = { start: UInt, end: UInt }
type Hash = 'sha256:<64 lowercase hex digits>'
type Session = { sessionId: string, title: string|null, cwd: string|null,
  workspaceId: string|null, workspaceTitle: string|null, createdAt: Ms|null, live: boolean }
type Msg = { sessionId: string, seq: UInt, messageId: string, role: Role,
  type: 'user/message'|'assistant/message', time: Ms|null, surface: Surface }
type MatchType = 'exact'|'phrase'|'all_terms'|'partial'|'fuzzy'
type MatchSource = 'title'|'content'|'both'
type Snippet = { snippet: string, snippetStart: UInt, fieldLength: UInt, ranges: Range[],
  matchType: MatchType, matchSource: MatchSource }
type Hit = Snippet & (
  { kind: 'title', sessionId: string, seq: null, messageId: null, role: null, type: 'session/title',
    time: Ms|null, surface: null, snippetField: 'title', attachmentIndex: null }
  | (Msg & { kind: 'message', snippetField: 'text'|'attachment', attachmentIndex: UInt|null }))
type Group = Session & { hits: Hit[], totalHits: UInt, titleRanges: Range[] }
type Build = { id: Id, trigger: 'startup'|'auto'|'manual', mode: 'incremental'|'full',
  status: 'running'|'cancelling'|'succeeded'|'partial'|'cancelled'|'failed',
  startedAt: Ms, finishedAt: Ms|null, done: UInt, total: UInt|null, failed: UInt, code: string|null }
type State = 'unavailable'|'clearing'|'degraded'|'paused'|'building'|'unbuilt'|'ready'
type Stats = Base & { contractVersion: 1, state: State, paused: boolean, reason: string|null,
  coverage: Coverage, sessions: UInt, messages: UInt, eligibleSessions: UInt|null,
  bytes: UInt|null, schemaVersion: UInt|null, lastBuildAt: Ms|null, lastReconcileAt: Ms|null,
  storageLocation: string|null, build: Build|null }
type PreviewPart = Msg & { text: string, start: UInt, end: UInt, totalUtf16: UInt, hash: Hash,
  attachments: string[], attachmentsCapped: boolean }
```

### 3.2 索引控制和 Facets

stats、build 和 cancel 通常有 8 秒执行预算。Windows 首次初始化可能需要恢复上次未完成的清空并检查目录权限，此时这三个请求可额外等待最多 15 秒。clear 的预算为 15 秒。搜索预算不随初始化状态改变。

| 端点 | 请求 | 成功值 `value`（均并入 `Base`）与语义 |
|---|---|---|
| `index/stats` | `{}` | `Stats`。`state` 按上述 union 从左到右择第一适用状态；可验证旧索引继续受当前范围限制。coverage none 表示无可信基线，partial 表示有已验证子集但仍有待处理/失败，complete 表示当前基线已全部对账。sessions 计已索引且当前可验证的会话，messages 排除标题，eligibleSessions 为全量范围会话数，未确认时为 null。bytes 为经过归属验证的当前索引及 sidecar 占用，未知为 null。storageLocation 只给符号化位置，`reason` 为当前异常错误码或 null。最后成功或部分发布时更新 lastBuildAt。 |
| `index/build` | `{full?:boolean}`，默认 false | `{accepted:true,build:Build}`。验证能力与路径后恢复运行并立即受理，既有构建或清空中返回 `index-busy`。incremental 处理脏项和失配项；full 重新核验全量并写影子库，清除/取消后旧代次不能发布。授权、墓碑和并发更新补齐后才换库。Client 轮询 stats；失败或只完成部分通过 Build 与 coverage 显示。 |
| `index/cancel` | `{buildId?:Id,pause?:boolean}`，pause 默认 false | `{cancelRequested:boolean,paused:boolean,build:Build\|null}`。省略 ID 作用于当前任务，传不等于 stats 当前/最近任务的 ID 返回 `stale-build`。正在运行/取消中为 true，空闲或已结束为 false。pause=true 即使空闲也持久暂停；为 false 只取消本次，不改既有暂停状态。接受取消后不再允许该任务写入或发布，资源退出可异步完成。 |
| `index/clear` | `{}` | `{cleared:true,paused:true}`。先封锁旧代次并持久化暂停及清空意图，取消并排空构建和增量写入，提交清除，验证 `wal_checkpoint(TRUNCATE)` 完成。关闭并按归属清理旧 DB/sidecar，必要时切换到已 checkpoint 的空库。失败返回 `clear-failed` 并维持故障关闭，待恢复继续清理。原生会话不动；重启仍 paused，只有显式 build 恢复。 |
| `index/facets` | `{limit?:UInt,offset?:UInt,generation?:Id}`，默认 100/0，limit 1–100，大于 0 的 offset 要带原 generation | `{coverage,workspaces:[{cwd,workspaceId,workspaceTitle,sessions,newest}],roles:[{role,messages}],loaded,hasMore,nextOffset}`。workspace 字段的类型同 `Session`，sessions/messages/loaded 为 UInt，newest 是该分组最新已核验消息或标题时间（`Ms\|null`），nextOffset 为 `UInt\|null`。只计本代范围，workspace 按 newest 降序、null 时间最后，再按 cwd 确定顺序；roles 固定 user、assistant，允许 0 计数。代次不匹配返回 `stale-result`。 |

已受理的 build/clear 属于 Host 生命周期，传输断开终止等待；`index/cancel` 明确终止构建。累计 `done/total/failed` 以作业内会话为单位，枚举前 total=null，终态才有 finishedAt。Build.code 为失败/取消的固定应用错误码或 null。

### 3.3 `index/query` 与展开

```ts
type Query = { query: string, mode?: Mode, field?: SearchField, limit?: UInt, offset?: UInt, searchId?: Id,
  cwd?: string|null, roles?: Role[], since?: Ms, until?: Ms, currentCwd?: string|null }
type QueryValue = Base & { mode: Mode, searchId: Id|null, coverage: Coverage,
  items: Hit[], groups: Group[], loaded: UInt, hasMore: boolean, nextOffset: UInt|null,
  candidateCapped: boolean, elapsedMs: number }
type Expand = { searchId: Id, sessionId: string, limit?: UInt, offset?: UInt }
type ExpandValue = Base & { searchId: Id, sessionId: string, items: Hit[], totalHits: UInt,
  loaded: UInt, hasMore: boolean, nextOffset: UInt|null, candidateCapped: boolean, elapsedMs: number }
```

- `index/query` 默认 smart、limit=20、offset=0。query ≤256 Unicode code points 且 ≤4 KiB UTF-8，拒绝非法 Unicode/NUL，规范化最多 16 个词。全空白查询返回空集合、searchId=null、loaded=0、hasMore=false、nextOffset=null、candidateCapped=false。limit 1–100，offset 0–500。省略 `cwd` 为全部授权工作区，`null` 仅未绑定官方 Workspace，有值取 `workspaceRegistry` 的 canonical path 精确匹配。无对应 workspace 的记录归未绑定，即便原始 header 有 cwd。传入 path 仅作匹配；currentCwd 只在排序同层加轻权重，null/省略/未知均无加权。roles 省略为全部，给出须为 1–2 个不同合法值，OR；since/until 均闭区间，since≤until。带时间筛选时排除时间未知的文档。
- 省略 `field` 沿用 v1 的全部位置搜索。指定 `title` 只查会话标题，不能同时传 `roles`。指定 `text` 或 `attachment` 只查对应消息正文或附件名，可按消息发言人筛选，此时标题仅作分组展示，不参与匹配、加权或高亮。旧 Host 会拒绝未知字段，启用新条件需同步升级两端。
- Client 将自定义日期换算为本地首日零点至末日次日零点前 1 毫秒，可只传一端。早于 Unix 纪元的首日零点按 0 处理。翻页使用首轮确定的时间戳，变更 `field` 或其他语义条件必须重新查询。
- SQL 对所有分支先应用已授权/无墓碑范围、workspace/role/time/field，再在去重后的候选上取最多 500 个逻辑文档并探测是否超出。候选未穷尽就置 `candidateCapped:true`，不能据此报全量总数。标题与正文/附件独立验证。只有 title 匹配时返回一条 `kind:'title'`、`seq:null` 命中，按标题 updatedAt 做时间过滤，传了 roles 时不注入 title-only 命中。全部位置搜索中，同一会话内的消息和标题都命中时归并标题匹配与 titleRanges，相应消息命中取 `matchSource:'both'`。只有 content 匹配时为 content，附件名计入 content。
- **模式**。exact 按规范原文的大小写敏感、连续字面子串，只给 `exact`，保留符号和空格。smart 依次为 exact → `phrase`（NFKC、Unicode lowercase、空白合并、汉字之间空格可折叠，不剥离符号）→ `all_terms`（同字段内所有词可无序出现，允许词内子串）→ `partial`（至少一半、至少一个不同词，且未全匹配）→ `fuzzy`。smart 的 fuzzy 层要求近似窗口覆盖整个查询。fuzzy 模式保留前面的匹配层，并在整短语近似之外开启词级近似，同字段至少命中半数查询词、且至少一个词发生编辑，归 fuzzy 层。模糊按规范化 code point 的连续窗口做带相邻换位的编辑距离。每个被比较的查询串长度 1–2 不纠错、3–7 最多 1 次、≥8 最多 2 次。排名层级优先，层内 partial 词覆盖多者优先、fuzzy 距离小者优先，随后才按标题/currentCwd 轻权重、时间（null 最后）、sessionId/seq 稳定打破并列。
- 初次查询创建绑定 Peer/Profile/generation/语义条件的内存 searchId，TTL 60 秒、每 Peer 最多 8 个。翻页传同一 searchId 与相同 query/mode/filters，limit/offset/requestId 可变，offset>0 必须传 searchId。资格变化或失效返回 `stale-result`，Client 清旧页重搜。`groups` 按最优 hit 排序并分页，每组最多 2 个摘要 hit，`items` 等于本页 `groups.flatMap(g=>g.hits)`。`loaded` 为 `min(可分页总组数,offset+本页组数)`，`hasMore` 仅表示此快照还有组，nextOffset 有更多时为 `offset+本页组数`，否则 null。搜索覆盖与候选上限独立显示。
- `index/query/group` 用 `Expand` 在原快照中展开单组。默认 limit=20、offset=0，limit 1–100，offset 0–500。只回该组命中页，`totalHits` 为候选验证、去重后的整组命中数，`loaded` 为 `min(totalHits,offset+items.length)`，hasMore/nextOffset 按本组计算。group 不在此快照中用 `not-found`。`candidateCapped` 继承原查询。`elapsedMs` 是 Host 执行时间，含复核和候选计算，不含网络。
- `snippet` 是原字段的连续切片，最多 240 Unicode code points；省略号由 UI 根据 snippetStart/fieldLength 单独绘制。`ranges` 坐标相对于实际 snippet，`titleRanges` 相对于 group.title。均为 0-based UTF-16 半开区间，排序、无重叠、最多 16 段，安全扩到字素边界；无法证明高亮时发 `[]`。snippetStart/fieldLength 同为 UTF-16。attachmentIndex 只在 snippetField=attachment 时为附件在可见列表中对应 UInt，其他为 null。字段来自同一代的已有授权投影。

### 3.4 `index/preview` 与 `quote/resolve`

```ts
type Preview = { sessionId: string, seq: UInt|null, before?: UInt, after?: UInt, textOffset?: UInt, generation?: Id }
type PreviewValue = Base & { source: Session, message: PreviewPart|null,
  before: PreviewPart[], after: PreviewPart[], contextCapped: {before:boolean,after:boolean},
  hash: Hash|null, surface: Surface|null, liveVerified: true }
type Quote = { sessionId: string, seq: UInt, start?: UInt, end?: UInt, expectedHash?: Hash, generation?: Id }
type QuoteValue = Base & { source: Msg & {title:string|null,cwd:string|null}, hash:Hash } & (
  { unchanged:true, text:string, range:Range } | { unchanged:false, text:null, range:null })
```

- 每次从 `sessionQuery` 重新授权并建立当前权威观察，检查目标源和身份，响应前再查 Peer、范围、归档及代次。`liveVerified:true` 表示当前权威源可验证，含冷读。若请求传 generation 必须匹配。`seq:null` 只用于标题预览，返回当前授权标题且 message/hash/surface 为 null，两侧数组空，contextCapped 两侧 false；明确提供 before/after/textOffset 则拒绝。消息预览前后各默认 2、范围 0–5，从目标两侧各至多 50 个原始事件中取最近的允许消息，两个数组都按 seq 升序。未取足且原始扫描边界尚未到日志边缘时置对应 contextCapped=true。
- 正文为允许的 text blocks 原样保留空白，以 LF 拼接，块内 CRLF/CR 转 LF，与原生 Composer 一致。仅记录事件已带的 `file.attachment.name`、`image.attachment.name`，按内容块顺序；不由 attachmentId 推测路径或读取附件。预览最多回 32 项名称，超限置 attachmentsCapped，超出部分按部分覆盖处理。目标文本从 textOffset（默认 0）回至最多 16,384 code points/64 KiB；邻近消息各从 0 回至 1024 code points/4 KiB。`start/end/totalUtf16` 用全文 UTF-16 坐标，`end=start+text.length`。非 Unicode 字符边界或超出长度拒绝，空正文只允许 offset 0。hash 始终对应全文；目标 hash/surface 与 message 相同。
- `hash` 计算为 `sha256:` 加小写 SHA-256 hex，输入为 UTF-8 编码的 `JSON.stringify([sessionId,seq,messageId,type,time,surface,完整规范正文,完整允许附件名列表])`。`quote/resolve` 的 start/end 全省表示全文；成对出现时要求 expectedHash，半开区间须满足 `0≤start<end≤text.length` 且不切断代理对。缺 expectedHash 的整条引用用当前可信索引中的同事件 hash；无基线返回 `preview-required`。Hash 不同返回 `unchanged:false,text:null,range:null`，只带当前合规 source 元数据及 hash。匹配后按选择校验非空白、≤8000 Unicode code points、≤32768 UTF-8 字节，超限不截断。源不可见、删除或不在纳入范围返回 `source-gone`；有效源正文为空白返回 `no-text`。Host 不收目标草稿 ID、不改草稿。
- Client 打开时固定唯一活动主视图 Session、scope/Composer 引用和选区。使用官方 Client Session list 的 `retainedBy.mainView` 与当前布局确认目标。异步复核后若发生目标/代次/锁定变化、插件关闭、重复点击或 unchanged 不为 true，停止插入。只调用目标 `SessionInput.insertQuote` 并以其返回值判断，在既有选区末尾插入，不覆盖既有内容，保留可撤销边界。显式复制也只接收当前已验证文本。alpha.2 跨会话导航默认留在只读预览。`H/dsh-client-ui-layout/src/client/DocumentTitle.tsx:17` · `H/dsh-api-session-controller/src/client/sessions/service.ts:510` · `H/dsh-client-ui-conversation/src/client/contract/input.ts:184` · `H/dsh-client-ui-conversation/src/client/input/facade.ts:288` · `H/dsh-client-ui-conversation/src/client/input/editor/runtime.ts:374`

### 3.5 错误码

下表为 `recall/` 后缀。`message` 固定为完整 code，Client 用 locale。`details` 默认空对象。除表内允许的字段外，不带原始异常、SQL、输入值、正文、磁盘路径、token 或堆栈。

| HTTP | 固定错误码后缀 | 条件与允许的 details |
|---|---|---|
| 400 | `invalid-json` / `invalid-argument` | JSON 无效 / 形状、字段、枚举、长度、区间组合错误。后者可带 `{field}`，限契约字段名。 |
| 401 / 403 | `unauthenticated` / `forbidden` | 缺少/失效 Peer / 非 owner 或来源不符合入站策略。 |
| 404 | `endpoint-not-found` / `not-found` / `source-gone` | 未注册端点 / 组不在快照 / 源或 seq 缺失、不符合范围或无法授权。统一处理猜测来源与实际撤权。 |
| 405 / 411 / 413 / 415 | `method-not-allowed` / `length-required` / `payload-too-large` / `unsupported-media-type` | HTTP 方法、RPC 预读长度、请求体积、媒体类型约束。 |
| 409 | `stale-result` / `stale-build` / `index-busy` / `preview-required` | 快照失效 / build ID 过期 / 作业互斥 / 引用缺可信基线。index-busy 可带 `{buildId}`。 |
| 422 | `bad-range` / `no-text` / `quote-too-large` | 原文坐标越界或切代理对 / 无可引用的非空白文本 / 选择超限。末者 details 为 `{chars,bytes,maxChars:8000,maxBytes:32768}`。 |
| 429 | `rate-limited` | 读入、查询或作业队列超限，可带 `{retryAfterMs}`。 |
| 499 / 504 | `cancelled` / `timeout` | 取消（若通道仍可应答）/ 达执行时限。已断开时客户端按 transport abort 处理。 |
| 503 | `index-unavailable` / `index-degraded` / `storage-unsafe` / `source-unavailable` | 缺服务或 scope / 缓存损坏、不可读或暂不可用 / 路径归属无法证明 / 官方源损坏、读取或一致性验证失败。stats 能安全执行时用 state+reason 表达当前未就绪。 |
| 500 | `clear-failed` / `internal` | 清空或 checkpoint 失败 / 其他未分类故障。 |
