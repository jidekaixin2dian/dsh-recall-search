# DSH Recall Search

在 DeepSeek Harness（DSH）里搜到以前聊过的那句话，直接引用到眼前的草稿。

比如，你正在「发布准备」工作区写发版文档，记得之前聊过验收清单，却忘了在哪个会话。打开 Recall 搜 `验收清单`，就能在「产品迭代」的旧对话里找到那句「补齐安装、升级和回滚检查。」只选这句话就够了，不用把整段对话复制过来。

[安装](#安装) · [English](#english-quick-start) · [版本记录](https://github.com/jidekaixin2dian/dsh-recall-search/releases)

![Recall 演示：搜索「验收清单」，左边是两个工作区的结果，右边是所选消息和前后文。图中使用示例会话。](https://raw.githubusercontent.com/jidekaixin2dian/dsh-recall-search/v0.1.0/docs/images/recall-preview.png)

## 安装

当前正式版为 [0.1.0](https://www.npmjs.com/package/@jidekaixin2dian/dsh-recall-search/v/0.1.0)，适配 **DSH 0.2.3-alpha.2**。

**Desktop**：打开「插件」→「安装第三方插件」，粘贴下面的地址。安装完成后点「立即启用」。

```text
github:jidekaixin2dian/dsh-recall-search
```

**Web**：使用 Node.js 24，在运行 DSH Web 的机器上执行下面的命令，然后重启 DSH Web。命令中的 `web` 是安装目标；如果你用的是自己命名的 Profile，就换成它的名字。

```sh
dsh plugin --profile web add @jidekaixin2dian/dsh-recall-search@0.1.0 --registry=https://registry.npmjs.org
```

也可以改用 GitHub 安装，任选一种即可：

```sh
dsh plugin --profile web add github:jidekaixin2dian/dsh-recall-search
```

## 把旧消息带进新草稿

1. **先打开要继续写的对话。** 在「设置 → Recall」点「打开 Recall 搜索」。也可以直接点侧栏的 **Recall**。底部有其他插件入口时，Recall 会移到「新建会话」下方。快捷键是 `Ctrl+Alt+Shift+F`（macOS：`⌘⌥⇧F`）。
2. **搜一个记得的词。** 默认搜当前 Profile 下你能访问的工作区，结果按会话分组。结果太多就按工作区、发言人（我 / AI）或时间筛选。找命令原文可选「精确」，记不清拼写可试「模糊」。
3. **点一条消息看前后文。** 需要整条就点「引用到当前草稿」；只需要一句，就拖选那句话，点「引用所选片段」。长回复会打开到命中位置附近。引用会插进原来的草稿，由你决定什么时候发送。

会话标题、消息正文和附件名都能搜；附件里的内容不参与搜索。只匹配到标题时，没有消息正文可引用。

### 用位置和日期缩小范围

以下功能在源码版中提供，npm 0.1.0 尚未包含。升级时请一起更新 Host 和 Client，已有索引可继续使用。

例如，想找上个月收到的 `验收清单.xlsx`，可以搜 `验收清单`，打开「筛选」，把「搜索位置」切到「附件名」，再用「自定义日期」选上个月的首日和末日。点开命中后，预览会标出匹配的文件名。引用仍只取该条消息的正文。

- 「搜索位置」默认选「全部」，也可以只查会话标题、消息正文或附件名。只查标题时会暂时停用发言人条件，切回消息后自动恢复。
- 自定义日期按浏览器所在时区计算，包含起止两天。只填一端也可以。只查标题时按标题更新时间筛选。
- 工作区多时可在下拉框中选择。超过 100 个时点「加载更多工作区」。收起筛选后，状态栏仍显示当前条件。点「清空筛选」可保留关键词并恢复全部范围。

## 想找的对话没出现？

在「设置 → Recall」或搜索面板的「索引与隐私」查看覆盖范围。Recall 设置页的顶部有项目和反馈入口。首次使用还没建好索引，或之前暂停过，点「增量同步」。显示「部分覆盖」时，当前结果还不全；如果旧会话仍在等待 DSH 迁移，也可能暂时搜不到。

搜索在运行 DSH 的机器上完成，不调用模型。点「清除索引」只会删掉 Recall 的搜索缓存，不动原始会话。同步也会暂停，重启后仍保持暂停，直到你再次同步或重建。

### 换个位置保存索引 <a id="private-index-folder"></a>

默认位置是 `<DSH_HOME>/cache/dsh-recall-search/<profile-key>/index.sqlite`。如果默认目录通不过权限检查，可以在对应 Profile 的 `cordis.patch.yml` 里指定一个本机专用目录：

```yaml
- id: dsh-recall-search
  config:
    cacheDirectory: "D:/RecallIndex"
```

使用绝对路径。插件会检查目录及其上级目录的权限。重启 DSH 后，在「索引与隐私」里点「增量同步」。每个位置各存一份索引和暂停状态；不想保留旧缓存，就在切换前清除它。

## English quick start

Recall finds an old DSH message across workspaces in the same profile and lets you quote it in another conversation. Search a title, message, or attachment name, then open a result to read the surrounding exchange.

- **Install:** For DSH `0.2.3-alpha.2`, open **Plugins → Install a third-party plugin** in Desktop, enter `github:jidekaixin2dian/dsh-recall-search`, and select **Enable now**. On Web, use Node.js 24, run the [npm command above](#安装) for your profile, and restart DSH Web.
- **Quote:** Open the conversation you want to write in, then go to **Settings → Recall** and select **Open Recall Search**. You can also click **Recall** in the sidebar. If another plugin uses the bottom of the sidebar, Recall moves below **New session**. Search for a word you remember and open a matching message. Long messages open near the match. Quote the whole message, or highlight just the passage you need. It goes into your draft without sending it.
- **Missing results?** Check coverage in **Settings → Recall** or in the search panel's **Index & Privacy**. The settings page links to the project and issue tracker. Start an incremental sync if the index is empty or paused. Clearing the index keeps your conversations and pauses future indexing.

**Filters in the source build** are available when you update both Host and Client. The npm 0.1.0 release predates these options. You can keep your existing index.

Open **Filters → Search in** to search only session titles, message text, or attachment names. Title searches use the title update time and temporarily suspend the speaker filter. **Custom dates** includes both local calendar days and accepts either end on its own. Select **Load more workspaces** to go beyond the first 100. Matching filenames are highlighted in the preview. Quoting inserts only the message text.

<details>
<summary>开发与本地验证</summary>

[Host 与 Client 接口说明](docs/host-client-contract.md) 记录了检索、预览和引用的请求及返回值。开发环境使用 Node.js 24。

```sh
npm ci
npm run lint
npm run typecheck
npm run build
npm test
```

构建会检查插件入口和 npm 包内容。测试使用合成会话和独立的 SQLite 索引，客户端交互测试通过 React 和 jsdom 挂载真实插件面板。在 Windows 上，如果工作目录允许其他账户删除文件，可将 `DSH_RECALL_TEST_CACHE_PARENT` 指向受保护的测试目录。

用 `pwsh -File scripts/restart.ps1 -Verify` 可以在隔离环境中启动、验证并停止实例。加 `-Native` 可通过已安装的 DSH WebServer 测试，使用的仍是合成会话。

要分步调试，先运行 `pwsh -File scripts/restart.ps1`，再运行 `node scripts/e2e.mjs` 和 `node scripts/inspect-index.mjs`，最后用 `pwsh -File scripts/restart.ps1 -Stop` 停止。临时数据保存在 `work/`，正常停止后会移除临时凭据。

`node scripts/e2e.mjs --benchmark` 用 100、1,000、10,000 条合成会话测量查询耗时（P95），同时报告索引覆盖率及候选结果达到上限的次数。每种模式、每档规模各测 32 次。

</details>

[npm 下载 513 次](https://api.npmjs.org/downloads/point/2026-12-02:2026-12-04/@jidekaixin2dian%2Fdsh-recall-search)（2026-12-02 至 12-04，UTC） · [反馈问题](https://github.com/jidekaixin2dian/dsh-recall-search/issues) · [MIT 许可证](LICENSE)
