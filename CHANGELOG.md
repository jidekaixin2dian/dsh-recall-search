# Changelog

## 0.2.0 — 2026-12-28

### 中文

这版让长对话更容易缩小范围，也补上了 DSH 0.3.x 的安装兼容。

- **按位置搜索。** 可以把查询限定在会话标题、消息正文或附件名；只查标题时自动停用发言人筛选，切回消息后恢复。预览会标出命中的文件名，引用仍只写入核验过的消息正文。
- **自定义日期。** 按浏览器本地时区计算，起止两天都包含，也可以只填一端。标题搜索按标题更新时间筛选。
- **更多工作区。** 工作区下拉框可以继续加载第 100 个之后的范围；索引代次变化时丢弃旧分页并刷新。窄屏打开预览会收起筛选，已选条件保留。
- **Windows 深层目录。** 修复较长路径下无法创建私有索引、锁定 SQLite 或读取索引的问题；首次初始化时，索引控制操作可以等待未完成的清空恢复。
- **兼容 DSH 0.3.x。** 支持 DSH 0.2.3-alpha.2 以及 0.3.0-rc.2 起的 0.3.x。新筛选需要同时更新 Host 和 Client；已有索引无需重建，省略新增参数时沿用原有行为。

### English

This release makes large conversation histories easier to narrow down and restores installation compatibility with DSH 0.3.x.

- **Search by location.** Limit a query to conversation titles, message text or attachment names. Title-only searches pause the speaker filter and restore it when you switch back to messages. Previews highlight the matching filename; quoting still inserts only the verified message text.
- **Custom dates.** Dates follow the browser's local time zone, include both endpoints and accept either endpoint on its own. Title searches use the title's update time.
- **More workspaces.** Load workspaces beyond the first 100 in the filter menu. A new index generation discards stale pages and refreshes the choices. On narrow screens, opening a preview collapses the filters without losing them.
- **Long Windows paths.** Index creation, SQLite locking and reads now work in deeper folders. During first-time initialization, index control requests can wait for an unfinished clear to recover.
- **DSH 0.3.x support.** Works with DSH 0.2.3-alpha.2 and 0.3.x from 0.3.0-rc.2 onward. The new filters need both Host and Client updated; existing indexes remain usable, and omitted new parameters keep their previous behavior.
