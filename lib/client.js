/**
 * dsh-recall-search — Client half.
 *
 * Spotlight-style cross-workspace recall overlay bound to Host Contract v1.
 * - Minimalist Blueprint aesthetic aligned with DSH light & dark theme tokens.
 * - Strictly plain-text rendering (zero raw HTML, zero auto-links/images).
 * - Quotes target the active main-view conversation captured on open, never the
 *   source hit session, and always re-verify live hash & composer state first.
 */

;(() => {
  const factory = (require) => {
    const React = require('react')
    const { createPortal } = require('react-dom')

    const CHANNEL = '/dsh-recall-search'
    const API_PREFIX = '/plugins/dsh-recall-search/api'
    const STYLE_ATTR = 'data-dsh-recall-styles'
    const PAGE_SIZE = 20
    const GROUP_PAGE_SIZE = 20
    const DEBOUNCE_MS = 120
    const QUOTE_MAX_CHARS = 8000
    const QUOTE_MAX_BYTES = 32768
    const UNBOUND_VALUE = '__recall_unbound__'
    const ALL_VALUE = '__recall_all__'
    const narrowScreen = () => window.matchMedia?.('(max-width: 760px)').matches
    const EMPTY_FACETS = { workspaces: [], nextOffset: null }
    const EMPTY_SEARCH_META = {
      searchId: null, generation: null, payload: null, coverage: 'none',
      loaded: 0, hasMore: false, nextOffset: null, candidateCapped: false, elapsedMs: 0,
    }

    const h = React.createElement

    // ---- locale & copy -----------------------------------------------------

    const DICT = {
      zh: {
        title: 'DSH Recall Search',
        launcherLabel: 'Recall 搜索',
        projectFeedback: '反馈问题',
        storageHelp: '设置一个私有索引目录',
        launcherShort: 'Recall',
        shortcutOpen: '打开 Recall 搜索',
        searchPlaceholder: '搜索历史会话标题、消息正文或附件名…',
        searchMode: '匹配模式',
        searchAria: '搜索历史会话',
        close: '关闭',
        clearQuery: '清空输入',
        modeSmart: '智能',
        modeExact: '精确',
        modeFuzzy: '模糊',
        modeSmartHint: '精确与短语优先，再按全词、部分词与容错排序',
        modeExactHint: '严格大小写敏感，保留符号与空格的原文连续子串',
        modeFuzzyHint: '容许拼写错字、换位与词级近似',
        filterToggle: '筛选',
        filterField: '搜索位置',
        filterFieldAll: '全部',
        filterFieldTitle: '会话标题',
        filterFieldText: '消息正文',
        filterFieldAttachment: '附件名',
        filterRole: '发言人',
        filterTime: '时间',
        filterTitleHint: '会话标题不区分发言人',
        filterAllWorkspaces: '全部工作区',
        filterWorkspace: '工作区',
        filterMoreWorkspaces: '加载更多工作区',
        filterRetryWorkspaces: '重新加载工作区',
        filterSelectedWorkspace: '已选工作区',
        filterCurrentWorkspace: '仅当前工作区',
        filterUnbound: '未绑定工作区',
        filterAllRoles: '全部角色',
        filterRoleUser: '我',
        filterRoleAssistant: 'AI',
        filterTimeAll: '全部时间',
        filterTime7d: '近 7 天',
        filterTime30d: '近 30 天',
        filterTime365d: '近一年',
        filterTimeCustom: '自定义日期',
        filterSince: '开始日期',
        filterUntil: '截止日期',
        filterLocalDays: '按本地时间，含首尾两天，可只填一项',
        filterDateEmpty: '请选择开始日期或截止日期。',
        filterDateInvalid: '请填写有效的日期。',
        filterDateOrder: '截止日期不能早于开始日期。',
        filterFrom: '从 {date} 起',
        filterThrough: '截至 {date}',
        filterReset: '清空筛选',
        scopeAll: '全部授权工作区',
        scopeUnbound: '未绑定工作区',
        roleUser: '我',
        roleAssistant: 'AI',
        roleTitle: '标题',
        untitled: '未命名会话',
        matchExact: '精确',
        matchPhrase: '短语',
        matchAllTerms: '全词',
        matchPartial: '部分词',
        matchFuzzy: '模糊',
        sourceTitle: '标题命中',
        sourceBoth: '标题 + 正文',
        sourceTitleAttachment: '标题 + 附件名',
        sourceAttachment: '附件名',
        liveActive: '已加载',
        oneHit: '1 条命中',
        hitsCount: '{n} 条命中',
        expandMore: '展开其余 {n} 条命中',
        expandMoreNext: '继续展开（已显示 {loaded}/{total}）',
        expanding: '展开中…',
        loadMoreGroups: '加载更多会话（已加载 {loaded} 组）',
        loadingMore: '加载中…',
        oneLoaded: '已加载 1 组',
        loadedSummary: '已加载 {loaded} 组',
        hasMoreTag: '还有更多',
        candidateCapped: '候选已达上限',
        coverageComplete: '完整',
        coveragePartial: '部分覆盖',
        coverageNone: "尚未建立",
        stateBuilding: '索引构建中 {done}/{total}',
        stateCancelling: '正在取消构建…',
        stateClearing: '正在清除索引…',
        statePaused: '索引已暂停',
        stateDegraded: '索引受损或不可用',
        stateUnbuilt: '尚未建立索引',
        stateUnavailable: '会话服务不可用',
        stateReady: '已覆盖 {sessions} 会话 / {messages} 消息',
        indexManage: '索引与隐私',
        indexPrivacyNote: "索引和搜索都在运行 DSH 的机器上完成。",
        indexStatsLabel: '索引状态',
        indexCoverageLabel: '覆盖范围',
        indexSizeLabel: '索引体积',
        indexLocationLabel: '存储位置',
        indexLastBuildLabel: '最后构建',
        indexNeverBuilt: '尚未建立',
        indexSyncNow: '增量同步',
        indexRebuildFull: '全量重建',
        indexCancel: '取消构建',
        indexPause: '暂停同步',
        indexClear: '清除索引',
        indexClearConfirm: '确认清除',
        indexClearCancel: '取消',
        indexClearHint: "清除后会暂停同步。你的会话仍在 DSH 里。",
        emptyIdleTitle: "搜一句你还记得的话",
        emptyIdleBody: "试试会话标题、消息里的一句话，或一个附件名。",
        emptyUnbuiltTitle: "第一次搜索前，先建立索引",
        emptyUnbuiltBody: "点下方按钮，把旧会话加入搜索。",
        emptyPausedTitle: '索引已暂停',
        emptyPausedBody: '已清除或暂停派生索引。点击“建立索引”恢复同步后再检索。',
        emptyDegradedTitle: "搜索索引需要重建",
        emptyDegradedBody: "点「全量重建」，从原来的会话重新生成索引。",
        emptyUnavailableTitle: "暂时无法搜索",
        emptyUnavailableBody: "打开「索引与隐私」查看状态。",
        emptyNoMatchTitle: '没有找到匹配内容',
        emptyNoMatchBody: '可以切换到「模糊」模式、放宽筛选条件，或更换关键词重试。',
        searching: '正在检索…',
        previewIdleTitle: "在这里看原文",
        previewIdleBody: "点左边的结果，就能一起看到前后几条消息。",
        previewIdleSub: "只需要一句？拖选那句话，再点「引用所选片段」。",
        previewLoading: "正在打开原文…",
        previewBack: '返回结果',
        previewLiveBadge: "原文",
        previewShadowed: '已压缩历史版本',
        previewLogOnly: '仅日志保留',
        previewTitleOnly: '此命中仅匹配会话标题，无对应正文片段可引用。',
        previewBefore: "前文",
        previewAfter: "后文",
        previewContextCapped: '上下文窗口已达上限',
        previewAttachments: '附件名',
        previewAttachmentsCapped: '（部分已省略）',
        previewTextTruncated: "这里只显示长消息的一部分。拖选你想引用的原文。",
        previewSelectHint: '拖选要引用的句子。',
        previewSelectedBadge: '已选片段：{chars} 字符 / {bytes} B',
        previewExcerptBadge: '当前片段：{chars} 字符',
        previewFullBadge: '整条消息：{chars} 字符 / {bytes} B',
        previewClearSelection: '取消选区',
        previewOverLimit: '引用最多 8,000 字符或 32 KiB。拖选需要的部分即可。',
        targetPrefix: '引用目标：',
        targetNone: '当前无活动对话草稿（仍可复制原文或打开会话）',
        targetIsSource: '请切换到另一会话再引用。',
        targetChanged: '目标会话已切换，为防止误插已禁用引用，请关闭后重新打开确认目标。',
        actionQuote: '引用到当前草稿',
        actionQuoteSelection: '引用所选片段',
        actionQuoting: '校验并插入中…',
        actionCopy: '复制原文',
        actionOpenSession: '打开会话',
        actionOpenHint: 'DSH 当前版本仅支持打开该会话，不支持自动滚动到指定消息。',
        noticeQuoted: '已插入到「{target}」草稿（未发送，可一次撤销）。',
        noticeCopied: '已复制经现场校验的原文到剪贴板。',
        noticeCopyUnavailable: '剪贴板不可用，请手动选中复制。',
        noticeSourceChanged: '源消息已发生变化，已中止插入并刷新最新预览，请确认后再引用。',
        noticeTargetUnavailable: '当前活动会话输入区不可用（未绑定工作区或尚未就绪），已中止引用。',
        noticeTargetBusy: '当前会话输入区正在发送或已锁定，已中止引用。',
        noticeTargetRefused: '输入区未接受引用插入，原有草稿未受影响。',
        noticeOpenUnavailable: '当前壳未开放会话跳转能力。',
        noticeBuildStarted: '已启动索引构建，进度会实时刷新。',
        noticeCancelSent: '已请求取消当前索引任务。',
        noticePaused: '已暂停索引同步。',
        noticeCleared: '已清除派生索引并暂停同步，原始会话未受影响。',
        noticeStaleRefreshed: '索引代次已更新，已自动重新检索。',
        footerKeys: '↑↓ 选择 · Enter 预览 · Esc 关闭',
        footerPrivacy: "本机索引",
        today: '今天',
        err: {
          'recall/invalid-json': '请求格式无效。',
          'recall/invalid-argument': '查询或筛选参数不合法（注意查询不超过 256 字符 / 16 词）。',
          'recall/unauthenticated': '会话认证已失效，请刷新页面重新登录。',
          'recall/forbidden': '当前身份无权访问该历史范围。',
          'recall/endpoint-not-found': '服务端未注册该接口，请确认插件版本一致。',
          'recall/not-found': '目标结果已不在当前快照中，请重新检索。',
          'recall/source-gone': '该会话或消息已被删除、归档或无权访问。',
          'recall/method-not-allowed': '请求方法不被允许。',
          'recall/length-required': '传输缺少请求长度声明。',
          'recall/payload-too-large': '请求体积超出限制。',
          'recall/unsupported-media-type': '不支持的请求内容类型。',
          'recall/stale-result': '搜索快照或索引代次已过期，请重新检索。',
          'recall/stale-build': '构建任务已变更或结束。',
          'recall/index-busy': '已有索引任务正在运行或清理中，请稍候。',
          'recall/preview-required': '请先预览校验原文后再执行引用。',
          'recall/bad-range': '选区坐标无效或切分了字符边界，请重新选择。',
          'recall/no-text': '该消息没有可引用的非空文本。',
          'recall/quote-too-large': '引用内容超出上限（8,000 字符 / 32 KiB），请缩小选区。',
          'recall/rate-limited': '操作过于频繁，请稍后再试。',
          'recall/cancelled': '请求已取消。',
          'recall/timeout': '检索超时，请缩小范围或简化关键词。',
          'recall/index-unavailable': '索引服务当前不可用。',
          'recall/index-degraded': '索引文件受损，请在「索引与隐私」中执行全量重建。',
          'recall/storage-unsafe': '这个目录不能用来保存私有索引。',
          'recall/source-unavailable': '无法从宿主读取该会话原文。',
          'recall/clear-failed': '清除索引失败，请检查文件占用后重试。',
          'recall/internal': '服务内部错误，请稍后重试。',
          'transport/offline': '无法连接到 DSH Host，请检查服务是否运行。',
        },
      },
      en: {
        title: 'DSH Recall Search',
        launcherLabel: 'Recall Search',
        projectFeedback: 'Report an issue',
        storageHelp: 'Choose a private index folder',
        launcherShort: 'Recall',
        shortcutOpen: 'Open Recall Search',
        searchPlaceholder: 'Search session titles, message text, or attachment names…',
        searchMode: 'Search mode',
        searchAria: 'Search session history',
        close: 'Close',
        clearQuery: 'Clear query',
        modeSmart: 'Smart',
        modeExact: 'Exact',
        modeFuzzy: 'Fuzzy',
        modeSmartHint: 'Exact & phrase hits first, then all-terms, partial, and typo-tolerant matches',
        modeExactHint: 'Case-sensitive verbatim substring preserving symbols and spaces',
        modeFuzzyHint: 'Allows typos, transpositions, and word-level fuzzy matches',
        filterToggle: 'Filters',
        filterField: 'Search in',
        filterFieldAll: 'All fields',
        filterFieldTitle: 'Session titles',
        filterFieldText: 'Message text',
        filterFieldAttachment: 'Attachment names',
        filterRole: 'Speaker',
        filterTime: 'Time',
        filterTitleHint: 'Speaker filters do not apply to titles',
        filterAllWorkspaces: 'All workspaces',
        filterWorkspace: 'Workspace',
        filterMoreWorkspaces: 'Load more workspaces',
        filterRetryWorkspaces: 'Reload workspaces',
        filterSelectedWorkspace: 'Selected workspace',
        filterCurrentWorkspace: 'Current workspace',
        filterUnbound: 'Unbound sessions',
        filterAllRoles: 'All roles',
        filterRoleUser: 'You',
        filterRoleAssistant: 'AI',
        filterTimeAll: 'Any time',
        filterTime7d: 'Past 7 days',
        filterTime30d: 'Past 30 days',
        filterTime365d: 'Past year',
        filterTimeCustom: 'Custom dates',
        filterSince: 'From',
        filterUntil: 'Through',
        filterLocalDays: 'Local dates, inclusive. Either date can be left blank.',
        filterDateEmpty: 'Choose a start or end date.',
        filterDateInvalid: 'Enter a valid date.',
        filterDateOrder: 'The end date cannot be earlier than the start date.',
        filterFrom: 'From {date}',
        filterThrough: 'Through {date}',
        filterReset: 'Reset',
        scopeAll: 'All authorized workspaces',
        scopeUnbound: 'Unbound',
        roleUser: 'You',
        roleAssistant: 'AI',
        roleTitle: 'Title',
        untitled: 'Untitled session',
        matchExact: 'Exact',
        matchPhrase: 'Phrase',
        matchAllTerms: 'All terms',
        matchPartial: 'Partial',
        matchFuzzy: 'Fuzzy',
        sourceTitle: 'Title hit',
        sourceBoth: 'Title + Content',
        sourceTitleAttachment: 'Title + Attachment',
        sourceAttachment: 'Attachment',
        liveActive: 'Loaded',
        oneHit: '1 hit',
        hitsCount: '{n} hits',
        expandMore: 'Show {n} more hits',
        expandMoreNext: 'Load more hits ({loaded}/{total})',
        expanding: 'Loading…',
        loadMoreGroups: 'Load more sessions ({loaded} loaded)',
        loadingMore: 'Loading…',
        oneLoaded: '1 session loaded',
        loadedSummary: '{loaded} sessions loaded',
        hasMoreTag: 'more available',
        candidateCapped: 'candidate cap reached',
        coverageComplete: 'Complete',
        coveragePartial: 'partial coverage',
        coverageNone: "Not indexed",
        stateBuilding: 'Indexing {done}/{total}',
        stateCancelling: 'Cancelling build…',
        stateClearing: 'Clearing index…',
        statePaused: 'Index paused',
        stateDegraded: 'Index degraded',
        stateUnbuilt: 'Index not built',
        stateUnavailable: 'Session query unavailable',
        stateReady: '{sessions} sessions / {messages} messages',
        indexManage: 'Index & Privacy',
        indexPrivacyNote: "DSH stores and searches the index on this machine.",
        indexStatsLabel: 'Status',
        indexCoverageLabel: 'Coverage',
        indexSizeLabel: 'Size',
        indexLocationLabel: 'Location',
        indexLastBuildLabel: 'Last built',
        indexNeverBuilt: 'Never',
        indexSyncNow: 'Incremental sync',
        indexRebuildFull: 'Full rebuild',
        indexCancel: 'Cancel build',
        indexPause: 'Pause sync',
        indexClear: 'Clear index',
        indexClearConfirm: 'Confirm clear',
        indexClearCancel: 'Cancel',
        indexClearHint: "Clearing removes the index and pauses syncing. Your sessions stay in DSH.",
        emptyIdleTitle: "Search for a phrase you remember",
        emptyIdleBody: "Try a session title, a line from a message, or an attachment name.",
        emptyUnbuiltTitle: "Build your first search index",
        emptyUnbuiltBody: "Build the index to search your earlier conversations.",
        emptyPausedTitle: 'Indexing is paused',
        emptyPausedBody: 'Derived indexing is paused. Start a build to resume searching.',
        emptyDegradedTitle: "Rebuild the search index",
        emptyDegradedBody: "Choose Full rebuild to index your conversations again.",
        emptyUnavailableTitle: "Search is unavailable",
        emptyUnavailableBody: "Open Index & Privacy to check the index.",
        emptyNoMatchTitle: 'No matching results',
        emptyNoMatchBody: 'Try switching to Fuzzy mode, relaxing filters, or adjusting your query.',
        searching: 'Searching…',
        previewIdleTitle: "Read the original here",
        previewIdleBody: "Open a result to see the messages around it.",
        previewIdleSub: "Need one sentence? Highlight it and choose “Quote selection”.",
        previewLoading: "Opening the message…",
        previewBack: 'Back to results',
        previewLiveBadge: "Original",
        previewShadowed: 'Compacted history',
        previewLogOnly: 'Log only',
        previewTitleOnly: 'This hit matched the session title only; no message text to quote.',
        previewBefore: "Before",
        previewAfter: "After",
        previewContextCapped: 'context window capped',
        previewAttachments: 'Attachments',
        previewAttachmentsCapped: '(truncated)',
        previewTextTruncated: "This is part of a long message. Highlight the passage you want to quote.",
        previewSelectHint: 'Highlight the passage you want to quote.',
        previewSelectedBadge: 'Selection: {chars} chars / {bytes} B',
        previewExcerptBadge: 'Visible excerpt: {chars} characters',
        previewFullBadge: 'Full message: {chars} chars / {bytes} B',
        previewClearSelection: 'Clear selection',
        previewOverLimit: 'A quote can contain up to 8,000 characters or 32 KiB. Select a shorter passage.',
        targetPrefix: 'Quote target: ',
        targetNone: 'No active draft composer (you can still copy or open the session)',
        targetIsSource: 'Switch to another conversation to quote.',
        targetChanged: 'Active conversation changed; quoting is paused to prevent mis-insertion. Reopen Recall to confirm target.',
        actionQuote: 'Quote to draft',
        actionQuoteSelection: 'Quote selection',
        actionQuoting: 'Verifying…',
        actionCopy: 'Copy text',
        actionOpenSession: 'Open session',
        actionOpenHint: 'Opens the conversation; this DSH version does not expose message-level scroll anchors.',
        noticeQuoted: 'Inserted into "{target}" draft (not sent; undoable).',
        noticeCopied: 'Copied live-verified text to clipboard.',
        noticeCopyUnavailable: 'Clipboard unavailable; select and copy manually.',
        noticeSourceChanged: 'Source message changed; aborted quote and refreshed preview. Review before quoting again.',
        noticeTargetUnavailable: 'Active composer is unavailable (unbound workspace or not ready). Quote aborted.',
        noticeTargetBusy: 'Active composer is busy or locked. Quote aborted.',
        noticeTargetRefused: 'Composer declined the quote; existing draft is untouched.',
        noticeOpenUnavailable: 'This shell does not expose session navigation.',
        noticeBuildStarted: 'Index build started.',
        noticeCancelSent: 'Cancel requested.',
        noticePaused: 'Indexing paused.',
        noticeCleared: 'Derived index cleared and paused; original sessions untouched.',
        noticeStaleRefreshed: 'Index generation changed; refreshed results automatically.',
        footerKeys: '↑↓ Select · Enter Preview · Esc Close',
        footerPrivacy: "Local index",
        today: 'Today',
        err: {
          'recall/invalid-json': 'Invalid request payload.',
          'recall/invalid-argument': 'Invalid query or filter (max 256 chars / 16 terms).',
          'recall/unauthenticated': 'Session authentication expired; refresh and sign in again.',
          'recall/forbidden': 'Not authorized to access this history scope.',
          'recall/endpoint-not-found': 'Endpoint not found; check plugin version.',
          'recall/not-found': 'Result is no longer in this search snapshot.',
          'recall/source-gone': 'Session or message was deleted, archived, or is no longer accessible.',
          'recall/method-not-allowed': 'HTTP method not allowed.',
          'recall/length-required': 'Content-Length header required.',
          'recall/payload-too-large': 'Request payload too large.',
          'recall/unsupported-media-type': 'Unsupported content type.',
          'recall/stale-result': 'Search snapshot expired; please re-run search.',
          'recall/stale-build': 'Build job already changed or ended.',
          'recall/index-busy': 'An index build or clear is already running.',
          'recall/preview-required': 'Preview the live message before quoting.',
          'recall/bad-range': 'Invalid selection range; re-select text.',
          'recall/no-text': 'No non-empty text available to quote.',
          'recall/quote-too-large': 'Passage exceeds 8,000 chars / 32 KiB limit; narrow your selection.',
          'recall/rate-limited': 'Too many requests; retry shortly.',
          'recall/cancelled': 'Request cancelled.',
          'recall/timeout': 'Search timed out; narrow filters or query.',
          'recall/index-unavailable': 'Index service unavailable.',
          'recall/index-degraded': 'Derived index is degraded; run a full rebuild.',
          'recall/storage-unsafe': 'This folder cannot store a private search index.',
          'recall/source-unavailable': 'Could not read authoritative session source.',
          'recall/clear-failed': 'Failed to clear index; retry after closing locks.',
          'recall/internal': 'Internal host error.',
          'transport/offline': 'Cannot reach DSH Host.',
        },
      },
    }

    function detectLang(localeService) {
      const active = localeService?.getSnapshot?.()?.active ?? localeService?.getLocale?.()?.active
      if (typeof active === 'string') return active.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      if (typeof document !== 'undefined' && document.documentElement?.lang) {
        return document.documentElement.lang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      }
      if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
        return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      }
      return 'zh'
    }

    function fmt(template, vars) {
      if (!vars) return template
      return String(template).replace(/\{(\w+)\}/gu, (m, k) => (k in vars ? String(vars[k]) : m))
    }

    function isMacPlatform() {
      if (typeof navigator === 'undefined') return false
      return /mac|iphone|ipad/iu.test(navigator.platform || navigator.userAgent || '')
    }

    function shortcutLabel() {
      return isMacPlatform() ? '⌘⌥⇧F' : 'Ctrl+Alt+Shift+F'
    }

    // ---- services & host transport -----------------------------------------

    const services = {
      sessions: undefined,
      layout: undefined,
      uiWorkspace: undefined,
      connection: undefined,
      locale: undefined,
    }

    function getService(ctx, key) {
      if (services[key] !== undefined) return services[key]
      try {
        return ctx?.get?.(key) ?? ctx?.[key]
      } catch {
        return undefined
      }
    }

    let reqCounter = 0
    function nextRequestId() {
      reqCounter = (reqCounter + 1) % 1000000
      return `rc_${reqCounter}_${Date.now().toString(36)}`
    }

    function cleanPayload(obj) {
      const out = {}
      if (!obj || typeof obj !== 'object') return out
      for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) out[k] = v
      }
      return out
    }

    function mapHttpStatus(status) {
      if (status === 401) return 'recall/unauthenticated'
      if (status === 403) return 'recall/forbidden'
      if (status === 404) return 'recall/endpoint-not-found'
      if (status === 405) return 'recall/method-not-allowed'
      if (status === 409) return 'recall/stale-result'
      if (status === 411) return 'recall/length-required'
      if (status === 413) return 'recall/payload-too-large'
      if (status === 415) return 'recall/unsupported-media-type'
      if (status === 422) return 'recall/invalid-argument'
      if (status === 429) return 'recall/rate-limited'
      if (status === 503) return 'recall/index-unavailable'
      if (status === 504) return 'recall/timeout'
      return 'recall/internal'
    }

    async function callHost(ctx, endpoint, payload = {}, signal) {
      const body = cleanPayload({ ...payload, requestId: nextRequestId() })
      const rpc = getService(ctx, 'connection')?.rpc
      // The local Desktop proxy sends requests without Content-Length.
      // Use the bounded HTTP endpoint before sending any request on that carrier.
      const localDesktopProxy = window.location.protocol === 'dsh-app:' && typeof rpc?.open !== 'function'
      if (!localDesktopProxy && typeof rpc?.call === 'function') {
        try {
          const result = await rpc.call(CHANNEL, endpoint, body, signal)
          if (result && result.ok === true) {
            return { ok: true, value: result.value ?? {} }
          }
          const code = typeof result?.error?.code === 'string' ? result.error.code : 'recall/internal'
          return { ok: false, code, details: result?.error?.details ?? {} }
        } catch (error) {
          if (signal?.aborted || error?.name === 'AbortError') {
            return { ok: false, code: 'recall/cancelled', details: {} }
          }
          return { ok: false, code: 'transport/offline', details: {} }
        }
      }

      try {
        const response = await fetch(`${API_PREFIX}/${endpoint}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          signal,
        })
        let parsed = null
        try {
          parsed = await response.json()
        } catch {
          parsed = null
        }
        if (parsed && parsed.ok === true) {
          return { ok: true, value: parsed.value ?? {} }
        }
        if (parsed && parsed.ok === false && typeof parsed.error?.code === 'string') {
          return { ok: false, code: parsed.error.code, details: parsed.error.details ?? {} }
        }
        return { ok: false, code: mapHttpStatus(response.status), details: {} }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
          return { ok: false, code: 'recall/cancelled', details: {} }
        }
        return { ok: false, code: 'transport/offline', details: {} }
      }
    }

    // ---- active main-view session helpers ----------------------------------

    function getActiveMainSession(ctx) {
      if (getService(ctx, 'layout')?.panelInfo?.getSnapshot?.()?.activePanelId !== null) return null
      const sessions = getService(ctx, 'sessions')
      const list = sessions?.list?.getSnapshot?.()
      if (!list || !list.byId) return null
      const activeRows = Object.values(list.byId).filter((row) => (row?.retainedBy?.mainView ?? 0) > 0)
      const [active] = activeRows
      if (activeRows.length !== 1 || typeof active.id !== 'string') return null
      return {
        sessionId: active.id,
        title: (typeof active.displayTitle === 'string' && active.displayTitle.trim())
          ? active.displayTitle.trim()
          : (typeof active.title === 'string' && active.title.trim())
            ? active.title.trim()
            : null,
        cwd: typeof active.cwd === 'string' && active.cwd.length > 0 ? active.cwd : null,
      }
    }

    function getComposer(ctx, sessionId) {
      try {
        const scope = getService(ctx, 'sessions')?.scope?.(sessionId)
        const conversation = scope?.get?.('conversation')
        const input = conversation?.input?.for?.(scope)
        if (typeof input?.insertQuote !== 'function') return null
        return { scope, input, block: conversation.blocks?.storeFor?.(sessionId) }
      } catch {
        return null
      }
    }

    function captureInsertion(input) {
      // In alpha.2, the resolved shell also implements the public InputActions face.
      return input?.actions?.captureInsertion?.() ?? null
    }

    function sameInsertion(a, b) {
      return a && b && a.start === b.start && a.end === b.end && a.draftRev === b.draftRev
    }

    // ---- pure text & formatting helpers ------------------------------------

    function shortPath(cwd, unboundLabel) {
      if (typeof cwd !== 'string' || cwd === '') return unboundLabel
      const parts = cwd.split(/[\\/]+/u).filter(Boolean)
      return parts.length > 0 ? parts[parts.length - 1] : cwd
    }

    function formatDate(ms, lang, todayLabel) {
      if (!Number.isFinite(ms) || ms <= 0) return ''
      const date = new Date(ms)
      const now = new Date()
      const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      if (date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate()) {
        return `${todayLabel} ${hm}`
      }
      if (date.getFullYear() === now.getFullYear()) {
        if (lang === 'zh') return `${date.getMonth() + 1}月${date.getDate()}日`
        return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      }
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }

    // Inputs are local calendar dates. A day may span 23 or 25 hours.
    function localDateRange(from, through) {
      const boundary = (value, end) => {
        if (value === '') return undefined
        if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value < '1970-01-01') return NaN
        const [year, month, day] = value.split('-').map(Number)
        const date = new Date(year, month - 1, day)
        if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return NaN
        return end ? new Date(year, month - 1, day + 1).getTime() - 1 : Math.max(0, date.getTime())
      }
      const since = boundary(from, false)
      const until = boundary(through, true)
      if (Number.isNaN(since) || Number.isNaN(until)) return { error: 'filterDateInvalid' }
      if (since === undefined && until === undefined) return { error: 'filterDateEmpty' }
      if (since !== undefined && until !== undefined && since > until) return { error: 'filterDateOrder' }
      return { since, until }
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return '—'
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
    }

    function utf8ByteLength(text) {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length
      return unescape(encodeURIComponent(text)).length
    }

    function unicodeScalarCount(text) {
      let n = 0
      for (const _ch of text) n += 1
      return n
    }

    function isLowSurrogate(code) {
      return code >= 0xdc00 && code <= 0xdfff
    }

    function isHighSurrogate(code) {
      return code >= 0xd800 && code <= 0xdbff
    }

    function snapUtf16Start(text, offset) {
      let i = Math.max(0, Math.min(text.length, offset))
      if (i > 0 && i < text.length && isLowSurrogate(text.charCodeAt(i)) && isHighSurrogate(text.charCodeAt(i - 1))) {
        i -= 1
      }
      return i
    }

    function snapUtf16End(text, offset) {
      let i = Math.max(0, Math.min(text.length, offset))
      if (i > 0 && i < text.length && isLowSurrogate(text.charCodeAt(i)) && isHighSurrogate(text.charCodeAt(i - 1))) {
        i += 1
      }
      return i
    }

    /**
     * Render text strictly as plain React text nodes + <mark> elements using
     * Host-supplied 0-based UTF-16 half-open ranges. Zero raw HTML.
     */
    function renderHighlightedText(text, ranges) {
      if (typeof text !== 'string' || text.length === 0) return ''
      if (!Array.isArray(ranges) || ranges.length === 0) return text
      const safe = ranges
        .filter((r) => r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.end > r.start)
        .map((r) => ({
          start: snapUtf16Start(text, r.start),
          end: snapUtf16End(text, r.end),
        }))
        .filter((r) => r.end > r.start)
        .sort((a, b) => a.start - b.start)
      if (safe.length === 0) return text
      const parts = []
      let cursor = 0
      for (let i = 0; i < safe.length; i += 1) {
        const start = Math.max(cursor, safe[i].start)
        const end = Math.max(start, safe[i].end)
        if (start > cursor) parts.push(text.slice(cursor, start))
        if (end > start) {
          parts.push(h('mark', { key: `m-${i}-${start}`, className: 'dsh-rc-mark' }, text.slice(start, end)))
        }
        cursor = end
      }
      if (cursor < text.length) parts.push(text.slice(cursor))
      return parts
    }

    // Never apply old snippet coordinates to a changed live message or filename.
    function previewRanges(hit, text, start = 0) {
      const offset = hit.snippetStart - start
      if (!hit.snippet || !Array.isArray(hit.ranges) || !Number.isInteger(offset) || offset < 0
        || !text.startsWith(hit.snippet, offset)) return []
      return hit.ranges.map(range => ({ start: offset + range.start, end: offset + range.end }))
    }

    function measureDomSelectionOffsets(containerEl, rawText) {
      if (!containerEl || typeof window === 'undefined') return null
      const sel = window.getSelection?.()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
      const range = sel.getRangeAt(0)
      if (!range.intersectsNode(containerEl)) return null
      const prefix = containerEl.ownerDocument.createRange()
      prefix.selectNodeContents(containerEl)
      const measure = (node, offset, fallback) => {
        if (!containerEl.contains(node)) return fallback
        prefix.setEnd(node, offset)
        return prefix.toString().length
      }
      const s = snapUtf16Start(rawText, measure(range.startContainer, range.startOffset, 0))
      const e = snapUtf16End(rawText, measure(range.endContainer, range.endOffset, rawText.length))
      if (e <= s) return null
      const slice = rawText.slice(s, e)
      if (slice.trim() === '') return null
      return { start: s, end: e, text: slice }
    }

    // ---- monochrome SVG icons (1.5px stroke, restrained) -------------------

    function Icon({ name, size = 15, className = '' }) {
      const common = {
        width: size,
        height: size,
        viewBox: '0 0 20 20',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        className: `dsh-rc-icon ${className}`.trim(),
      }
      switch (name) {
        case 'search':
          return h('svg', common, h('circle', { cx: 9, cy: 9, r: 5.5 }), h('path', { d: 'M13.3 13.3L17 17' }))
        case 'filter':
          return h('svg', common, h('path', { d: 'M3 5h14M5.5 10h9M8 15h4' }))
        case 'close':
          return h('svg', common, h('path', { d: 'M5.5 5.5l9 9M14.5 5.5l-9 9' }))
        case 'shield':
          return h('svg', common, h('path', { d: 'M10 2.8l5.8 2.2v4.6c0 3.7-2.4 6.5-5.8 7.8-3.4-1.3-5.8-4.1-5.8-7.8V5L10 2.8z' }), h('path', { d: 'M7.6 10.1l1.7 1.7 3.3-3.5' }))
        case 'chat':
          return h('svg', common, h('path', { d: 'M10 3.5c-3.9 0-7 2.7-7 6 0 1.4.6 2.7 1.5 3.7L3.6 16.5l3.5-.9c.9.3 1.9.4 2.9.4 3.9 0 7-2.7 7-6s-3.1-6.5-7-6.5z' }))
        case 'quote':
          return h('svg', common, h('path', { d: 'M4.5 6.5h4v4.2c0 1.6-1 2.8-2.6 3.3M11.5 6.5h4v4.2c0 1.6-1 2.8-2.6 3.3' }))
        case 'copy':
          return h('svg', common, h('rect', { x: 7, y: 7, width: 9, height: 9, rx: 1.8 }), h('path', { d: 'M5 13H4.5A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5V5' }))
        case 'open':
          return h('svg', common, h('path', { d: 'M11 4h5v5M16 4l-6.5 6.5M14 11.5v3a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 4 14.5v-7A1.5 1.5 0 0 1 5.5 6h3' }))
        case 'return':
          return h('svg', common, h('path', { d: 'M15 5v4a2 2 0 0 1-2 2H5.5M8.5 8l-3 3 3 3' }))
        case 'database':
          return h('svg', common, h('ellipse', { cx: 10, cy: 5.2, rx: 5.5, ry: 2.2 }), h('path', { d: 'M4.5 5.2v9.6c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2V5.2M4.5 10c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2' }))
        case 'back':
          return h('svg', common, h('path', { d: 'M12.5 4.5L7 10l5.5 5.5' }))
        default:
          return null
      }
    }

    // ---- scoped minimalist Blueprint CSS (light + dark + responsive) -------

    const STYLES = `
      .dsh-rc-backdrop, .dsh-rc-settings {
        --rc-bg: var(--dsw-alias-bg-base, #ffffff);
        --rc-surface: var(--dsw-specific-sidebar-fill, #f7f9fc);
        --rc-surface-2: var(--dsw-static-neutral-bluish-75, #f0f3f8);
        --rc-ink: var(--dsw-alias-label-primary, #142345);
        --rc-ink-2: var(--dsw-alias-label-secondary, #4b5874);
        --rc-ink-3: var(--dsw-alias-label-tertiary, #74809a);
        --rc-border: var(--dsw-alias-border-l2, rgba(20, 35, 69, 0.12));
        --rc-border-strong: var(--dsw-alias-border-l3, rgba(20, 35, 69, 0.18));
        --rc-accent: #183fb9;
        --rc-accent-hover: #14339a;
        --rc-accent-soft: rgba(24, 63, 185, 0.075);
        --rc-accent-border: rgba(24, 63, 185, 0.42);
        --rc-mark-bg: rgba(24, 63, 185, 0.14);
        --rc-on-accent: #ffffff;
        --rc-ok: #15803d;
        --rc-warn: #b45309;
        --rc-err: var(--dsw-alias-state-error-primary, #c82333);
        --rc-err-soft: rgba(200, 35, 51, 0.08);
        --rc-shadow: 0 22px 60px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.06);

      }

      .dsh-rc-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2050;
        background: var(--dsw-alias-bg-mask-1, rgba(15, 23, 42, 0.28));
        backdrop-filter: blur(2px);
        display: flex;
        align-items: flex-start;
        justify-content: center;
        padding: 7.5vh 16px 6vh;
        box-sizing: border-box;
      }

      body[data-ds-dark-theme] :is(.dsh-rc-backdrop, .dsh-rc-settings) {
        --rc-bg: var(--dsw-alias-bg-base, #151517);
        --rc-surface: var(--dsw-alias-bg-layer-1, #202124);
        --rc-surface-2: var(--dsw-alias-bg-layer-2, #2a2c30);
        --rc-ink: var(--dsw-alias-label-primary, #f4f6fa);
        --rc-ink-2: var(--dsw-alias-label-secondary, #b9c1cf);
        --rc-ink-3: var(--dsw-alias-label-tertiary, #8892a4);
        --rc-border: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
        --rc-border-strong: var(--dsw-alias-border-l3, rgba(255, 255, 255, 0.18));
        --rc-accent: #5b8ff9;
        --rc-accent-hover: #7aaaff;
        --rc-accent-soft: rgba(122, 170, 255, 0.13);
        --rc-accent-border: rgba(122, 170, 255, 0.45);
        --rc-mark-bg: rgba(122, 170, 255, 0.24);
        --rc-on-accent: #ffffff;
        --rc-ok: #4ade80;
        --rc-warn: #fbbf24;
        --rc-err: var(--dsw-alias-state-error-primary, #f87171);
        --rc-err-soft: rgba(248, 113, 113, 0.14);
        --rc-shadow: 0 26px 70px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.06);
      }

      .dsh-rc-panel {
        position: relative;
        width: min(900px, 94vw);
        max-height: 82vh;
        min-height: min(440px, 82vh);
        display: flex;
        flex-direction: column;
        overflow-x: hidden;
        overflow-y: auto;
        overscroll-behavior: contain;
        background: var(--rc-bg);
        color: var(--rc-ink);
        border: 1px solid var(--rc-border-strong);
        border-radius: 14px;
        box-shadow: var(--rc-shadow);
        font: 13.5px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-variant-numeric: tabular-nums;
      }

      .dsh-rc-panel *, .dsh-rc-panel *::before, .dsh-rc-panel *::after {
        box-sizing: border-box;
      }

      .dsh-rc-icon {
        flex-shrink: 0;
        display: inline-block;
      }

      .dsh-rc-header {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 13px 18px 8px;
        flex-shrink: 0;
      }

      .dsh-rc-brand {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 15px;
        font-weight: 650;
        letter-spacing: -0.01em;
        color: var(--rc-ink);
      }

      .dsh-rc-brand-icon {
        color: var(--rc-accent);
      }

      .dsh-rc-spacer { flex: 1; min-width: 8px; }

      .dsh-rc-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--rc-border);
        background: transparent;
        color: var(--rc-ink-2);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background 110ms ease, border-color 110ms ease, color 110ms ease;
        white-space: nowrap;
      }

      .dsh-rc-btn:hover:not(:disabled) {
        background: var(--rc-surface-2);
        border-color: var(--rc-border-strong);
        color: var(--rc-ink);
      }

      .dsh-rc-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }

      .dsh-rc-btn:focus-visible,
      .dsh-rc-pill:focus-visible,
      .dsh-rc-group:focus-visible,
      .dsh-rc-hit-btn:focus-visible,
      .dsh-rc-chip:focus-visible {
        outline: 2px solid var(--rc-accent);
        outline-offset: 1px;
      }

      .dsh-rc-btn-primary {
        border-color: var(--rc-accent);
        background: var(--rc-accent);
        color: var(--rc-on-accent);
      }

      .dsh-rc-btn-primary:hover:not(:disabled) {
        border-color: var(--rc-accent-hover);
        background: var(--rc-accent-hover);
        color: var(--rc-on-accent);
      }

      .dsh-rc-btn-danger {
        border-color: var(--rc-err);
        color: var(--rc-err);
      }

      .dsh-rc-btn-danger:hover:not(:disabled) {
        background: var(--rc-err-soft);
        border-color: var(--rc-err);
        color: var(--rc-err);
      }

      .dsh-rc-kbd {
        height: 26px;
        padding: 0 8px;
        border-radius: 7px;
        border: 1px solid var(--rc-border);
        background: var(--rc-surface);
        color: var(--rc-ink-3);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
      }
      .dsh-rc-kbd:hover {
        color: var(--rc-ink);
        border-color: var(--rc-border-strong);
      }

      .dsh-rc-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--rc-ink-3);
        flex-shrink: 0;
      }
      .dsh-rc-dot-ready { background: var(--rc-ok); }
      .dsh-rc-dot-building { background: var(--rc-accent); }
      .dsh-rc-dot-warn { background: var(--rc-warn); }
      .dsh-rc-dot-err { background: var(--rc-err); }

      .dsh-rc-search-wrap {
        padding: 4px 18px 10px;
        flex-shrink: 0;
      }

      .dsh-rc-input-box {
        display: flex;
        align-items: center;
        gap: 9px;
        height: 42px;
        padding: 0 13px;
        border-radius: 10px;
        background: var(--rc-surface);
        border: 1px solid var(--rc-border-strong);
        transition: border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
      }

      .dsh-rc-input-box:focus-within {
        background: var(--rc-bg);
        border-color: var(--rc-accent);
        box-shadow: 0 0 0 3px var(--rc-accent-soft);
      }

      .dsh-rc-input-icon {
        color: var(--rc-ink-3);
      }

      .dsh-rc-input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        color: var(--rc-ink);
        font: inherit;
        font-size: 14.5px;
      }

      .dsh-rc-input::placeholder {
        color: var(--rc-ink-3);
      }

      .dsh-rc-clear-btn {
        border: none;
        background: transparent;
        color: var(--rc-ink-3);
        width: 24px;
        height: 24px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .dsh-rc-clear-btn:hover {
        background: var(--rc-surface-2);
        color: var(--rc-ink);
      }

      .dsh-rc-controls {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0 18px 10px;
        flex-shrink: 0;
        flex-wrap: wrap;
      }

      .dsh-rc-modes {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }

      .dsh-rc-pill {
        height: 30px;
        padding: 0 12px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: var(--rc-surface);
        color: var(--rc-ink-2);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        transition: all 110ms ease;
      }

      .dsh-rc-pill:hover {
        background: var(--rc-surface-2);
        color: var(--rc-ink);
      }

      .dsh-rc-pill-active {
        background: var(--rc-accent-soft);
        border-color: var(--rc-accent-border);
        color: var(--rc-accent);
        font-weight: 600;
      }

      .dsh-rc-filter-btn {
        position: relative;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--rc-border);
        background: transparent;
        color: var(--rc-ink-2);
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .dsh-rc-filter-btn:hover,
      .dsh-rc-filter-btn-active {
        background: var(--rc-accent-soft);
        border-color: var(--rc-accent-border);
        color: var(--rc-accent);
      }

      .dsh-rc-badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        background: var(--rc-accent-soft);
        color: var(--rc-accent);
      }

      .dsh-rc-filter-drawer {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 18px;
        background: var(--rc-surface);
        border-top: 1px solid var(--rc-border);
        flex-shrink: 0;
        max-height: 35vh;
        overflow-y: auto;
        overscroll-behavior: contain;
      }

      .dsh-rc-filter-row, .dsh-rc-filter-pair {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .dsh-rc-filter-pair { gap: 8px 24px; }

      .dsh-rc-filter-label {
        font-size: 11.5px;
        color: var(--rc-ink-3);
        min-width: 56px;
      }

      .dsh-rc-date {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--rc-ink-2);
      }
      .dsh-rc-workspace {
        width: min(100%, 320px);
        min-width: 0;
      }
      .dsh-rc-date input, .dsh-rc-workspace {
        border: 1px solid var(--rc-border-strong);
        border-radius: 7px;
        padding: 4px 7px;
        font: inherit;
        color: var(--rc-ink);
        background: var(--rc-bg);
      }
      body[data-ds-dark-theme] :is(.dsh-rc-date input, .dsh-rc-workspace) { color-scheme: dark; }
      .dsh-rc-date input[aria-invalid="true"] {
        border-color: var(--rc-err);
      }
      .dsh-rc-filter-drawer :focus-visible {
        outline: 2px solid var(--rc-accent);
        outline-offset: 1px;
      }

      .dsh-rc-chip {
        height: 26px;
        padding: 0 9px;
        border-radius: 7px;
        border: 1px solid var(--rc-border);
        background: var(--rc-bg);
        color: var(--rc-ink-2);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
        max-width: 200px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-rc-chip:hover {
        border-color: var(--rc-border-strong);
        color: var(--rc-ink);
      }
      .dsh-rc-chip-active {
        background: var(--rc-accent-soft);
        border-color: var(--rc-accent-border);
        color: var(--rc-accent);
        font-weight: 600;
      }

      .dsh-rc-status {
        display: flex;
        overflow-wrap: anywhere;
        align-items: center;
        gap: 8px;
        padding: 7px 18px;
        border-top: 1px solid var(--rc-border);
        border-bottom: 1px solid var(--rc-border);
        background: var(--rc-bg);
        color: var(--rc-ink-3);
        font-size: 12px;
        flex-shrink: 0;
        flex-wrap: wrap;
      }

      .dsh-rc-status-right {
        margin-left: auto;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }

      .dsh-rc-tag {
        padding: 1px 6px;
        border-radius: 5px;
        border: 1px solid var(--rc-border);
        background: var(--rc-surface);
        color: var(--rc-ink-2);
        font-size: 11px;
      }
      .dsh-rc-tag-warn {
        border-color: rgba(180, 83, 9, 0.35);
        color: var(--rc-warn);
      }

      .dsh-rc-toast {
        padding: 6px 18px;
        font-size: 12px;
        border-bottom: 1px solid var(--rc-border);
        background: var(--rc-accent-soft);
        color: var(--rc-accent);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-shrink: 0;
      }
      .dsh-rc-toast-error {
        background: var(--rc-err-soft);
        color: var(--rc-err);
      }

      .dsh-rc-body {
        display: flex;
        flex: 1 1 auto;
        min-height: 150px;
        overflow: hidden;
      }

      .dsh-rc-list {
        flex: 1.08;
        min-width: 0;
        overflow-y: auto;
        padding: 8px 10px 14px;
      }

      .dsh-rc-preview {
        flex: 0.92;
        min-width: 310px;
        max-width: 410px;
        border-left: 1px solid var(--rc-border);
        background: var(--rc-surface);
        overflow-y: auto;
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .dsh-rc-preview > * {
        flex-shrink: 0;
      }

      .dsh-rc-group {
        border: 1px solid transparent;
        border-radius: 10px;
        padding: 10px 12px;
        margin-bottom: 4px;
        transition: background 100ms ease, border-color 100ms ease;
      }

      .dsh-rc-group:hover {
        background: var(--rc-surface);
      }

      .dsh-rc-group-active {
        background: var(--rc-accent-soft);
        border-color: var(--rc-accent-border);
      }

      .dsh-rc-group-active:hover {
        background: var(--rc-accent-soft);
      }

      .dsh-rc-group-top {
        display: flex;
        align-items: center;
        gap: 7px;
        margin-bottom: 5px;
      }

      .dsh-rc-group-icon {
        color: var(--rc-ink-3);
      }
      .dsh-rc-group-active .dsh-rc-group-icon {
        color: var(--rc-accent);
      }

      .dsh-rc-group-title {
        flex: 1;
        min-width: 0;
        font-size: 13.5px;
        font-weight: 600;
        color: var(--rc-ink);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .dsh-rc-group-date {
        font-size: 11.5px;
        color: var(--rc-ink-3);
        white-space: nowrap;
      }

      .dsh-rc-hit-list {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .dsh-rc-hit-btn {
        display: flex;
        align-items: flex-start;
        gap: 7px;
        width: 100%;
        text-align: left;
        border: 1px solid transparent;
        border-radius: 7px;
        background: transparent;
        color: var(--rc-ink-2);
        padding: 4px 6px;
        margin: 0 -6px;
        font: inherit;
        font-size: 12.8px;
        line-height: 1.48;
        cursor: pointer;
      }

      .dsh-rc-hit-btn:hover {
        background: rgba(127, 138, 160, 0.08);
        color: var(--rc-ink);
      }

      .dsh-rc-hit-btn-selected {
        background: var(--rc-bg);
        border-color: var(--rc-accent-border);
        color: var(--rc-ink);
      }

      .dsh-rc-hit-role {
        flex-shrink: 0;
        font-size: 11px;
        font-weight: 600;
        color: var(--rc-ink-3);
        background: var(--rc-surface-2);
        border-radius: 4px;
        padding: 1px 5px;
        margin-top: 1px;
      }

      .dsh-rc-hit-snippet {
        flex: 1;
        min-width: 0;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }

      .dsh-rc-mark {
        background: var(--rc-mark-bg);
        color: var(--rc-ink);
        border-radius: 3px;
        padding: 0 2px;
        font-weight: 600;
      }

      .dsh-rc-group-meta {
        display: flex;
        overflow-wrap: anywhere;
        align-items: center;
        gap: 6px;
        margin-top: 6px;
        font-size: 11.5px;
        color: var(--rc-ink-3);
        flex-wrap: wrap;
      }

      .dsh-rc-meta-sep { opacity: 0.45; }

      .dsh-rc-expand-btn {
        margin-left: auto;
        border: none;
        background: transparent;
        color: var(--rc-accent);
        font: inherit;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        padding: 1px 4px;
        border-radius: 4px;
      }
      .dsh-rc-expand-btn:hover {
        background: var(--rc-accent-soft);
      }

      .dsh-rc-empty {
        padding: 36px 22px;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
      }

      .dsh-rc-empty-title {
        font-size: 14px;
        font-weight: 600;
        color: var(--rc-ink);
      }

      .dsh-rc-empty-body {
        font-size: 12.5px;
        color: var(--rc-ink-2);
        line-height: 1.55;
        max-width: 440px;
      }

      .dsh-rc-load-more {
        padding: 10px 4px 2px;
        text-align: center;
      }

      .dsh-rc-preview-head {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .dsh-rc-preview-title {
        font-size: 14px;
        font-weight: 650;
        color: var(--rc-ink);
        word-break: break-word;
      }

      .dsh-rc-preview-meta {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 11.5px;
        color: var(--rc-ink-3);
      }

      .dsh-rc-ctx-block {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .dsh-rc-ctx-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--rc-ink-3);
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }

      .dsh-rc-ctx-item {
        font-size: 12px;
        line-height: 1.5;
        color: var(--rc-ink-2);
        background: var(--rc-bg);
        border: 1px solid var(--rc-border);
        border-radius: 8px;
        padding: 7px 9px;
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 92px;
        overflow-y: auto;
        opacity: 0.85;
      }

      .dsh-rc-preview-text {
        background: var(--rc-bg);
        border: 1px solid var(--rc-border-strong);
        border-radius: 10px;
        padding: 11px 12px;
        font-size: 13px;
        line-height: 1.6;
        color: var(--rc-ink);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 36vh;
        overflow-y: auto;
        user-select: text;
        -webkit-user-select: text;
      }

      .dsh-rc-selection-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        font-size: 11.5px;
        color: var(--rc-ink-2);
      }

      .dsh-rc-target-bar {
        font-size: 11.5px;
        color: var(--rc-ink-2);
        padding: 6px 9px;
        border-radius: 8px;
        background: var(--rc-bg);
        border: 1px solid var(--rc-border);
        word-break: break-word;
      }

      .dsh-rc-target-warn {
        border-color: rgba(180, 83, 9, 0.4);
        color: var(--rc-warn);
      }

      .dsh-rc-actions {
        display: flex;
        align-items: center;
        gap: 7px;
        flex-wrap: wrap;
      }

      .dsh-rc-note {
        font-size: 11.5px;
        color: var(--rc-ink-3);
        line-height: 1.45;
        overflow-wrap: anywhere;
      }

      .dsh-rc-popover {
        position: absolute;
        top: 48px;
        right: 18px;
        width: min(350px, calc(100% - 36px));
        background: var(--rc-bg);
        border: 1px solid var(--rc-border-strong);
        border-radius: 12px;
        box-shadow: var(--rc-shadow);
        padding: 14px;
        z-index: 20;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .dsh-rc-settings {
        display: grid;
        gap: 16px;
        min-width: 0;
        color: var(--rc-ink);
      }
      .dsh-rc-settings header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 14px;
      }
      .dsh-rc-settings h2 { margin: 0; font-size: 18px; font-weight: 650; }
      .dsh-rc-settings h3 { margin: 0; font-size: 14px; font-weight: 600; }
      .dsh-rc-settings a.dsh-rc-btn { text-decoration: none; }
      .dsh-rc-settings .dsh-rc-btn-primary {
        --rc-accent: var(--dsw-alias-button-primary-fill, #183fb9);
        --rc-accent-hover: var(--dsw-alias-button-primary-hover, #14339a);
        --rc-on-accent: var(--dsw-alias-label-primary-foreground, #fff);
      }
      .dsh-rc-settings-index {
        display: grid;
        gap: 12px;
        min-width: 0;
        padding: 16px;
        border: 1px solid var(--rc-border);
        border-radius: var(--dsw-radius-lg, 14px);
      }
      .dsh-rc-kv {
        display: grid;
        grid-template-columns: 76px 1fr;
        gap: 5px 10px;
        font-size: 12px;
      }

      .dsh-rc-kv-k { color: var(--rc-ink-3); }
      .dsh-rc-kv-v { color: var(--rc-ink); word-break: break-word; }

      .dsh-rc-footer {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 8px 18px;
        border-top: 1px solid var(--rc-border);
        background: var(--rc-bg);
        color: var(--rc-ink-3);
        font-size: 11.5px;
        flex-shrink: 0;
        flex-wrap: wrap;
      }

      .dsh-rc-privacy-pill {
        margin-left: auto;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: var(--rc-ok);
        font-weight: 500;
      }

      .dsh-rc-sidebar-btn {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        height: 32px;
        padding: 0 10px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--dsw-alias-label-secondary, #4b5874);
        font: 13px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
        cursor: pointer;
        transition: background 110ms ease, color 110ms ease;
      }
      .dsh-rc-sidebar-btn[hidden] { display: none; }
      :where(div:has(> [data-slot="sidebar.session.action"] .dsh-rc-sidebar-btn-relocated:not(.dsh-rc-sidebar-btn-compact))) {
        flex-wrap: wrap;
      }
      .dsh-rc-sidebar-btn-relocated {
        gap: var(--dsh-sidebar-label-gap, 6px);
        border-radius: var(--dsw-radius-md, 12px);
        color: var(--dsw-alias-label-primary, #142345);
        font: inherit;
        line-height: 22px;
      }
      .dsh-rc-sidebar-btn-relocated:not(.dsh-rc-sidebar-btn-compact) {
        box-sizing: border-box;
        flex: 0 0 100%;
        padding-inline: 6px;
      }
      .dsh-rc-sidebar-btn-relocated.dsh-rc-sidebar-btn-compact {
        width: 36px;
        height: 36px;
      }
      .dsh-rc-sidebar-btn:hover {
        background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
        color: var(--dsw-alias-label-primary, #142345);
      }
      .dsh-rc-sidebar-btn-compact {
        justify-content: center;
        padding: 0;
        width: 32px;
      }

      .dsh-rc-float-launcher {
        position: fixed;
        left: 16px;
        bottom: 16px;
        z-index: 1200;
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px;
        border-radius: 999px;
        border: 1px solid var(--dsw-alias-border-l3, rgba(20, 35, 69, 0.16));
        background: var(--dsw-alias-bg-base, #ffffff);
        color: var(--dsw-alias-label-primary, #142345);
        font: 12.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
        font-weight: 500;
        cursor: pointer;
        box-shadow: 0 4px 14px rgba(15, 23, 42, 0.12);
      }
      .dsh-rc-float-launcher-relocated {
        left: auto;
        right: 16px;
        top: calc(56px + env(safe-area-inset-top, 0px));
        bottom: auto;
      }

      .dsh-rc-float-launcher:hover {
        border-color: #183fb9;
        color: #183fb9;
      }

      .dsh-rc-mobile-back {
        display: none;
      }

      @media (max-width: 760px) {
        .dsh-rc-backdrop { padding: 3vh 8px 3vh; }
        .dsh-rc-panel { width: 100%; height: 94vh; height: 94dvh; max-height: 94vh; min-height: 0; }
        .dsh-rc-header { padding: 9px 12px 6px; gap: 6px; }
        .dsh-rc-brand { gap: 5px; font-size: 13px; }
        .dsh-rc-header .dsh-rc-btn { padding-inline: 7px; gap: 4px; }
        .dsh-rc-search-wrap, .dsh-rc-controls, .dsh-rc-filter-drawer,
        .dsh-rc-status, .dsh-rc-toast, .dsh-rc-footer { padding-inline: 12px; }
        .dsh-rc-filter-drawer { max-height: 30vh; }
        .dsh-rc-filter-pair { display: contents; }
        .dsh-rc-controls, .dsh-rc-status, .dsh-rc-status-right { gap: 5px; }
        .dsh-rc-pill { padding-inline: 9px; }
        .dsh-rc-footer { gap: 5px; }
        .dsh-rc-footer > span:nth-child(2) { display: none; }
        .dsh-rc-body { position: relative; }
        .dsh-rc-preview {
          position: absolute;
          inset: 0;
          width: 100%;
          max-width: none;
          min-width: 0;
          border-left: none;
          display: none;
          z-index: 5;
        }
        .dsh-rc-body-preview-open .dsh-rc-preview { display: flex; }
        .dsh-rc-body-preview-open .dsh-rc-list { display: none; }
        .dsh-rc-mobile-back { display: inline-flex; align-self: flex-start; }
      }
      @media (max-width: 760px) and (max-height: 700px) {
        .dsh-rc-filter-drawer { max-height: 25vh; }
        .dsh-rc-footer { padding-block: 4px; }
      }
    `

    function ensureStyles() {
      if (typeof document === 'undefined') return () => {}
      let el = document.querySelector(`style[${STYLE_ATTR}]`)
      if (!el) {
        el = document.createElement('style')
        el.setAttribute(STYLE_ATTR, '1')
        el.textContent = STYLES
        document.head.appendChild(el)
      }
      return () => {
        if (el && el.parentNode) el.parentNode.removeChild(el)
      }
    }

    // ---- main modal surface ------------------------------------------------

    function indexSummary(stats, t) {
      const st = stats?.state
      if (!stats) return ''
      if (st === 'building') {
        return t('stateBuilding', { done: stats.build?.done ?? 0, total: stats.build?.total ?? '?' })
      }
      if (st === 'clearing') return t('stateClearing')
      if (st === 'paused') return t('statePaused')
      if (st === 'degraded') return t('stateDegraded')
      if (st === 'unavailable') return t('stateUnavailable')
      if (st === 'unbuilt') return t('stateUnbuilt')
      return t('stateReady', { sessions: stats.sessions ?? 0, messages: stats.messages ?? 0 })
    }

    function storageHelp(stats, lang, t) {
      if (stats?.reason !== 'recall/storage-unsafe') return null
      return h('div', { className: 'dsh-rc-note' }, DICT[lang].err['recall/storage-unsafe'], ' ',
        h('a', { href: 'https://github.com/jidekaixin2dian/dsh-recall-search#private-index-folder',
          target: '_blank', rel: 'noopener noreferrer' }, t('storageHelp')))
    }

    function IndexControls({ t, lang, stats, isBusyState, confirmClear, setConfirmClear, clearing, triggerBuild, triggerCancel, triggerClear }) {
      return h(React.Fragment, null,
        h('div', { className: 'dsh-rc-note' }, t('indexPrivacyNote')),
        storageHelp(stats, lang, t),
        h(
          'div',
          { className: 'dsh-rc-kv' },
          h('span', { className: 'dsh-rc-kv-k' }, t('indexStatsLabel')),
          h('span', { className: 'dsh-rc-kv-v' }, indexSummary(stats, t) || '—'),
          h('span', { className: 'dsh-rc-kv-k' }, t('indexCoverageLabel')),
          h(
            'span',
            { className: 'dsh-rc-kv-v' },
            `${stats?.coverage === 'complete' ? t('coverageComplete') : stats?.coverage === 'partial' ? t('coveragePartial') : t('coverageNone')}${Number.isFinite(stats?.eligibleSessions) ? ` (${stats.sessions}/${stats.eligibleSessions})` : ''}`,
          ),
          h('span', { className: 'dsh-rc-kv-k' }, t('indexSizeLabel')),
          h('span', { className: 'dsh-rc-kv-v' }, formatBytes(stats?.bytes)),
          h('span', { className: 'dsh-rc-kv-k' }, t('indexLocationLabel')),
          h('span', { className: 'dsh-rc-kv-v' }, stats?.storageLocation ?? '—'),
          h('span', { className: 'dsh-rc-kv-k' }, t('indexLastBuildLabel')),
          h('span', { className: 'dsh-rc-kv-v' }, stats?.lastBuildAt ? formatDate(stats.lastBuildAt, lang, t('today')) : t('indexNeverBuilt')),
        ),
        h(
          'div',
          { className: 'dsh-rc-actions' },
          h(
            'button',
            { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', disabled: isBusyState, onClick: () => void triggerBuild(false) },
            t('indexSyncNow'),
          ),
          h(
            'button',
            { type: 'button', className: 'dsh-rc-btn', disabled: isBusyState, onClick: () => void triggerBuild(true) },
            t('indexRebuildFull'),
          ),
          isBusyState
            ? h(
                'button',
                { type: 'button', className: 'dsh-rc-btn', disabled: clearing, onClick: () => void triggerCancel(false) },
                t('indexCancel'),
              )
            : h(
                'button',
                { type: 'button', className: 'dsh-rc-btn', disabled: stats?.paused === true, onClick: () => void triggerCancel(true) },
                t('indexPause'),
              ),
        ),
        confirmClear
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '6px', borderTop: '1px solid var(--rc-border)' } },
              h('div', { className: 'dsh-rc-note' }, t('indexClearHint')),
              h(
                'div',
                { className: 'dsh-rc-actions' },
                h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-danger', 'data-recall-confirm-clear': '', disabled: clearing, onClick: () => void triggerClear() }, t('indexClearConfirm')),
                h('button', { type: 'button', className: 'dsh-rc-btn', onClick: () => setConfirmClear(false) }, t('indexClearCancel')),
              ),
            )
          : h(
              'div',
              { style: { paddingTop: '6px', borderTop: '1px solid var(--rc-border)' } },
              h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-danger', 'data-recall-clear-btn': '', disabled: stats?.state === 'clearing', onClick: () => setConfirmClear(true) }, t('indexClear')),
            ),
      )
    }

    function useIndexOperationState() {
      const [confirmClear, setConfirmClear] = React.useState(false)
      const [clearing, setClearing] = React.useState(false)
      const clearingRef = React.useRef(false)
      return { confirmClear, setConfirmClear, clearing, setClearing, clearingRef }
    }

    function indexBusy(stats, clearing) {
      return clearing || stats?.state === 'building' || stats?.state === 'clearing'
        || stats?.build?.status === 'running' || stats?.build?.status === 'cancelling'
    }

    function indexActions(ctx, { stats, mountedRef, refresh, t, showToast, errText, operation, resetSearch }) {
      const { clearingRef, setClearing, setConfirmClear } = operation
      async function run(endpoint, payload, notice) {
        const res = await callHost(ctx, endpoint, payload)
        if (!mountedRef.current) return false
        showToast(res.ok ? t(notice) : errText(res.code, res.details), res.ok ? 'info' : 'error')
        return res.ok
      }

      return {
        async triggerBuild(full) {
          if (clearingRef.current) return
          setConfirmClear(false)
          if (await run('index/build', { full }, 'noticeBuildStarted')) void refresh(false)
        },
        async triggerCancel(pause) {
          if (clearingRef.current) return
          const payload = { pause }
          if (!pause && stats?.build?.id) payload.buildId = stats.build.id
          if (await run('index/cancel', payload, pause ? 'noticePaused' : 'noticeCancelSent')) void refresh(false)
        },
        async triggerClear() {
          if (clearingRef.current) return
          clearingRef.current = true
          setClearing(true)
          resetSearch?.()
          try {
            await run('index/clear', {}, 'noticeCleared')
            if (!mountedRef.current) return
            setConfirmClear(false)
            await refresh(true)
          } finally {
            clearingRef.current = false
            if (mountedRef.current) setClearing(false)
          }
        },
      }
    }

    function createSettings(ctx, controllers) {
      const repo = 'https://github.com/jidekaixin2dian/dsh-recall-search'
      return function RecallSettings({ close }) {
        const [lang, setLang] = React.useState(() => detectLang(getService(ctx, 'locale')))
        const copy = DICT[lang] ?? DICT.zh
        const t = (key, vars) => fmt(copy[key] ?? DICT.zh[key] ?? key, vars)
        const [stats, setStats] = React.useState(null)
        const [notice, setNotice] = React.useState(null)
        const [retryStats, setRetryStats] = React.useState(false)
        const operation = useIndexOperationState()
        const mountedRef = React.useRef(false)
        const statsRequest = React.useRef(null)
        const refresh = React.useCallback(async () => {
          statsRequest.current?.abort()
          const request = new AbortController()
          statsRequest.current = request
          try {
            const res = await callHost(ctx, 'index/stats', {}, request.signal)
            if (!mountedRef.current || request.signal.aborted) return
            if (res.ok) {
              setStats(res.value)
              setRetryStats(false)
            } else if (res.code !== 'recall/cancelled') {
              setRetryStats(true)
              if (res.code !== 'recall/stale-result') {
                setStats({ state: 'unavailable', reason: res.code, coverage: 'none' })
              }
            }
          } finally {
            if (statsRequest.current === request) statsRequest.current = null
          }
        }, [])

        React.useEffect(() => {
          mountedRef.current = true
          const locale = getService(ctx, 'locale')
          const unsubscribe = locale?.subscribe?.(() => setLang(detectLang(locale)))
          void refresh()
          return () => {
            mountedRef.current = false
            statsRequest.current?.abort()
            unsubscribe?.()
          }
        }, [refresh])

        const isBusyState = indexBusy(stats, operation.clearing)
        const polling = !stats || retryStats || isBusyState || stats?.state === 'unbuilt'
        React.useEffect(() => {
          if (!polling) return undefined
          const id = setInterval(() => {
            if (!statsRequest.current && !operation.clearingRef.current) void refresh()
          }, stats?.state === 'unavailable' ? 1800 : 600)
          return () => clearInterval(id)
        }, [polling, refresh, operation.clearingRef, stats?.state])

        const controls = indexActions(ctx, {
          stats, mountedRef, refresh, t, operation,
          errText: code => copy.err[code] ?? copy.err['recall/internal'],
          showToast: (text, tone) => setNotice({ text, tone }),
        })
        const link = (href, label) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', className: 'dsh-rc-btn' }, label)

        return h('section', { className: 'dsh-rc-settings', 'data-recall-settings': '' },
          h('header', null,
            h('h2', null, 'Recall'),
            h('div', { className: 'dsh-rc-actions' },
              link(repo, 'GitHub'),
              link(repo + '/issues/new', t('projectFeedback')),
              link('https://www.npmjs.com/package/@jidekaixin2dian/dsh-recall-search', 'npm'),
            ),
          ),
          h('div', { className: 'dsh-rc-actions' },
            h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', 'data-recall-launcher': 'settings',
              onClick: () => {
                close?.()
                requestAnimationFrame(() => controllers.open())
              },
            }, t('shortcutOpen')),
          ),
          h('section', { className: 'dsh-rc-settings-index', 'aria-label': t('indexManage') },
            h('h3', null, t('indexManage')),
            h(IndexControls, { stats, lang, t, isBusyState, ...operation, ...controls }),
            notice ? h('div', { className: 'dsh-rc-note', role: notice.tone === 'error' ? 'alert' : 'status' }, notice.text) : null,
          ),
        )
      }
    }

    function WorkspaceFilter({ t, facets, value, onChange, loading, loadMore }) {
      const options = [{ id: ALL_VALUE, label: t('filterAllWorkspaces') }]
      for (const ws of facets.workspaces) {
        const name = ws.cwd === null ? t('filterUnbound') : ws.workspaceTitle || shortPath(ws.cwd, t('filterUnbound'))
        options.push({ id: ws.cwd ?? UNBOUND_VALUE, label: `${name} (${ws.sessions})`, path: ws.cwd })
      }
      // Keep the chosen scope explicit while a new generation is being paged.
      if (!options.some(item => item.id === value)) options.push({ id: value, label: t('filterSelectedWorkspace') })
      const label = t('filterWorkspace')
      const compact = options.length > 7
      const choices = options.map(item => {
        const props = { key: item.id, title: item.path, 'data-recall-ws-option': item.path === null ? 'unbound' : item.path }
        return compact
          ? h('option', { ...props, value: item.id }, item.label)
          : h('button', { ...props, type: 'button', 'aria-pressed': value === item.id,
              className: `dsh-rc-chip ${item.id === value ? 'dsh-rc-chip-active' : ''}`,
              onClick: () => onChange(item.id) }, item.label)
      })
      return h('div', { className: 'dsh-rc-filter-row', role: 'group', 'aria-label': label },
        h('span', { className: 'dsh-rc-filter-label' }, label),
        compact ? h('select', { className: 'dsh-rc-workspace', 'aria-label': label, 'data-recall-workspace': '',
          value, onChange: event => onChange(event.target.value) }, choices) : choices,
        facets.failed ? h('button', { type: 'button', className: 'dsh-rc-chip', disabled: loading,
          'data-recall-retry-workspaces': '', onClick: loadMore }, t('filterRetryWorkspaces')) : null,
        facets.nextOffset ? h('button', { type: 'button', className: 'dsh-rc-chip', disabled: loading,
          'data-recall-more-workspaces': '', onClick: loadMore }, t(loading ? 'loadingMore' : 'filterMoreWorkspaces')) : null,
      )
    }

    function FilterRow({ name, label, options, value, onChange }) {
      return h('div', { className: 'dsh-rc-filter-row', role: 'group', 'aria-label': label },
        h('span', { className: 'dsh-rc-filter-label' }, label),
        Object.entries(options).map(([id, caption]) => h('button', {
          key: id, type: 'button',
          className: `dsh-rc-chip ${value === id ? 'dsh-rc-chip-active' : ''}`,
          [`data-recall-${name}`]: id,
          'aria-pressed': value === id,
          onClick: () => onChange(id),
        }, caption)),
      )
    }

    function createSurface(ctx) {
      return function RecallSurface(props) {
        const { close: dismiss, target } = props

        const [lang, setLang] = React.useState(() => detectLang(getService(ctx, 'locale')))
        const copy = DICT[lang] ?? DICT.zh
        const t = React.useCallback((key, vars) => fmt(copy[key] ?? DICT.zh[key] ?? key, vars), [copy])
        const errText = React.useCallback((code, details) => {
          if (code === 'recall/quote-too-large' && details && Number.isFinite(details.chars)) {
            return lang === 'zh'
              ? `引用内容超出上限（当前 ${details.chars} 字符 / ${details.bytes} B，上限 8,000 字符 / 32 KiB），请缩小选区。`
              : `Selection too large (${details.chars} chars / ${details.bytes} B; max 8,000 chars / 32 KiB). Narrow your selection.`
          }
          return copy.err[code] ?? DICT.zh.err[code] ?? copy.err['recall/internal']
        }, [copy, lang])

        React.useEffect(() => {
          const loc = getService(ctx, 'locale')
          if (!loc || typeof loc.subscribe !== 'function') return undefined
          setLang(detectLang(loc))
          return loc.subscribe(() => setLang(detectLang(loc)))
        }, [])

        const [targetChanged, setTargetChanged] = React.useState(false)
        const targetChangedRef = React.useRef(false)
        const targetInsertionRef = React.useRef(target?.insertion ?? null)

        // Query & filter state
        const [query, setQuery] = React.useState('')
        const [mode, setMode] = React.useState('smart')
        const [workspaceFilter, setWorkspaceFilter] = React.useState(ALL_VALUE)
        const [fieldFilter, setFieldFilter] = React.useState('all')
        const [roleFilter, setRoleFilter] = React.useState('all')
        const activeRole = fieldFilter === 'title' ? 'all' : roleFilter
        const fields = { all: t('filterFieldAll'), title: t('filterFieldTitle'),
          text: t('filterFieldText'), attachment: t('filterFieldAttachment') }
        const [timeFilter, setTimeFilter] = React.useState('all')
        const [fromDate, setFromDate] = React.useState('')
        const [throughDate, setThroughDate] = React.useState('')
        const customDates = React.useMemo(() => timeFilter === 'custom'
          ? localDateRange(fromDate, throughDate) : null, [timeFilter, fromDate, throughDate])
        const [filtersOpen, setFiltersOpen] = React.useState(false)
        const [indexPopoverOpen, setIndexPopoverOpen] = React.useState(false)
        const operation = useIndexOperationState()
        const { confirmClear, setConfirmClear, clearing, clearingRef } = operation
        const [composing, setComposing] = React.useState(false)

        // Host data state
        const [stats, setStats] = React.useState(null)
        const [facets, setFacets] = React.useState(EMPTY_FACETS)
        const [loadingWorkspaces, setLoadingWorkspaces] = React.useState(false)
        const [searchState, setSearchState] = React.useState({ kind: 'idle' })
        const [groups, setGroups] = React.useState([])
        const [searchMeta, setSearchMeta] = React.useState(EMPTY_SEARCH_META)
        const [loadingMore, setLoadingMore] = React.useState(false)
        const [expandedGroups, setExpandedGroups] = React.useState({})

        // Selection & preview state
        const [selectedKey, setSelectedKey] = React.useState(null)
        const [preview, setPreview] = React.useState({ kind: 'idle' })
        const [mobilePreviewOpen, setMobilePreviewOpen] = React.useState(false)
        const [passageSel, setPassageSel] = React.useState(null)
        const [quoting, setQuoting] = React.useState(false)
        const [toast, setToast] = React.useState(null)

        const inputRef = React.useRef(null)
        const panelRef = React.useRef(null)
        const previewTextRef = React.useRef(null)
        const mountedRef = React.useRef(true)
        const statsAbortRef = React.useRef(null)
        const facetAbortRef = React.useRef(null)
        const facetGenerationRef = React.useRef(null)
        const queryAbortRef = React.useRef(null)
        const previewAbortRef = React.useRef(null)
        const quotePendingRef = React.useRef(false)
        const passageSelRef = React.useRef(null)

        const disposeRequests = React.useCallback(() => {
          mountedRef.current = false
          statsAbortRef.current?.abort()
          facetAbortRef.current?.abort()
          queryAbortRef.current?.abort()
          previewAbortRef.current?.abort()
        }, [])

        const close = React.useCallback(() => {
          disposeRequests()
          dismiss()
        }, [dismiss, disposeRequests])

        React.useLayoutEffect(() => {
          mountedRef.current = true
          inputRef.current?.focus()
          return disposeRequests
        }, [disposeRequests])

        const targetIsCurrent = React.useCallback(() => {
          if (targetChangedRef.current || getActiveMainSession(ctx)?.sessionId !== target?.sessionId) return false
          if (!target?.input) return false
          const current = getComposer(ctx, target.sessionId)
          return current?.scope === target.scope && current?.input === target.input
        }, [target])

        React.useLayoutEffect(() => {
          if (!target?.input) return undefined
          const check = () => {
            if (targetIsCurrent()) return
            targetChangedRef.current = true
            setTargetChanged(true)
          }
          const sessions = getService(ctx, 'sessions')?.list
          const panels = getService(ctx, 'layout')?.panelInfo
          const stopSessions = sessions?.subscribe(check)
          const stopPanels = panels?.subscribe(check)
          check()
          return () => {
            stopSessions?.()
            stopPanels?.()
          }
        }, [target, targetIsCurrent])

        const showToast = React.useCallback((text, tone = 'info') => {
          setToast({ text, tone })
        }, [])

        // Stats & facets loading
        const clearFacets = React.useCallback((failed = false) => {
          facetAbortRef.current?.abort()
          facetGenerationRef.current = null
          setLoadingWorkspaces(false)
          setFacets(failed ? { ...EMPTY_FACETS, failed } : EMPTY_FACETS)
        }, [])

        const loadWorkspaces = React.useCallback(async (generation, offset = 0) => {
          if (generation !== facetGenerationRef.current) clearFacets()
          facetAbortRef.current?.abort()
          const controller = new AbortController()
          facetAbortRef.current = controller
          setLoadingWorkspaces(true)
          const res = await callHost(ctx, 'index/facets', { limit: 100, generation, offset }, controller.signal)
          if (!mountedRef.current || controller.signal.aborted) return null
          setLoadingWorkspaces(false)
          if (!res.ok) return res
          const page = res.value
          const rows = Array.isArray(page.workspaces) ? page.workspaces : []
          facetGenerationRef.current = generation
          setFacets(prev => ({
            workspaces: offset ? [...prev.workspaces, ...rows] : rows,
            nextOffset: page.hasMore ? page.nextOffset : null,
          }))
          return res
        }, [clearFacets])

        const loadStatsAndFacets = React.useCallback(async function refresh(withFacets = false, retry = true) {
          statsAbortRef.current?.abort()
          const controller = new AbortController()
          statsAbortRef.current = controller
          const { signal } = controller
          try {
            const res = await callHost(ctx, 'index/stats', {}, signal)
            if (!mountedRef.current || signal.aborted) return null
            let result = res
            if (res.ok) {
              setStats(res.value)
              if (withFacets || facetGenerationRef.current !== res.value.generation) {
                result = await loadWorkspaces(res.value.generation)
                if (!result || signal.aborted) return null
              }
            }
            if (!result.ok && result.code !== 'recall/cancelled') {
              clearFacets(true)
              // Authorization may change between the stats and facets calls.
              // Pin a fresh pair once, then let the user retry explicitly.
              if (result.code === 'recall/stale-result') {
                setStats(null)
                if (retry) return refresh(true, false)
              } else if (!res.ok) {
                setStats({ state: 'unavailable', reason: res.code, coverage: 'none', sessions: 0, messages: 0 })
              }
            }
            return res
          } finally {
            if (statsAbortRef.current === controller) statsAbortRef.current = null
          }
        }, [loadWorkspaces, clearFacets])

        React.useEffect(() => {
          void loadStatsAndFacets(true)
        }, [loadStatsAndFacets])

        // Startup can report unbuilt before the Host's coalesced auto-build starts.
        const isBusyState = indexBusy(stats, clearing)
        const waitingForIndex = stats?.state === 'unbuilt' || (stats?.state === 'building' && stats.coverage === 'none')
        const shouldPollStats = isBusyState || waitingForIndex
        React.useEffect(() => {
          if (!shouldPollStats) return undefined
          const id = setInterval(() => {
            if (statsAbortRef.current || clearingRef.current) return
            void loadStatsAndFacets(false)
          }, 500)
          return () => clearInterval(id)
        }, [shouldPollStats, loadStatsAndFacets])

        // Resolve canonical currentCwd if active target workspace exists in facets
        const canonicalCurrentCwd = React.useMemo(() => {
          if (!target?.cwd) return null
          const direct = facets.workspaces.find((w) => w.cwd === target.cwd)
          if (direct) return direct.cwd
          const lower = target.cwd.toLowerCase()
          const matched = facets.workspaces.find((w) => typeof w.cwd === 'string' && w.cwd.toLowerCase() === lower)
          return matched ? matched.cwd : null
        }, [target, facets.workspaces])

        const computeSince = React.useCallback((id) => {
          const day = 24 * 60 * 60 * 1000
          if (id === '7d') return Math.max(0, Date.now() - 7 * day)
          if (id === '30d') return Math.max(0, Date.now() - 30 * day)
          if (id === '365d') return Math.max(0, Date.now() - 365 * day)
          return undefined
        }, [])

        const buildQueryPayload = React.useCallback((rawQuery) => {
          const payload = {
            query: rawQuery,
            mode,
            limit: PAGE_SIZE,
            offset: 0,
          }
          if (workspaceFilter === UNBOUND_VALUE) payload.cwd = null
          else if (workspaceFilter !== ALL_VALUE) payload.cwd = workspaceFilter
          if (fieldFilter !== 'all') payload.field = fieldFilter
          if (activeRole !== 'all') payload.roles = [activeRole]
          const since = customDates ? customDates.since : computeSince(timeFilter)
          if (since !== undefined) payload.since = since
          if (customDates?.until !== undefined) payload.until = customDates.until
          if (canonicalCurrentCwd) payload.currentCwd = canonicalCurrentCwd
          return payload
        }, [mode, workspaceFilter, fieldFilter, activeRole, timeFilter, customDates, computeSince, canonicalCurrentCwd])

        // Flat navigable hits across visible groups
        const flatHits = React.useMemo(() => {
          const out = []
          for (const g of groups) {
            const exp = expandedGroups[g.sessionId]
            const list = exp?.items && exp.items.length > 0 ? exp.items : (g.hits ?? [])
            for (const hit of list) {
              const key = `${g.sessionId}:${hit.kind}:${hit.seq ?? 'title'}`
              out.push({ key, group: g, hit })
            }
          }
          return out
        }, [groups, expandedGroups])

        const updatePassage = React.useCallback((selection) => {
          const previous = passageSelRef.current
          if (previous?.start === selection?.start && previous?.end === selection?.end) return
          passageSelRef.current = selection
          setPassageSel(selection)
        }, [])

        const closePreview = React.useCallback(() => {
          previewAbortRef.current?.abort()
          previewAbortRef.current = null
          updatePassage(null)
          setPreview({ kind: 'idle' })
          setMobilePreviewOpen(false)
        }, [updatePassage])

        const resetSearch = React.useCallback(() => {
          queryAbortRef.current?.abort()
          queryAbortRef.current = null
          closePreview()
          setGroups([])
          setExpandedGroups({})
          setSelectedKey(null)
          setSearchMeta(EMPTY_SEARCH_META)
          setLoadingMore(false)
        }, [closePreview])

        const loadMoreWorkspaces = async () => {
          if (loadingWorkspaces) return
          if (facets.failed) return loadStatsAndFacets(true)
          const generation = facetGenerationRef.current
          if (!generation || !facets.nextOffset) return
          const res = await loadWorkspaces(generation, facets.nextOffset)
          if (!res || res.ok) return
          if (res.code === 'recall/stale-result') {
            clearFacets()
            resetSearch()
            showToast(t('noticeStaleRefreshed'), 'info')
            void loadStatsAndFacets(true)
          } else {
            showToast(errText(res.code, res.details), 'error')
          }
        }

        // Each search snapshot owns its initial request, pages and group expansions.
        const executeSearch = React.useCallback(async (rawQuery) => {
          if (!mountedRef.current || clearingRef.current || rawQuery.trim() === '') return
          resetSearch()
          const payload = buildQueryPayload(rawQuery)
          const controller = new AbortController()
          queryAbortRef.current = controller
          setSearchState({ kind: 'loading' })
          const res = await callHost(ctx, 'index/query', payload, controller.signal)
          if (!mountedRef.current || controller.signal.aborted) return
          if (!res.ok) {
            setSearchState({ kind: 'error', code: res.code, message: errText(res.code, res.details) })
            return
          }
          const val = res.value
          const nextGroups = Array.isArray(val.groups) ? val.groups : []
          setGroups(nextGroups)
          setSearchMeta({
            searchId: val.searchId ?? null,
            generation: val.generation ?? null,
            payload,
            coverage: val.coverage ?? 'none',
            loaded: val.loaded ?? nextGroups.length,
            hasMore: val.hasMore === true,
            nextOffset: val.nextOffset ?? null,
            candidateCapped: val.candidateCapped === true,
            elapsedMs: val.elapsedMs ?? 0,
          })
          setSearchState({ kind: 'ready' })
          if (nextGroups.length > 0 && nextGroups[0].hits?.length > 0) {
            const firstHit = nextGroups[0].hits[0]
            setSelectedKey(`${nextGroups[0].sessionId}:${firstHit.kind}:${firstHit.seq ?? 'title'}`)
          } else {
            setSelectedKey(null)
          }
        }, [buildQueryPayload, errText, resetSearch])

        // Invalidate immediately when the inputs change, even before the debounce elapses.
        React.useLayoutEffect(() => {
          resetSearch()
          const pending = !clearing && !waitingForIndex && !customDates?.error && query.trim() !== ''
          setSearchState({ kind: pending ? 'loading' : 'idle' })
          if (!pending || composing) return undefined
          const timer = setTimeout(() => {
            void executeSearch(query)
          }, DEBOUNCE_MS)
          return () => clearTimeout(timer)
        }, [query, composing, clearing, waitingForIndex, stats?.generation, customDates, executeSearch, resetSearch])

        // Load next page of session groups
        const loadMoreGroups = React.useCallback(async () => {
          const signal = queryAbortRef.current?.signal
          if (!signal || loadingMore || !searchMeta.hasMore || searchMeta.nextOffset === null || !searchMeta.searchId) return
          setLoadingMore(true)
          const res = await callHost(
            ctx,
            'index/query',
            { ...searchMeta.payload, offset: searchMeta.nextOffset, searchId: searchMeta.searchId },
            signal,
          )
          if (!mountedRef.current || signal.aborted) return
          setLoadingMore(false)
          if (!res.ok) {
            if (res.code === 'recall/stale-result') {
              showToast(t('noticeStaleRefreshed'), 'info')
              void executeSearch(query)
              return
            }
            if (res.code !== 'recall/cancelled') showToast(errText(res.code, res.details), 'error')
            return
          }
          const val = res.value
          const more = Array.isArray(val.groups) ? val.groups : []
          setGroups((prev) => {
            const seen = new Set(prev.map((g) => g.sessionId))
            return [...prev, ...more.filter((g) => !seen.has(g.sessionId))]
          })
          setSearchMeta({
            ...searchMeta,
            searchId: val.searchId ?? searchMeta.searchId,
            generation: val.generation ?? searchMeta.generation,
            coverage: val.coverage ?? searchMeta.coverage,
            loaded: val.loaded ?? 0,
            hasMore: val.hasMore === true,
            nextOffset: val.nextOffset ?? null,
            candidateCapped: val.candidateCapped === true,
            elapsedMs: val.elapsedMs ?? searchMeta.elapsedMs,
          })
        }, [loadingMore, searchMeta, query, showToast, t, executeSearch, errText])

        // Expand hits within one session group
        const expandGroup = React.useCallback(async (group) => {
          const signal = queryAbortRef.current?.signal
          if (!signal || !searchMeta.searchId) return
          const current = expandedGroups[group.sessionId]
          if (current?.loading) return
          const nextOffset = current?.items ? (current.nextOffset ?? current.items.length) : 0
          setExpandedGroups((prev) => ({
            ...prev,
            [group.sessionId]: { ...(prev[group.sessionId] ?? {}), loading: true },
          }))
          const res = await callHost(ctx, 'index/query/group', {
            searchId: searchMeta.searchId,
            sessionId: group.sessionId,
            limit: GROUP_PAGE_SIZE,
            offset: nextOffset,
          }, signal)
          if (!mountedRef.current || signal.aborted) return
          if (!res.ok) {
            setExpandedGroups((prev) => ({
              ...prev,
              [group.sessionId]: { ...(prev[group.sessionId] ?? {}), loading: false },
            }))
            if (res.code === 'recall/stale-result') {
              showToast(t('noticeStaleRefreshed'), 'info')
              void executeSearch(query)
            } else if (res.code !== 'recall/cancelled') {
              showToast(errText(res.code, res.details), 'error')
            }
            return
          }
          const val = res.value
          const pageItems = Array.isArray(val.items) ? val.items : []
          setExpandedGroups((prev) => {
            const existing = prev[group.sessionId]?.items ?? []
            const merged = nextOffset === 0 ? pageItems : [...existing, ...pageItems]
            return {
              ...prev,
              [group.sessionId]: {
                loading: false,
                items: merged,
                totalHits: val.totalHits ?? merged.length,
                loaded: val.loaded ?? merged.length,
                hasMore: val.hasMore === true,
                nextOffset: val.nextOffset ?? null,
              },
            }
          })
        }, [searchMeta.searchId, expandedGroups, showToast, t, executeSearch, query, errText])

        // Open live preview
        const openPreview = React.useCallback(async (group, hit) => {
          if (!group || !hit || clearingRef.current) return
          previewAbortRef.current?.abort()
          const controller = new AbortController()
          previewAbortRef.current = controller
          const key = `${group.sessionId}:${hit.kind}:${hit.seq ?? 'title'}`
          setSelectedKey(key)
          updatePassage(null)
          if (narrowScreen()) setFiltersOpen(false)
          setMobilePreviewOpen(true)
          setPreview({ kind: 'loading', group, hit })

          const payload = hit.kind === 'title' || hit.seq === null
            ? { sessionId: group.sessionId, seq: null }
            : { sessionId: group.sessionId, seq: hit.seq, before: 2, after: 2 }
          if (hit.kind === 'message' && hit.snippetField === 'text' && hit.fieldLength > 16384 && hit.snippetStart > 0) {
            payload.textOffset = hit.snippetStart
          }
          if (searchMeta.generation) payload.generation = searchMeta.generation

          const res = await callHost(ctx, 'index/preview', payload, controller.signal)
          if (!mountedRef.current || controller.signal.aborted) return
          if (!res.ok) {
            if (res.code === 'recall/cancelled') return
            if (res.code === 'recall/stale-result') {
              // Retry once without stale generation pin so user gets fresh live source
              const { generation: _generation, ...retryPayload } = payload
              const retry = await callHost(ctx, 'index/preview', retryPayload, controller.signal)
              if (!mountedRef.current || controller.signal.aborted) return
              if (retry.ok) {
                setPreview({ kind: 'ready', group, hit, data: retry.value })
                return
              }
              setPreview({ kind: 'error', group, hit, code: retry.code, message: errText(retry.code, retry.details) })
              return
            }
            setPreview({ kind: 'error', group, hit, code: res.code, message: errText(res.code, res.details) })
            return
          }
          setPreview({ kind: 'ready', group, hit, data: res.value })
        }, [searchMeta.generation, errText, updatePassage])

        // Update passage selection inside preview box
        const syncPassageSelection = React.useCallback(() => {
          if (preview.kind !== 'ready' || !preview.data?.message) return
          const msg = preview.data.message
          const measured = measureDomSelectionOffsets(previewTextRef.current, msg.text ?? '')
          if (!measured) {
            updatePassage(null)
            return
          }
          const base = Number.isInteger(msg.start) ? msg.start : 0
          updatePassage({
            start: base + measured.start,
            end: base + measured.end,
            text: measured.text,
            chars: unicodeScalarCount(measured.text),
            bytes: utf8ByteLength(measured.text),
          })
        }, [preview, updatePassage])

        React.useEffect(() => {
          if (preview.kind !== 'ready') return undefined
          document.addEventListener('selectionchange', syncPassageSelection)
          return () => document.removeEventListener('selectionchange', syncPassageSelection)
        }, [preview.kind, syncPassageSelection])

        // Both actions resolve the same live text, tied to the current preview and selection.
        const resolvePassage = React.useCallback(async (signal, selection) => {
          const { message, hash, generation } = preview.data
          const payload = { sessionId: message.sessionId, seq: message.seq, expectedHash: hash, generation }
          if (selection) {
            payload.start = selection.start
            payload.end = selection.end
          }
          const res = await callHost(ctx, 'quote/resolve', payload, signal)
          if (!mountedRef.current || signal.aborted || passageSelRef.current !== selection) return null
          if (!res.ok) {
            showToast(errText(res.code, res.details), 'error')
            if (res.code === 'recall/stale-result') void openPreview(preview.group, preview.hit)
            return null
          }
          const quote = res.value
          if (quote.unchanged !== true || quote.hash !== hash || quote.generation !== generation
            || typeof quote.text !== 'string' || quote.text.trim() === '') {
            showToast(t('noticeSourceChanged'), 'error')
            void openPreview(preview.group, preview.hit)
            return null
          }
          return quote.text
        }, [preview, showToast, errText, t, openPreview])

        // Quote to active target conversation composer (NEVER source session!)
        const handleQuote = React.useCallback(async () => {
          const signal = previewAbortRef.current?.signal
          if (!signal || quotePendingRef.current || preview.kind !== 'ready' || !preview.data?.message || !preview.data?.hash) return
          if (!target?.input) {
            showToast(t('targetNone'), 'error')
            return
          }
          const msg = preview.data.message
          if (msg.sessionId === target.sessionId) {
            showToast(t('targetIsSource'), 'error')
            return
          }
          if (!targetIsCurrent()) {
            targetChangedRef.current = true
            setTargetChanged(true)
            showToast(t('targetChanged'), 'error')
            return
          }

          const selection = passageSelRef.current
          const chars = selection?.chars ?? unicodeScalarCount(msg.text)
          const bytes = selection?.bytes ?? utf8ByteLength(msg.text)
          if (chars > QUOTE_MAX_CHARS || bytes > QUOTE_MAX_BYTES) {
            showToast(t('previewOverLimit'), 'error')
            return
          }

          const input = target.input
          const canEdit = () => input.state.getSnapshot().phase === 'plain' && input.canInsertReferences()
          if (!canEdit()) {
            showToast(t('noticeTargetBusy'), 'error')
            return
          }
          const insertion = targetInsertionRef.current
          if (!sameInsertion(insertion, captureInsertion(input))) {
            showToast(t('noticeTargetRefused'), 'error')
            return
          }

          quotePendingRef.current = true
          setQuoting(true)
          let wasLocked = false
          const checkLock = () => { if (!canEdit()) wasLocked = true }
          const stopInput = input.state.subscribe(checkLock)
          const stopBlock = target.block?.subscribe(checkLock)
          try {
            const text = await resolvePassage(signal, selection)
            if (text === null || !mountedRef.current || signal.aborted || passageSelRef.current !== selection) return

            if (!targetIsCurrent()) {
              targetChangedRef.current = true
              setTargetChanged(true)
              showToast(t('targetChanged'), 'error')
              return
            }

            if (wasLocked || !canEdit()) {
              showToast(t('noticeTargetBusy'), 'error')
              return
            }
            if (!sameInsertion(insertion, captureInsertion(input))) {
              showToast(t('noticeTargetRefused'), 'error')
              return
            }

            const sourceTitle = preview.data.source?.title ?? preview.group?.title ?? t('untitled')
            const sourceWorkspace = preview.data.source?.workspaceTitle
              ?? shortPath(preview.data.source?.cwd, t('scopeUnbound'))
            const summary = {
              label: sourceTitle,
              title: `Recall · ${formatDate(msg.time, lang, t('today')) || `seq ${msg.seq}`}`,
              detail: `${sourceWorkspace} · ${msg.role === 'user' ? t('roleUser') : t('roleAssistant')} · #${msg.seq}`,
              body: text.slice(0, snapUtf16End(text, 200)),
            }

            if (!input.insertQuote(text, summary)) {
              showToast(t('noticeTargetRefused'), 'error')
              return
            }

            // Only this insertion may advance the captured position while Recall is open.
            targetInsertionRef.current = captureInsertion(input)
            inputRef.current?.focus()
            showToast(t('noticeQuoted', { target: target.title ?? shortPath(target.cwd, t('untitled')) }), 'info')
          } finally {
            stopInput()
            stopBlock?.()
            quotePendingRef.current = false
            if (mountedRef.current) setQuoting(false)
          }
        }, [preview, target, targetIsCurrent, resolvePassage, showToast, t, lang])

        // Explicit copy of live-verified text
        const handleCopy = React.useCallback(async () => {
          const signal = previewAbortRef.current?.signal
          if (!signal || preview.kind !== 'ready' || !preview.data?.message || !preview.data?.hash) return
          const selection = passageSelRef.current
          const text = await resolvePassage(signal, selection)
          if (text === null || !mountedRef.current || signal.aborted || passageSelRef.current !== selection) return
          try {
            await navigator.clipboard.writeText(text)
            if (mountedRef.current && !signal.aborted) showToast(t('noticeCopied'), 'info')
          } catch {
            if (mountedRef.current && !signal.aborted) showToast(t('noticeCopyUnavailable'), 'error')
          }
        }, [preview, resolvePassage, showToast, t])

        // Open verified session (explicitly after live preview authorization)
        const handleOpenSession = React.useCallback(() => {
          if (preview.kind !== 'ready' || !preview.data?.source?.sessionId) return
          const uiWs = getService(ctx, 'uiWorkspace')
          if (typeof uiWs?.openSession !== 'function') {
            showToast(t('noticeOpenUnavailable'), 'error')
            return
          }
          try {
            uiWs.openSession(preview.data.source.sessionId)
            close()
          } catch {
            showToast(t('noticeOpenUnavailable'), 'error')
          }
        }, [preview, close, showToast, t])

        const { triggerBuild, triggerCancel, triggerClear } = indexActions(ctx, {
          stats, mountedRef, refresh: loadStatsAndFacets, t, showToast, errText, operation, resetSearch,
        })

        // Keep keyboard input in Recall while its modal is visible.
        React.useLayoutEffect(() => {
          const onFocus = (event) => {
            if (mountedRef.current && panelRef.current && !panelRef.current.contains(event.target)) {
              inputRef.current?.focus()
            }
          }
          document.addEventListener('focusin', onFocus)
          return () => document.removeEventListener('focusin', onFocus)
        }, [])

        React.useEffect(() => {
          const onKey = (event) => {
            if (!mountedRef.current || event.isComposing || event.keyCode === 229 || composing) return
            const panel = panelRef.current
            if (event.key === 'Tab' && panel) {
              const items = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
                .filter((element) => element.getClientRects().length > 0)
              const first = items[0]
              const last = items.at(-1)
              const active = document.activeElement
              if (first && (!panel.contains(active) || active === (event.shiftKey ? first : last))) {
                event.preventDefault()
                const next = event.shiftKey ? last : first
                next.focus()
              }
              return
            }
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopImmediatePropagation()
            if (indexPopoverOpen && confirmClear) {
              setConfirmClear(false)
              panel?.querySelector('[data-recall-index-btn]')?.focus()
            } else if (indexPopoverOpen) {
              setIndexPopoverOpen(false)
              panel?.querySelector('[data-recall-index-btn]')?.focus()
            } else if (filtersOpen) {
              setFiltersOpen(false)
              panel?.querySelector('[data-recall-filter-toggle]')?.focus()
            } else if (mobilePreviewOpen && narrowScreen()) {
              closePreview()
              inputRef.current?.focus()
            } else {
              close()
            }
          }
          window.addEventListener('keydown', onKey, true)
          return () => window.removeEventListener('keydown', onKey, true)
        }, [close, indexPopoverOpen, confirmClear, filtersOpen, mobilePreviewOpen, closePreview, composing])

        const onInputKeyDown = React.useCallback((event) => {
          if (composing || event.isComposing || event.keyCode === 229) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (flatHits.length === 0) return
            event.preventDefault()
            const cur = flatHits.findIndex((item) => item.key === selectedKey)
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const nextIdx = cur < 0 ? 0 : Math.max(0, Math.min(flatHits.length - 1, cur + delta))
            const item = flatHits[nextIdx]
            if (item) {
              setSelectedKey(item.key)
              const el = document.querySelector(`[data-recall-hit-key="${CSS.escape(item.key)}"]`)
              el?.scrollIntoView?.({ block: 'nearest' })
            }
            return
          }
          if (event.key === 'Enter' && flatHits.length > 0) {
            event.preventDefault()
            const current = flatHits.find((item) => item.key === selectedKey) ?? flatHits[0]
            if (current) void openPreview(current.group, current.hit)
          }
        }, [composing, flatHits, selectedKey, openPreview])

        // Active filter count
        const activeFilterCount = (workspaceFilter !== ALL_VALUE ? 1 : 0)
          + (fieldFilter !== 'all' ? 1 : 0)
          + (activeRole !== 'all' ? 1 : 0)
          + (timeFilter !== 'all' ? 1 : 0)

        const resetFilters = () => {
          setWorkspaceFilter(ALL_VALUE)
          setFieldFilter('all')
          setRoleFilter('all')
          setTimeFilter('all')
          setFromDate('')
          setThroughDate('')
        }

        // Status indicator helpers
        const dotClass = () => {
          const st = stats?.state
          if (st === 'ready') return 'dsh-rc-dot dsh-rc-dot-ready'
          if (st === 'building' || st === 'clearing') return 'dsh-rc-dot dsh-rc-dot-building'
          if (st === 'degraded' || st === 'unavailable') return 'dsh-rc-dot dsh-rc-dot-err'
          return 'dsh-rc-dot dsh-rc-dot-warn'
        }

        const scopeSummary = () => {
          const parts = []
          if (workspaceFilter === ALL_VALUE) parts.push(t('scopeAll'))
          else if (workspaceFilter === UNBOUND_VALUE) parts.push(t('scopeUnbound'))
          else {
            const ws = facets.workspaces.find((w) => w.cwd === workspaceFilter)
            parts.push(ws ? ws.workspaceTitle || shortPath(ws.cwd, t('scopeUnbound')) : t('filterSelectedWorkspace'))
          }
          if (fieldFilter !== 'all') parts.push(fields[fieldFilter])
          if (activeRole === 'user') parts.push(t('filterRoleUser'))
          if (activeRole === 'assistant') parts.push(t('filterRoleAssistant'))
          if (timeFilter === '7d') parts.push(t('filterTime7d'))
          if (timeFilter === '30d') parts.push(t('filterTime30d'))
          if (timeFilter === '365d') parts.push(t('filterTime365d'))
          if (customDates) {
            if (customDates.error) parts.push(t('filterTimeCustom'))
            else if (fromDate && throughDate) parts.push(fromDate === throughDate ? fromDate : `${fromDate} – ${throughDate}`)
            else parts.push(t(fromDate ? 'filterFrom' : 'filterThrough', { date: fromDate || throughDate }))
          }
          return parts.join(' · ')
        }

        const matchLabel = (type) => {
          if (type === 'exact') return t('matchExact')
          if (type === 'phrase') return t('matchPhrase')
          if (type === 'all_terms') return t('matchAllTerms')
          if (type === 'partial') return t('matchPartial')
          return t('matchFuzzy')
        }

        const roleLabel = (hit) => {
          if (hit.kind === 'title') return t('roleTitle')
          const speaker = hit.role === 'user' ? t('roleUser') : t('roleAssistant')
          return hit.snippetField === 'attachment' ? `${speaker} · ${t('sourceAttachment')}` : speaker
        }

        // ---- render sub-sections -------------------------------------------

        const renderHitButton = (group, hit) => {
          const key = `${group.sessionId}:${hit.kind}:${hit.seq ?? 'title'}`
          const isSel = selectedKey === key
          const prefixEllipsis = hit.snippetStart > 0 ? '…' : ''
          const suffixEllipsis = (hit.snippetStart + (hit.snippet?.length ?? 0)) < (hit.fieldLength ?? 0) ? '…' : ''
          return h(
            'button',
            {
              key,
              type: 'button',
              className: `dsh-rc-hit-btn ${isSel ? 'dsh-rc-hit-btn-selected' : ''}`,
              'data-recall-hit': `${group.sessionId}:${hit.seq ?? 'title'}`,
              'data-recall-hit-key': key,
              onClick: () => void openPreview(group, hit),
            },
            h('span', { className: 'dsh-rc-hit-role' }, roleLabel(hit)),
            h(
              'span',
              { className: 'dsh-rc-hit-snippet' },
              prefixEllipsis,
              renderHighlightedText(hit.snippet ?? '', hit.ranges ?? []),
              suffixEllipsis,
            ),
          )
        }

        const renderList = () => {
          if (customDates?.error) {
            const incomplete = customDates.error === 'filterDateEmpty'
            return h('div', { className: 'dsh-rc-empty', role: incomplete ? 'status' : 'alert' },
              h('div', { className: 'dsh-rc-empty-title' }, t(customDates.error)),
              !filtersOpen ? h('button', { type: 'button', className: 'dsh-rc-btn', onClick: () => setFiltersOpen(true) },
                t('filterToggle')) : null,
            )
          }
          if (searchState.kind === 'error') {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, searchState.message),
            )
          }
          if (searchState.kind === 'loading') {
            return h('div', { className: 'dsh-rc-empty' }, h('div', { className: 'dsh-rc-empty-body' }, t('searching')))
          }
          const st = stats?.state
          if (st === 'unavailable') {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyUnavailableTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, storageHelp(stats, lang, t) ?? t('emptyUnavailableBody')),
            )
          }
          if (st === 'degraded' && (stats?.sessions ?? 0) === 0) {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyDegradedTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('emptyDegradedBody')),
              h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', onClick: () => void triggerBuild(true) }, t('indexRebuildFull')),
            )
          }
          if (st === 'paused' && (stats?.sessions ?? 0) === 0) {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyPausedTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('emptyPausedBody')),
              h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', onClick: () => void triggerBuild(false) }, t('indexSyncNow')),
            )
          }
          if (st === 'unbuilt') {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyUnbuiltTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('emptyUnbuiltBody')),
              h('button', { type: 'button', className: 'dsh-rc-btn dsh-rc-btn-primary', onClick: () => void triggerBuild(false) }, t('indexSyncNow')),
            )
          }
          if (searchState.kind === 'idle') {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyIdleTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('emptyIdleBody')),
            )
          }
          if (groups.length === 0) {
            return h(
              'div',
              { className: 'dsh-rc-empty' },
              h('div', { className: 'dsh-rc-empty-title' }, t('emptyNoMatchTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('emptyNoMatchBody')),
            )
          }

          return h(
            'div',
            null,
            groups.map((group) => {
              const exp = expandedGroups[group.sessionId]
              const shownHits = exp?.items && exp.items.length > 0 ? exp.items : (group.hits ?? [])
              const isGroupActive = shownHits.some((hit) => `${group.sessionId}:${hit.kind}:${hit.seq ?? 'title'}` === selectedKey)
              const primaryHit = shownHits[0]
              const wsLabel = group.workspaceTitle || shortPath(group.cwd, t('scopeUnbound'))
              const total = group.totalHits ?? shownHits.length
              const remaining = Math.max(0, total - shownHits.length)
              const canExpandMore = exp?.items ? exp.hasMore === true : remaining > 0
              const latestHitTime = primaryHit?.time ?? group.createdAt

              return h(
                'div',
                {
                  key: group.sessionId,
                  className: `dsh-rc-group ${isGroupActive ? 'dsh-rc-group-active' : ''}`,
                  'data-recall-group': group.sessionId,
                  'data-recall-cwd': group.cwd ?? '',
                },
                h(
                  'div',
                  { className: 'dsh-rc-group-top' },
                  h(Icon, { name: 'chat', size: 15, className: 'dsh-rc-group-icon' }),
                  h(
                    'div',
                    { className: 'dsh-rc-group-title', title: group.title ?? t('untitled') },
                    group.title
                      ? renderHighlightedText(group.title, group.titleRanges ?? [])
                      : t('untitled'),
                  ),
                  h('span', { className: 'dsh-rc-group-date' }, formatDate(latestHitTime, lang, t('today'))),
                ),
                h('div', { className: 'dsh-rc-hit-list' }, shownHits.map((hit) => renderHitButton(group, hit))),
                h(
                  'div',
                  { className: 'dsh-rc-group-meta' },
                  h('span', { title: group.cwd ?? '' }, wsLabel),
                  h('span', { className: 'dsh-rc-meta-sep' }, '·'),
                  h('span', null, total === 1 ? t('oneHit') : t('hitsCount', { n: total })),
                  primaryHit
                    ? h(
                        React.Fragment,
                        null,
                        h('span', { className: 'dsh-rc-meta-sep' }, '·'),
                        h('span', null, matchLabel(primaryHit.matchType)),
                        primaryHit.matchSource === 'title'
                          ? h('span', null, `(${t('sourceTitle')})`)
                          : primaryHit.matchSource === 'both'
                            ? h('span', null, `(${t(primaryHit.snippetField === 'attachment' ? 'sourceTitleAttachment' : 'sourceBoth')})`)
                            : null,
                      )
                    : null,
                  canExpandMore
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-rc-expand-btn',
                          'data-recall-expand': group.sessionId,
                          disabled: exp?.loading === true,
                          onClick: () => void expandGroup(group),
                        },
                        exp?.loading
                          ? t('expanding')
                          : exp?.items
                            ? t('expandMoreNext', { loaded: exp.loaded, total: exp.totalHits })
                            : t('expandMore', { n: remaining }),
                      )
                    : null,
                ),
              )
            }),
            searchMeta.hasMore
              ? h(
                  'div',
                  { className: 'dsh-rc-load-more' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-btn',
                      'data-recall-load-more': '',
                      disabled: loadingMore,
                      onClick: () => void loadMoreGroups(),
                    },
                    loadingMore ? t('loadingMore') : t('loadMoreGroups', { loaded: searchMeta.loaded }),
                  ),
                )
              : null,
          )
        }

        const renderPreview = () => {
          const backBtn = h(
            'button',
            {
              type: 'button',
              className: 'dsh-rc-btn dsh-rc-mobile-back',
              onClick: closePreview,
            },
            h(Icon, { name: 'back', size: 14 }),
            t('previewBack'),
          )

          if (preview.kind === 'idle') {
            return h(
              React.Fragment,
              null,
              backBtn,
              h('div', { className: 'dsh-rc-preview-title' }, t('previewIdleTitle')),
              h('div', { className: 'dsh-rc-empty-body' }, t('previewIdleBody')),
              h('div', { className: 'dsh-rc-note' }, t('previewIdleSub')),
            )
          }

          if (preview.kind === 'loading') {
            return h(
              React.Fragment,
              null,
              backBtn,
              h('div', { className: 'dsh-rc-empty-body' }, t('previewLoading')),
            )
          }

          if (preview.kind === 'error') {
            return h(
              React.Fragment,
              null,
              backBtn,
              h('div', { className: 'dsh-rc-preview-title' }, preview.group?.title ?? t('untitled')),
              h('div', { className: 'dsh-rc-empty-body', style: { color: 'var(--rc-err)' } }, preview.message),
            )
          }

          const data = preview.data
          const src = data.source ?? {}
          const msg = data.message
          const wsLabel = src.workspaceTitle || shortPath(src.cwd, t('scopeUnbound'))

          const hit = preview.hit
          const textRanges = msg && hit.snippetField === 'text' ? previewRanges(hit, msg.text, msg.start) : []

          const fullChars = msg ? unicodeScalarCount(msg.text ?? '') : 0
          const fullBytes = msg ? utf8ByteLength(msg.text ?? '') : 0
          const selChars = passageSel ? passageSel.chars : fullChars
          const selBytes = passageSel ? passageSel.bytes : fullBytes
          const overLimit = (!passageSel && msg && msg.totalUtf16 > 2 * QUOTE_MAX_CHARS)
            || selChars > QUOTE_MAX_CHARS || selBytes > QUOTE_MAX_BYTES
          const isSource = msg && msg.sessionId === target?.sessionId
          const canQuote = Boolean(msg && target?.insertion && !isSource && !targetChanged && !overLimit && !quoting && (msg.text ?? '').trim() !== '')
          const preservePassage = (event) => {
            if (passageSelRef.current && event.button === 0) event.preventDefault()
          }

          return h(
            React.Fragment,
            null,
            backBtn,
            h(
              'div',
              { className: 'dsh-rc-preview-head' },
              h('div', { className: 'dsh-rc-preview-title' }, src.title ?? t('untitled')),
              h(
                'div',
                { className: 'dsh-rc-preview-meta' },
                h('span', { title: src.cwd ?? '' }, wsLabel),
                msg
                  ? h(
                      React.Fragment,
                      null,
                      h('span', { className: 'dsh-rc-meta-sep' }, '·'),
                      h('span', null, msg.role === 'user' ? t('roleUser') : t('roleAssistant')),
                      h('span', { className: 'dsh-rc-meta-sep' }, '·'),
                      h('span', null, `#${msg.seq}`),
                      msg.time ? h('span', null, `· ${formatDate(msg.time, lang, t('today'))}`) : null,
                    )
                  : null,
                h('span', { className: 'dsh-rc-badge' }, t('previewLiveBadge')),
                data.surface === 'shadowed' ? h('span', { className: 'dsh-rc-tag dsh-rc-tag-warn' }, t('previewShadowed')) : null,
                data.surface === 'log-only' ? h('span', { className: 'dsh-rc-tag dsh-rc-tag-warn' }, t('previewLogOnly')) : null,
              ),
            ),

            Array.isArray(data.before) && data.before.length > 0
              ? h(
                  'div',
                  { className: 'dsh-rc-ctx-block' },
                  h(
                    'div',
                    { className: 'dsh-rc-ctx-label' },
                    t('previewBefore'),
                    data.contextCapped?.before ? ` · ${t('previewContextCapped')}` : '',
                  ),
                  data.before.map((part) => h(
                    'div',
                    { key: `b-${part.seq}`, className: 'dsh-rc-ctx-item' },
                    `${part.role === 'user' ? t('roleUser') : t('roleAssistant')}: ${part.text}`,
                  )),
                )
              : null,

            msg
              ? h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    {
                      ref: previewTextRef,
                      className: 'dsh-rc-preview-text',
                      'data-recall-preview': '',
                      onMouseUp: syncPassageSelection,
                      onKeyUp: syncPassageSelection,
                    },
                    renderHighlightedText(msg.text ?? '', textRanges),
                  ),
                  Array.isArray(msg.attachments) && msg.attachments.length > 0
                    ? h(
                        'div',
                        { className: 'dsh-rc-note', 'data-recall-attachments': '' },
                        t('previewAttachments'), ' · ',
                        msg.attachments.map((name, index) => h(React.Fragment, { key: index },
                          index ? ', ' : '',
                          hit.snippetField === 'attachment' && hit.attachmentIndex === index
                            ? renderHighlightedText(name, previewRanges(hit, name)) : name,
                        )),
                        msg.attachmentsCapped ? ` ${t('previewAttachmentsCapped')}` : null,
                      )
                    : null,
                  (msg.totalUtf16 ?? 0) > (msg.text?.length ?? 0)
                    ? h('div', { className: 'dsh-rc-note' }, t('previewTextTruncated', { shown: msg.text.length, total: msg.totalUtf16 }))
                    : null,
                  h(
                    'div',
                    { className: 'dsh-rc-selection-bar' },
                    h(
                      'span',
                      { className: 'dsh-rc-tag' },
                      passageSel
                        ? t('previewSelectedBadge', { chars: passageSel.chars, bytes: passageSel.bytes })
                        : t(msg.totalUtf16 > msg.text.length ? 'previewExcerptBadge' : 'previewFullBadge', { chars: fullChars, bytes: fullBytes }),
                    ),
                    passageSel
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'dsh-rc-expand-btn',
                            onClick: () => {
                              updatePassage(null)
                              window.getSelection?.()?.removeAllRanges?.()
                            },
                          },
                          t('previewClearSelection'),
                        )
                      : h('span', { className: 'dsh-rc-note' }, t('previewSelectHint')),
                  ),
                  overLimit
                    ? h('div', { className: 'dsh-rc-note', style: { color: 'var(--rc-err)' } }, t('previewOverLimit'))
                    : null,
                )
              : h('div', { className: 'dsh-rc-empty-body' }, t('previewTitleOnly')),

            Array.isArray(data.after) && data.after.length > 0
              ? h(
                  'div',
                  { className: 'dsh-rc-ctx-block' },
                  h(
                    'div',
                    { className: 'dsh-rc-ctx-label' },
                    t('previewAfter'),
                    data.contextCapped?.after ? ` · ${t('previewContextCapped')}` : '',
                  ),
                  data.after.map((part) => h(
                    'div',
                    { key: `a-${part.seq}`, className: 'dsh-rc-ctx-item' },
                    `${part.role === 'user' ? t('roleUser') : t('roleAssistant')}: ${part.text}`,
                  )),
                )
              : null,

            h(
              'div',
              {
                className: `dsh-rc-target-bar ${targetChanged || !target?.insertion || isSource ? 'dsh-rc-target-warn' : ''}`,
                'data-recall-target': target?.sessionId ?? '',
              },
              targetChanged
                ? t('targetChanged')
                : isSource
                  ? t('targetIsSource')
                  : target?.insertion
                    ? `${t('targetPrefix')}${target.title ?? shortPath(target.cwd, t('untitled'))}`
                    : t('targetNone'),
            ),

            h(
              'div',
              { className: 'dsh-rc-actions' },
              msg
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-btn dsh-rc-btn-primary',
                      'data-recall-quote-btn': '',
                      disabled: !canQuote,
                      onMouseDown: preservePassage,
                      onClick: () => void handleQuote(),
                    },
                    h(Icon, { name: 'quote', size: 14 }),
                    quoting ? t('actionQuoting') : (passageSel ? t('actionQuoteSelection') : t('actionQuote')),
                  )
                : null,
              msg
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-rc-btn',
                      'data-recall-copy-btn': '',
                      disabled: (msg.text ?? '').trim() === '',
                      onMouseDown: preservePassage,
                      onClick: () => void handleCopy(),
                    },
                    h(Icon, { name: 'copy', size: 14 }),
                    t('actionCopy'),
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-rc-btn',
                  'data-recall-open-btn': '',
                  title: t('actionOpenHint'),
                  onClick: handleOpenSession,
                },
                h(Icon, { name: 'open', size: 14 }),
                t('actionOpenSession'),
              ),
            ),
            h('div', { className: 'dsh-rc-note' }, t('actionOpenHint')),
          )
        }

        const renderIndexPopover = () => {
          if (!indexPopoverOpen) return null
          return h(
            'div',
            { className: 'dsh-rc-popover', role: 'region', 'aria-label': t('indexManage'), 'data-recall-index-popover': '' },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
              h('strong', { style: { fontSize: '13px' } }, t('indexManage')),
              h(
                'button',
                { type: 'button', className: 'dsh-rc-clear-btn', onClick: () => { setIndexPopoverOpen(false); setConfirmClear(false) } },
                h(Icon, { name: 'close', size: 14 }),
              ),
            ),
            h(IndexControls, { t, lang, stats, isBusyState, confirmClear, setConfirmClear, clearing, triggerBuild, triggerCancel, triggerClear }),
          )
        }

        // ---- full modal portal ---------------------------------------------

        return createPortal(
          h(
            'div',
            {
              className: 'dsh-rc-backdrop',
              role: 'presentation',
              onMouseDown: (event) => {
                if (event.target === event.currentTarget) close()
              },
            },
            h(
              'div',
              {
                ref: panelRef,
                className: 'dsh-rc-panel',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('title'),
                'data-recall-panel': '',
              },
              // Header (title without subtitle, status/index trigger, Esc)
              h(
                'div',
                { className: 'dsh-rc-header' },
                h(
                  'div',
                  { className: 'dsh-rc-brand' },
                  h(Icon, { name: 'search', size: 17, className: 'dsh-rc-brand-icon' }),
                  h('span', null, t('title')),
                ),
                h('div', { className: 'dsh-rc-spacer' }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-rc-btn',
                    'data-recall-index-btn': '',
                    'aria-expanded': indexPopoverOpen ? 'true' : 'false',
                    onClick: () => {
                      setIndexPopoverOpen((v) => !v)
                      setConfirmClear(false)
                      void loadStatsAndFacets(false)
                    },
                  },
                  h('span', { className: dotClass() }),
                  h(Icon, { name: 'database', size: 13 }),
                  t('indexManage'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-rc-kbd',
                    title: t('close'),
                    'aria-label': t('close'),
                    onClick: close,
                  },
                  'Esc',
                ),
              ),

              renderIndexPopover(),

              // Search input
              h(
                'div',
                { className: 'dsh-rc-search-wrap' },
                h(
                  'div',
                  { className: 'dsh-rc-input-box' },
                  h(Icon, { name: 'search', size: 16, className: 'dsh-rc-input-icon' }),
                  h('input', {
                    ref: inputRef,
                    className: 'dsh-rc-input',
                    value: query,
                    placeholder: t('searchPlaceholder'),
                    'aria-label': t('searchAria'),
                    'data-recall-input': '',
                    spellCheck: false,
                    autoComplete: 'off',
                    onChange: (event) => setQuery(event.target.value),
                    onCompositionStart: () => setComposing(true),
                    onCompositionEnd: (event) => {
                      setComposing(false)
                      setQuery(event.currentTarget.value)
                    },
                    onKeyDown: onInputKeyDown,
                  }),
                  query.length > 0
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dsh-rc-clear-btn',
                          title: t('clearQuery'),
                          'aria-label': t('clearQuery'),
                          onClick: () => {
                            setQuery('')
                            inputRef.current?.focus()
                          },
                        },
                        h(Icon, { name: 'close', size: 14 }),
                      )
                    : null,
                ),
              ),

              // Modes + Current Workspace Quick Toggle + Filter Toggle
              h(
                'div',
                { className: 'dsh-rc-controls' },
                h(
                  'div',
                  { className: 'dsh-rc-modes', role: 'tablist', 'aria-label': t('searchMode') },
                  [
                    { id: 'smart', label: t('modeSmart'), hint: t('modeSmartHint') },
                    { id: 'exact', label: t('modeExact'), hint: t('modeExactHint') },
                    { id: 'fuzzy', label: t('modeFuzzy'), hint: t('modeFuzzyHint') },
                  ].map((item) => h(
                    'button',
                    {
                      key: item.id,
                      type: 'button',
                      role: 'tab',
                      'aria-selected': mode === item.id ? 'true' : 'false',
                      'data-recall-mode': item.id,
                      'data-active': mode === item.id ? 'true' : 'false',
                      className: `dsh-rc-pill ${mode === item.id ? 'dsh-rc-pill-active' : ''}`,
                      title: item.hint,
                      onClick: () => setMode(item.id),
                    },
                    item.label,
                  )),
                ),
                canonicalCurrentCwd
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: `dsh-rc-chip ${workspaceFilter === canonicalCurrentCwd ? 'dsh-rc-chip-active' : ''}`,
                        'data-recall-current-ws': '',
                        'aria-pressed': workspaceFilter === canonicalCurrentCwd,
                        onClick: () => setWorkspaceFilter((prev) => (prev === canonicalCurrentCwd ? ALL_VALUE : canonicalCurrentCwd)),
                      },
                      t('filterCurrentWorkspace'),
                    )
                  : null,
                h('div', { className: 'dsh-rc-spacer' }),
                activeFilterCount > 0
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-rc-expand-btn',
                        'data-recall-reset-filters': '',
                        onClick: resetFilters,
                      },
                      t('filterReset'),
                    )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: `dsh-rc-filter-btn ${filtersOpen || activeFilterCount > 0 ? 'dsh-rc-filter-btn-active' : ''}`,
                    'data-recall-filter-toggle': '',
                    'aria-expanded': filtersOpen ? 'true' : 'false',
                    onClick: () => setFiltersOpen((v) => !v),
                  },
                  h(Icon, { name: 'filter', size: 14 }),
                  t('filterToggle'),
                  activeFilterCount > 0 ? h('span', { className: 'dsh-rc-badge' }, activeFilterCount) : null,
                ),
              ),

              // Collapsible minimalist filter drawer
              filtersOpen
                ? h(
                    'div',
                    { className: 'dsh-rc-filter-drawer', 'data-recall-filters': '' },
                    h(WorkspaceFilter, {
                      t, facets, value: workspaceFilter, onChange: setWorkspaceFilter,
                      loading: loadingWorkspaces, loadMore: loadMoreWorkspaces,
                    }),
                    h('div', { className: 'dsh-rc-filter-pair' },
                      h(FilterRow, {
                        name: 'field', label: t('filterField'), options: fields, value: fieldFilter, onChange: setFieldFilter,
                      }),
                      fieldFilter === 'title'
                        ? h('div', { className: 'dsh-rc-note' }, t('filterTitleHint'))
                        : h(FilterRow, {
                            name: 'role', label: t('filterRole'), value: activeRole, onChange: setRoleFilter,
                            options: { all: t('filterAllRoles'), user: t('filterRoleUser'), assistant: t('filterRoleAssistant') },
                          }),
                    ),
                    h(FilterRow, {
                      name: 'time', label: t('filterTime'), value: timeFilter, onChange: setTimeFilter,
                      options: { all: t('filterTimeAll'), '7d': t('filterTime7d'), '30d': t('filterTime30d'),
                        '365d': t('filterTime365d'), custom: t('filterTimeCustom') },
                    }),
                    customDates ? h('div', { className: 'dsh-rc-filter-row' },
                      [
                        ['since', t('filterSince'), fromDate, setFromDate],
                        ['until', t('filterUntil'), throughDate, setThroughDate],
                      ].map(([id, label, value, setValue]) => h('label', { key: id, className: 'dsh-rc-date' },
                        label,
                        h('input', {
                          type: 'date', min: '1970-01-01', max: '9999-12-31',
                          autoFocus: id === 'since' && fromDate === '' && throughDate === '',
                          [`data-recall-${id}`]: '', value: value ?? '',
                          'aria-invalid': Boolean(customDates.error && customDates.error !== 'filterDateEmpty'),
                          onInput: event => setValue(event.currentTarget.validity.badInput ? null : event.currentTarget.value),
                        }),
                      )),
                      h('span', { className: 'dsh-rc-note' }, t('filterLocalDays')),
                    ) : null,
                  )
                : null,

              // Status bar (scope + honest coverage / loaded / candidateCapped)
              h(
                'div',
                { className: 'dsh-rc-status', 'data-recall-status': '' },
                h('span', null, scopeSummary()),
                stats?.coverage === 'partial' ? h('span', { className: 'dsh-rc-tag dsh-rc-tag-warn' }, t('coveragePartial')) : null,
                h(
                  'div',
                  { className: 'dsh-rc-status-right' },
                  searchState.kind === 'ready'
                    ? h(
                        React.Fragment,
                        null,
                        h('span', null, searchMeta.loaded === 1 ? t('oneLoaded') : t('loadedSummary', { loaded: searchMeta.loaded })),
                        searchMeta.hasMore ? h('span', { className: 'dsh-rc-tag' }, t('hasMoreTag')) : null,
                        searchMeta.candidateCapped ? h('span', { className: 'dsh-rc-tag dsh-rc-tag-warn' }, t('candidateCapped')) : null,
                        h('span', null, `${Number(searchMeta.elapsedMs ?? 0).toFixed(1)} ms`),
                      )
                    : h('span', null, indexSummary(stats, t)),
                ),
              ),

              // Toast notice bar
              toast
                ? h(
                    'div',
                    {
                      className: `dsh-rc-toast ${toast.tone === 'error' ? 'dsh-rc-toast-error' : ''}`,
                      role: 'status',
                      'data-recall-toast': '',
                    },
                    h('span', null, toast.text),
                    h(
                      'button',
                      { type: 'button', className: 'dsh-rc-clear-btn', onClick: () => setToast(null) },
                      h(Icon, { name: 'close', size: 13 }),
                    ),
                  )
                : null,

              // Split body: Results list + Live readonly preview
              h(
                'div',
                { className: `dsh-rc-body ${mobilePreviewOpen ? 'dsh-rc-body-preview-open' : ''}` },
                h('div', { className: 'dsh-rc-list', 'data-recall-list': '' }, renderList()),
                h('div', { className: 'dsh-rc-preview' }, renderPreview()),
              ),

              // Footer
              h(
                'div',
                { className: 'dsh-rc-footer' },
                h('span', null, t('footerKeys')),
                h('span', null, shortcutLabel()),
                h(
                  'span',
                  { className: 'dsh-rc-privacy-pill' },
                  h(Icon, { name: 'shield', size: 13 }),
                  t('footerPrivacy'),
                ),
              ),
            ),
          ),
          document.body,
        )
      }
    }

    // ---- sidebar launcher & shell overlay host -----------------------------

    const FOOTER_SLOT = 'sidebar.footer.action'
    const UPPER_SLOT = 'sidebar.session.action'
    const RECALL_ID = 'dsh-recall-search'

    function occupiesFooter(element, launcher) {
      if (element === launcher) return false
      const style = getComputedStyle(element)
      if (style.display === 'contents') {
        return Array.from(element.children).some(child => occupiesFooter(child, launcher))
      }
      return style.visibility === 'visible'
        && Array.from(element.getClientRects()).some(rect => rect.width > 0 && rect.height > 0)
    }

    function createLauncherPlacement() {
      const footers = new Map()
      const listeners = new Set()
      let upperRows = 0
      let placement = 'fallback'
      const update = () => {
        const footerOccupied = Array.from(footers.values()).some(Boolean)
        const next = footers.size > 0 && !footerOccupied ? 'sidebar'
          : upperRows > 0 ? 'relocated' : footerOccupied ? 'floating-relocated' : 'fallback'
        if (placement === next) return
        placement = next
        for (const listener of listeners) listener()
      }
      const getSnapshot = () => placement
      const subscribe = listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      return {
        usePlacement: () => React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot),
        setFooter(element, occupied) {
          footers.set(element, occupied)
          update()
        },
        removeFooter(element) {
          footers.delete(element)
          update()
        },
        mountUpperRow() {
          upperRows += 1
          update()
          return () => {
            upperRows -= 1
            update()
          }
        },
      }
    }

    function createSidebarButton(ctx, controllers, launcherPlacement) {
      function LauncherButton({ wide, placement, anchorRef, hidden }) {
        const [lang, setLang] = React.useState(() => detectLang(getService(ctx, 'locale')))
        const copy = DICT[lang] ?? DICT.zh
        const relocatedIconSize = wide ? 16 : 18
        React.useEffect(() => {
          const loc = getService(ctx, 'locale')
          if (!loc || typeof loc.subscribe !== 'function') return undefined
          return loc.subscribe(() => setLang(detectLang(loc)))
        }, [])
        return h(
          'button',
          {
            type: 'button',
            className: 'dsh-rc-sidebar-btn'
              + (wide ? '' : ' dsh-rc-sidebar-btn-compact')
              + (placement === 'relocated' ? ' dsh-rc-sidebar-btn-relocated' : ''),
            'data-recall-launcher': placement,
            ref: anchorRef,
            hidden,
            title: `${copy.launcherLabel} (${shortcutLabel()})`,
            'aria-label': copy.launcherLabel,
            onClick: () => controllers.open(),
          },
          h(Icon, { name: 'search', size: placement === 'relocated' ? relocatedIconSize : 15 }),
          wide ? h('span', null, copy.launcherShort) : null,
        )
      }

      function FooterLauncher(props) {
        const placement = launcherPlacement.usePlacement()
        const launcherRef = React.useRef(null)

        React.useLayoutEffect(() => {
          const launcher = launcherRef.current
          const footer = launcher?.closest('[data-slot="' + FOOTER_SLOT + '"]')
          if (!footer) return undefined

          // Slot registrations may render nothing or move their action elsewhere.
          let frame
          const measure = () => {
            frame = undefined
            launcherPlacement.setFooter(launcher, Array.from(footer.children).some(child => occupiesFooter(child, launcher)))
          }
          const scheduleMeasure = () => {
            if (frame === undefined) frame = requestAnimationFrame(measure)
          }
          const observer = new MutationObserver(scheduleMeasure)
          observer.observe(footer, { childList: true, subtree: true, attributes: true })
          const frameRoot = footer.closest('[data-slot="sidebar"]')?.parentElement?.parentElement
          if (frameRoot) {
            // The narrow drawer changes visibility on the frame, outside the footer subtree.
            observer.observe(frameRoot, { attributes: true, attributeFilter: ['data-sidebar-collapsed', 'data-sidebar-drawer'] })
          }
          window.addEventListener('resize', scheduleMeasure)
          measure()
          return () => {
            observer.disconnect()
            launcherPlacement.removeFooter(launcher)
            window.removeEventListener('resize', scheduleMeasure)
            if (frame !== undefined) cancelAnimationFrame(frame)
          }
        }, [])

        return h(LauncherButton, { wide: props?.wide !== false, placement: 'sidebar',
          anchorRef: launcherRef, hidden: placement !== 'sidebar' })
      }

      function UpperLauncher({ children, wide }) {
        const placement = launcherPlacement.usePlacement()
        React.useLayoutEffect(() => launcherPlacement.mountUpperRow(), [])
        return h(React.Fragment, null, children, placement === 'relocated'
          ? h(LauncherButton, { wide: wide !== false, placement })
          : null)
      }

      return { FooterLauncher, UpperLauncher }
    }

    function createOverlayHost(ctx, controllers, launcherPlacement) {
      return function RecallOverlayHost() {
        const [openState, setOpenState] = React.useState(null)
        const placement = launcherPlacement.usePlacement()
        const [lang, setLang] = React.useState(() => detectLang(getService(ctx, 'locale')))
        const restoreFocusRef = React.useRef(null)
        const openRef = React.useRef(false)
        const copy = DICT[lang] ?? DICT.zh

        React.useEffect(() => {
          const openListener = () => {
            if (openRef.current) return
            const active = getActiveMainSession(ctx)
            const composer = active ? getComposer(ctx, active.sessionId) : null
            const target = active && { ...active, ...composer, insertion: captureInsertion(composer?.input) }
            openRef.current = true
            restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            setOpenState({ target })
          }
          controllers.openers.add(openListener)
          return () => { controllers.openers.delete(openListener) }
        }, [])

        React.useEffect(() => {
          const loc = getService(ctx, 'locale')
          if (!loc || typeof loc.subscribe !== 'function') return undefined
          return loc.subscribe(() => setLang(detectLang(loc)))
        }, [])

        const close = React.useCallback(() => {
          openRef.current = false
          setOpenState(null)
          const prev = restoreFocusRef.current
          restoreFocusRef.current = null
          if (prev) {
            requestAnimationFrame(() => {
              if (openRef.current) return
              if (prev.matches('[data-recall-launcher]') && (!prev.isConnected || prev.hidden)) {
                document.querySelector('.dsh-rc-sidebar-btn:not([hidden]), .dsh-rc-float-launcher')?.focus()
              } else if (prev.isConnected) {
                prev.focus()
              }
            })
          }
        }, [])

        return h(
          React.Fragment,
          null,
          (placement === 'fallback' || placement === 'floating-relocated')
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-rc-float-launcher'
                    + (placement === 'floating-relocated' ? ' dsh-rc-float-launcher-relocated' : ''),
                  'aria-label': copy.launcherLabel,
                  'data-recall-launcher': 'fallback',
                  title: `${copy.launcherLabel} (${shortcutLabel()})`,
                  onClick: () => controllers.open(),
                },
                h(Icon, { name: 'search', size: 14 }),
                h('span', null, copy.launcherShort),
              )
            : null,
          openState ? h(controllers.Surface, { close, target: openState.target }) : null,
        )
      }
    }

    // ---- plugin definition -------------------------------------------------

    return {
      name: 'dsh-recall-search',
      inject: ['slots'],
      apply(ctx) {
        const removeStyles = ensureStyles()
        ctx.effect(() => () => removeStyles(), 'dsh-recall-search: styles')

        const controllers = {
          openers: new Set(),
          Surface: null,
          open() {
            for (const fn of controllers.openers) fn()
          },
        }
        controllers.Surface = createSurface(ctx)

        const launcherPlacement = createLauncherPlacement()
        const { FooterLauncher, UpperLauncher } = createSidebarButton(ctx, controllers, launcherPlacement)
        const OverlayHost = createOverlayHost(ctx, controllers, launcherPlacement)
        const Settings = createSettings(ctx, controllers)

        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: RECALL_ID, order: 24, label: 'Recall' },
          Settings,
        ))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
          { name: 'settings.section.icon', id: RECALL_ID },
          ({ size }) => h(Icon, { name: 'search', size }),
        ))
        ctx.slots.inject(FOOTER_SLOT, () => ctx.slots.register(
          { name: FOOTER_SLOT, id: RECALL_ID, order: 90, label: 'Recall search' },
          FooterLauncher,
        ))
        ctx.slots.inject(UPPER_SLOT, () => ctx.slots.register(
          { name: UPPER_SLOT, id: RECALL_ID, order: -100, label: 'Recall search' },
          UpperLauncher,
        ))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'dsh-recall-search', order: 120, label: 'Recall search' },
          OverlayHost,
        ))

        // Bind each optional service independently so one reload never drops others.
        for (const key of ['sessions', 'layout', 'uiWorkspace', 'connection', 'locale']) {
          ctx.inject([key], (sub) => {
            sub.effect(() => {
              try { services[key] = sub.get(key) } catch { services[key] = undefined }
              return () => { services[key] = undefined }
            }, `dsh-recall-search: ${key}`)
          })
        }

        // Ctrl/Cmd+Alt+Shift+F (avoids colliding with built-in session.fork on Ctrl/Cmd+Shift+F).
        ctx.inject(['shortcuts'], (sub) => {
          const shortcuts = sub.get('shortcuts')
          if (typeof shortcuts?.register !== 'function') return
          sub.effect(() => {
            try {
              return shortcuts.register({
                id: 'recall.open',
                label: () => (detectLang(getService(ctx, 'locale')) === 'zh' ? '打开 Recall 搜索' : 'Open Recall Search'),
                aliases: ['recall', 'search history', '搜索历史'],
                defaults: {
                  'desktop:windows': { code: 'KeyF', modifiers: ['primary', 'shift', 'alt'] },
                  'desktop:macos': { code: 'KeyF', modifiers: ['primary', 'shift', 'alt'] },
                  'desktop:linux': { code: 'KeyF', modifiers: ['primary', 'shift', 'alt'] },
                  'web:windows': { code: 'KeyF', modifiers: ['primary', 'shift', 'alt'] },
                  'web:macos': { code: 'KeyF', modifiers: ['primary', 'shift', 'alt'] },
                },
                regions: ['page', 'editable'],
                modals: [],
                resolve: () => ({ status: 'handled', run: () => controllers.open() }),
              })
            } catch {
              return () => {}
            }
          }, 'dsh-recall-search: shortcut')
        })
      },
    }
  }

  if (typeof window !== 'undefined' && window.__ModuleLoader__) {
    window.__ModuleLoader__.load({ id: '@jidekaixin2dian/dsh-recall-search', factory })
  }
})()
