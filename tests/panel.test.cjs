const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createElement() {
  return {
    hidden: true,
    disabled: false,
    checked: true,
    className: "",
    textContent: "",
    value: "",
    innerHTML: "",
    files: null,
    dataset: {},
    attributes: {},
    style: {},
    listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    select() {},
    focus() {},
    contains() { return false; }
  };
}

const selectors = [
  "#extract-button",
  ".button-label",
  "#settings-button",
  "#task-strip",
  "#task-list",
  "#workspace",
  "#current-post-badge",
  "#current-post-label",
  "#status-card",
  "#status-title",
  "#status-detail",
  "#status-count",
  "#progress-bar",
  "#merge-add-button",
  "#material-input",
  "#material-link-button",
  "#material-feedback",
  "#link-choice",
  "#link-choice-options",
  "#link-choice-title",
  "#material-dropzone",
  "#material-staging",
  "#staging-link",
  "#staging-link-value",
  "#staging-link-remove",
  "#shot-summarize-button",
  "#shot-basket-button",
  "#material-shot-actions",
  "#material-file-input",
  "#basket-panel",
  "#basket-count",
  "#merge-list",
  "#basket-link-editor",
  "#basket-link-editor-label",
  "#basket-link-input",
  "#basket-link-save",
  "#basket-link-cancel",
  "#basket-link-hint",
  "#basket-single-hint",
  "#basket-hint",
  "#merge-summarize-button",
  "#merge-summarize-label",
  "#merge-view-result-button",
  "#merge-clear-button",
  "#result-card",
  "#result-source-label",
  "#result-text",
  "#result-time",
  "#result-link-row",
  "#result-link-display",
  "#result-link-state",
  "#result-link-edit",
  "#result-link-editor",
  "#result-link-input",
  "#result-link-save",
  "#result-link-cancel",
  "#result-link-hint",
  "#result-add-basket-button",
  "#copy-button",
  "#open-source-button",
  "#regenerate-button",
  "#send-feishu-button",
  "#feishu-feedback",
  "#feishu-stale-hint",
  "#evidence-summary",
  "#history-button",
  "#history-back-button",
  "#view-history",
  "#history-hint",
  "#history-list",
  "#history-clear-button"
];
const elements = Object.fromEntries(selectors.map((selector) => [selector, createElement()]));

// 长截图切段用到的 Canvas 与图片解码 mock：记录每段画布 drawImage 的参数，
// toBlob 返回带固定短 data URL 的假 Blob，再由 FileReader mock 转成 data URL。
const drawnSlices = [];
let closedBitmaps = 0;
function createCanvasMock() {
  const canvas = {
    width: 0,
    height: 0,
    lastSliceIndex: -1,
    getContext() {
      return {
        fillStyle: "",
        fillRect() {},
        drawImage(bitmap, sx, sy, sw, sh) {
          drawnSlices.push({ bitmap, sx, sy, sw, sh, canvasWidth: canvas.width, canvasHeight: canvas.height });
          canvas.lastSliceIndex = drawnSlices.length - 1;
        }
      };
    },
    toBlob(callback, mime) {
      callback({ type: mime, dataUrl: `data:${mime};base64,SLICE-${canvas.lastSliceIndex + 1}` });
    }
  };
  return canvas;
}

const XHS_NOTE_7 = "6a76029300000000250070c1";
const XHS_NOTE_8 = "6a76029300000000250070c2";
const XHS_NOTE_10 = "6a76029300000000250070ca";
const XHS_NOTE_11 = "6a76029300000000250070cb";
const XHS_NOTE_12 = "6a76029300000000250070cc";
const XHS_NOTE_13 = "6a76029300000000250070cd";
const XHS_NOTE_99 = "6ab3c400000000000200d10e";
const WEIBO_ID_9 = "RhJDvgyf3";
const pageUrlById = {
  7: `https://www.xiaohongshu.com/explore/${XHS_NOTE_7}?xsec_token=test-token`,
  8: `https://www.xiaohongshu.com/explore/${XHS_NOTE_8}?xsec_token=test-token-8`,
  9: `https://weibo.com/1257000310/${WEIBO_ID_9}`,
  10: `https://www.xiaohongshu.com/explore/${XHS_NOTE_10}?xsec_token=test-token-10`,
  11: `https://www.xiaohongshu.com/explore/${XHS_NOTE_11}?xsec_token=test-token-11`,
  12: `https://www.xiaohongshu.com/explore/${XHS_NOTE_12}?xsec_token=test-token-12`,
  13: `https://www.xiaohongshu.com/explore/${XHS_NOTE_13}?xsec_token=test-token-13`,
  99: `https://www.xiaohongshu.com/explore/${XHS_NOTE_99}?xsec_token=tok&xsec_source=app_share`
};
const noteIdById = {
  7: XHS_NOTE_7,
  8: XHS_NOTE_8,
  9: WEIBO_ID_9,
  10: XHS_NOTE_10,
  11: XHS_NOTE_11,
  12: XHS_NOTE_12,
  13: XHS_NOTE_13,
  99: XHS_NOTE_99
};
const sessionById = {
  7: "page-session-7",
  8: "page-session-8",
  9: "page-session-9",
  10: "page-session-10",
  11: "page-session-11",
  12: "page-session-12",
  13: "page-session-13",
  99: "page-session-99"
};
let activeTabIdMock = 7;
let tabsGetQueue = {};
const tabsUpdates = [];
const windowsUpdates = [];
let tabsActivatedListener = null;
let tabsRemovedListener = null;
let tabsUpdatedListener = null;
let runtimeListener = null;
const documentListeners = {};
const runtimeMessages = [];
const tabMessages = [];
let runtimeHandler = async () => ({ ok: true });
let tabHandler = async () => ({ ok: true });

function pageContextFor(tabId) {
  return {
    ok: true,
    tabId,
    pageSessionId: sessionById[tabId],
    pageUrl: pageUrlById[tabId],
    noteId: noteIdById[tabId]
  };
}

// 工作流广播的公共形态：noteTitle 是任务列表展示的标题
function workflowMessage(tabId, overrides = {}) {
  return {
    tabId,
    pageSessionId: sessionById[tabId],
    pageUrl: pageUrlById[tabId],
    noteId: noteIdById[tabId],
    noteTitle: `第${tabId}条帖文`,
    ...overrides
  };
}

function makeCapture(tabId, title, author) {
  const platform = tabId === 9 ? "weibo" : "xiaohongshu";
  return {
    source: { platform, noteId: noteIdById[tabId], url: pageUrlById[tabId] },
    note: { title, author },
    commentExport: { extractedTopLevelCount: 3 },
    media: { images: [] }
  };
}

function makeResult(text, extra = {}) {
  return {
    text,
    createdAt: Date.now(),
    historyId: `hist-${Math.random().toString(16).slice(2)}`,
    structured: { headline: "测试标题", eventSummary: "测试事件", opinionPoints: [] },
    evidence: { topLevelComments: 3, visibleReplies: 0, imagesFound: 0, imagesAnalyzed: 0, textModel: "test-model" },
    notification: null,
    ...extra
  };
}

const context = {
  chrome: {
    cookies: {
      get: async () => ({ name: "web_session", value: "logged-in-session" })
    },
    runtime: {
      onMessage: { addListener(listener) { runtimeListener = listener; } },
      openOptionsPage() {},
      sendMessage: async (message) => {
        runtimeMessages.push(message);
        return runtimeHandler(message);
      }
    },
    scripting: { executeScript: async () => [] },
    tabs: {
      query: async () => [{ id: activeTabIdMock, url: pageUrlById[activeTabIdMock] }],
      get: async (tabId) => {
        const queue = tabsGetQueue[tabId];
        const url = queue?.length ? queue.shift() : pageUrlById[tabId];
        return { id: tabId, url };
      },
      update: async (tabId, options) => {
        tabsUpdates.push({ tabId, options });
        return { id: tabId, windowId: 3 };
      },
      create: async (options) => {
        tabsUpdates.push({ tabId: "create", options });
        if (options.url && (options.url.includes("xhslink.cn") || options.url.includes(XHS_NOTE_99))) {
          void tabsActivatedListener({ tabId: 99 });
        }
        return { id: 99, windowId: 3 };
      },
      onActivated: { addListener(listener) { tabsActivatedListener = listener; } },
      onRemoved: { addListener(listener) { tabsRemovedListener = listener; } },
      onUpdated: { addListener(listener) { tabsUpdatedListener = listener; } },
      sendMessage: async (tabId, message) => {
        tabMessages.push({ tabId, message });
        return tabHandler(tabId, message);
      }
    },
    windows: {
      WINDOW_ID_NONE: -1,
      update: async (windowId, options) => { windowsUpdates.push({ windowId, options }); },
      onFocusChanged: { addListener() {} }
    }
  },
  document: {
    querySelector: (selector) => elements[selector] || null,
    createElement: (tag) => {
      if (tag === "canvas") return createCanvasMock();
      throw new Error(`Unexpected document.createElement: ${tag}`);
    },
    execCommand: () => true,
    addEventListener: (type, listener) => { documentListeners[type] = listener; }
  },
  createImageBitmap: async (file) => ({
    width: file.width,
    height: file.height,
    close() { closedBitmaps += 1; }
  }),
  navigator: { clipboard: { writeText: async () => {} } },
  console,
  Intl,
  URL,
  Date,
  Math,
  Promise,
  setTimeout,
  clearTimeout
};

vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
vm.runInContext(source, context, { filename: "panel.js" });

// 静态结构：旧单条/多条页签已删除，四个区块与结果卡的新控件都在
const panelHtml = fs.readFileSync(path.join(__dirname, "..", "panel.html"), "utf8");
assert.equal(typeof tabsUpdatedListener, "function", "面板应监听 chrome.tabs.onUpdated，跟随页签内跳转");
assert.doesNotMatch(panelHtml, /class="view-tabs"/);
assert.doesNotMatch(panelHtml, /id="(?:view-single|view-merge|shot-single-[^"]*|link-input|link-run|screenshot-url|merge-dropzone|screenshot-staging|screenshot-run|screenshot-input)"/);
for (const id of [
  "current-post-panel",
  "add-material-panel",
  "basket-panel",
  "result-card",
  "result-link-row",
  "result-add-basket-button",
  "link-choice",
  "material-staging",
  "shot-summarize-button",
  "shot-basket-button",
  "merge-view-result-button",
  "feishu-stale-hint"
]) {
  assert.match(panelHtml, new RegExp(`id="${id}"`), `panel.html 缺少 #${id}`);
}
// 面板的截图张数上限必须与后台一致：长截图切段后会按多张计算。
assert.match(source, /const SCREENSHOT_BATCH_LIMIT = 20;/, "面板应声明截图张数上限 20");
assert.match(fs.readFileSync(path.join(__dirname, "..", "service-worker.js"), "utf8"), /const MAX_SCREENSHOT_IMAGES = 20;/, "后台截图张数上限应与面板一致");
// 识别中的截图批次也占合并名额：面板的上限必须与后台一致
assert.match(source, /const MERGE_ITEM_LIMIT = 5;/, "面板应声明合并条目上限 5");
assert.match(fs.readFileSync(path.join(__dirname, "..", "service-worker.js"), "utf8"), /const MAX_MERGE_ITEMS = 5;/, "后台合并条目上限应与面板一致");
// 结果动作同一行：复制 → 加入清单 →（历史）打开原帖 → 重新生成图标
const actionOrder = ["copy-button", "result-add-basket-button", "open-source-button", "regenerate-button"]
  .map((id) => panelHtml.indexOf(`id="${id}"`));
assert.ok(actionOrder.every((index) => index > 0), "结果动作按钮缺失");
assert.ok(actionOrder.every((index, position) => position === 0 || index > actionOrder[position - 1]), "结果动作顺序不对");
assert.match(panelHtml, /id="regenerate-button"[^>]*title="重新生成"/);
assert.doesNotMatch(panelHtml, /id="regenerate-button"[^>]*>\s*重新生成/);
for (const [id, title] of [["result-link-save", "保存链接"], ["result-link-cancel", "取消编辑"]]) {
  assert.match(panelHtml, new RegExp(`id="${id}"[^>]*title="${title}"`), `#${id} 缺少悬停提示`);
  assert.doesNotMatch(panelHtml, new RegExp(`id="${id}"[^>]*>\\s*${title}`), `#${id} 不应是文字按钮`);
}

async function settle(rounds = 6) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function taskCount() {
  return (elements["#task-list"].innerHTML.match(/class="merge-item task-item"/g) || []).length;
}

async function switchChromeTab(tabId) {
  activeTabIdMock = tabId;
  await tabsActivatedListener({ tabId });
  await settle();
}

function setRuntime(handler) {
  runtimeMessages.length = 0;
  runtimeHandler = handler;
}

function setTabHandler(handler) {
  tabMessages.length = 0;
  tabHandler = handler;
}

function findRuntime(type) {
  return runtimeMessages.filter((message) => message.type === type);
}

function findTabMessage(type) {
  return tabMessages.filter((entry) => entry.message.type === type);
}

function delegationTarget({ rowSelector, row, buttonSelector, button }) {
  return {
    closest(selector) {
      if (rowSelector && selector === rowSelector) return row;
      if (buttonSelector && selector === buttonSelector) return button || {};
      return null;
    }
  };
}

function basketItem(id, title, { kind = "live_page", platform = "xiaohongshu", link = null, linkVerified = null, author = "甲" } = {}) {
  return {
    id,
    kind,
    platform,
    title,
    author,
    publishedDisplay: null,
    commentCount: 3,
    imageCount: 0,
    isVideo: false,
    hasUrl: true,
    link,
    linkVerified,
    addedAt: Date.now()
  };
}

(async () => {
  // 启动时的 GET_WORKFLOW：当前页签（7）有一条进行中的任务
  runtimeHandler = async (message) => {
    if (message.type === "XHS_AI_GET_WORKFLOW") {
      return {
        ok: true,
        workflow: workflowMessage(7, {
          status: "working",
          progress: { state: "working", title: "正在读取评论", detail: "已加载 17 条一级评论", percent: 10, count: 17 }
        })
      };
    }
    if (message.type === "XHS_AI_LIST_WORKFLOWS") return { ok: true, workflows: [] };
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket: [] };
    if (message.type === "XHS_AI_HISTORY_LIST") return { ok: true, items: [] };
    return { ok: true };
  };
  tabHandler = async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    throw new Error(`Unexpected tab message: ${message.type}`);
  };

  await settle(8);

  // —— 启动：合并概括区为空时也常驻一条窄提示，讲清用途 ——
  assert.equal(elements["#basket-panel"].hidden, false);
  assert.equal(elements["#basket-panel"].dataset.empty, "true");
  assert.equal(elements["#basket-count"].textContent, "0");
  assert.equal(elements["#basket-hint"].textContent, "同一事件的几条帖文（含截图）放进来，生成一份简报。");
  assert.equal(elements["#merge-clear-button"].hidden, true);
  assert.equal(elements["#merge-summarize-button"].hidden, true);
  assert.equal(elements["#basket-single-hint"].hidden, true);

  // —— 启动：恢复当前页签的进行中任务；当前帖文区块显示平台 ——
  assert.equal(elements["#extract-button"].disabled, true);
  assert.equal(elements[".button-label"].textContent, "正在处理…");
  assert.equal(elements["#status-title"].textContent, "正在读取评论");
  assert.equal(elements["#status-detail"].textContent, "已加载 17 条一级评论");
  assert.equal(elements["#status-count"].textContent, "17 / 50");
  assert.equal(elements["#result-card"].hidden, true);
  assert.equal(elements["#task-strip"].hidden, false);
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /第7条帖文/);
  assert.equal(elements["#current-post-badge"].textContent, "小红书");
  assert.equal(elements["#current-post-badge"].className, "merge-badge merge-badge-xhs");
  assert.equal(elements["#current-post-badge"].hidden, false);
  assert.equal(elements["#workspace"].hidden, false);

  // —— 第二个页签并行概括：任务条出现第二条，当前结果不受打扰 ——
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(8, {
      status: "working",
      progress: { state: "working", title: "正在撰写概括", detail: "正在综合证据撰写概括…", percent: 66 }
    })
  });
  assert.equal(taskCount(), 2);
  assert.match(elements["#task-list"].innerHTML, /第8条帖文/);
  assert.equal(elements["#status-title"].textContent, "正在读取评论");

  // —— 切到页签 8：焦点回到 tab，显示页签 8 的进度 ——
  await switchChromeTab(8);
  assert.equal(elements["#status-title"].textContent, "正在撰写概括");
  assert.equal(elements["#result-card"].hidden, true);
  assert.equal(elements["#regenerate-button"].disabled, true);

  // 页签 8 完成：结果落页签 8
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(8, {
      status: "done",
      capture: makeCapture(8, "第二条帖文", "乙"),
      result: makeResult("★ 第二条概括\n第二条正文。（小红书 https://example.com/8）"),
      progress: { state: "done", title: "概括完成", detail: "已按固定格式生成，可直接复制。", percent: 100 }
    })
  });
  await settle(2);
  assert.equal(taskCount(), 1);
  assert.equal(elements["#result-card"].hidden, false);
  assert.match(elements["#result-text"].value, /第二条概括/);
  assert.equal(elements["#result-source-label"].textContent, "当前页签");
  // 提取完成后只保留平台徽标，不在按钮上方重复渲染标题/正文
  assert.equal(elements["#current-post-label"].hidden, true);
  assert.equal(elements["#current-post-label"].textContent, "");
  assert.equal(elements["#status-title"].textContent, "概括完成");
  assert.equal(elements["#status-count"].textContent, "100%");
  assert.equal(elements["#result-add-basket-button"].textContent, "加入合并");
  assert.match(elements["#result-link-display"].textContent, /xiaohongshu\.com\/explore\//);
  assert.equal(elements["#extract-button"].disabled, false);

  // —— 切回页签 7：显示页签 7 自己的进度，页签 8 的结果不带过来 ——
  await switchChromeTab(7);
  assert.equal(elements["#status-title"].textContent, "正在读取评论");
  assert.equal(elements["#result-card"].hidden, true);

  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(7, {
      status: "done",
      capture: makeCapture(7, "第一条帖文", "甲"),
      result: makeResult("★ 第一条概括\n第一条正文。（小红书 https://example.com/7）"),
      progress: { state: "done", title: "概括完成", detail: "已按固定格式生成，可直接复制。", percent: 100 }
    })
  });
  assert.equal(elements["#extract-button"].disabled, false);
  assert.equal(elements[".button-label"].textContent, "提取并概括");
  assert.equal(elements["#result-card"].hidden, false);
  assert.match(elements["#result-text"].value, /第一条概括/);
  assert.doesNotMatch(elements["#result-text"].value, /第二条概括/);
  assert.equal(elements["#current-post-label"].hidden, true);
  assert.equal(taskCount(), 0);
  assert.equal(elements["#task-strip"].hidden, true);

  // —— 任务条点击：跳到对应 Chrome 页签并聚焦其窗口 ——
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(9, {
      status: "working",
      progress: { state: "working", title: "正在读取帖文", detail: "通过微博接口获取正文、互动数和媒体资源", percent: 5 }
    })
  });
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /merge-badge-weibo/);
  await elements["#task-list"].listeners.click({
    target: { closest: (selector) => selector === ".task-item" ? { dataset: { key: "page:9" } } : null }
  });
  await settle();
  assert.equal(tabsUpdates.length, 1);
  assert.equal(tabsUpdates[0].tabId, 9);
  assert.equal(tabsUpdates[0].options.active, true);
  assert.equal(windowsUpdates.length, 1);
  assert.equal(windowsUpdates[0].options.focused, true);

  // 页签 9 关闭：任务条立即清理，不留死条目
  await tabsRemovedListener(9);
  assert.equal(taskCount(), 0);
  assert.equal(elements["#task-strip"].hidden, true);

  // —— v0.24.0 停止任务：任务条每行带停止按钮，通知内容脚本与后台中止，不留结果 ——
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_CANCEL_TASK") return { ok: true, cancelled: 1 };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_CANCEL_CAPTURE") return { ok: true, cancelled: true };
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(8, {
      status: "working",
      progress: { state: "working", title: "正在撰写概括", detail: "正在综合证据撰写概括…", percent: 66 }
    })
  });
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /class="merge-remove task-stop"[^>]*title="停止这个任务，不生成结果"/);
  tabsUpdates.length = 0;
  await elements["#task-list"].listeners.click({
    stopPropagation() {},
    target: {
      closest: (selector) => {
        if (selector === ".task-item") return { dataset: { key: "page:8" } };
        if (selector === ".task-stop") return {};
        return null;
      }
    }
  });
  await settle();
  assert.equal(tabsUpdates.length, 0, "点停止不应跳转页签");
  assert.deepEqual(findTabMessage("XHS_CANCEL_CAPTURE").map((entry) => entry.tabId), [8]);
  assert.deepEqual(findRuntime("XHS_AI_CANCEL_TASK").map((message) => message.key), ["page:8"]);
  assert.match(elements["#task-list"].innerHTML, /task-stop" type="button" disabled title="正在停止"/);
  assert.doesNotMatch(elements["#task-list"].innerHTML, /merge-item-meta/, "任务条行尾只放停止按钮，不再显示进度数字");
  assert.match(elements["#task-list"].innerHTML, /data-stopping="true"/);
  // 内容脚本按停止上报后，任务条撤掉这一行，页签状态显示「已停止」
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(8, {
      status: "cancelled",
      progress: { state: "cancelled", title: "已停止", detail: "已停止这次概括，没有生成结果。", percent: 0 }
    })
  });
  assert.equal(taskCount(), 0);
  await switchChromeTab(8);
  assert.equal(elements["#status-title"].textContent, "已停止");
  assert.equal(elements["#status-card"].dataset.state, "cancelled");
  assert.equal(elements["#extract-button"].disabled, false);
  await switchChromeTab(7);

  // —— 加入清单路径一：已有 capture 直接 MERGE_ADD，不重新采集 ——
  let basket = [];
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_ADD") {
      const id = `note:${message.payload.source.noteId}`;
      const item = basketItem(id, message.payload.note.title, { link: message.payload.source.url });
      basket = basket.filter((entry) => entry.id !== id).concat(item);
      return { ok: true, replaced: false, basket };
    }
    if (message.type === "XHS_AI_MERGE_REMOVE") {
      basket = basket.filter((entry) => entry.id !== message.id);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_CLEAR") {
      basket = [];
      return { ok: true, basket };
    }
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_FOR_MERGE") throw new Error("已有采集数据时不应重新采集");
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  await switchChromeTab(7);
  await elements["#merge-add-button"].listeners.click();
  await settle();
  assert.equal(findRuntime("XHS_AI_MERGE_ADD").length, 1);
  assert.equal(findRuntime("XHS_AI_MERGE_ADD")[0].payload.note.title, "第一条帖文");
  assert.equal(findTabMessage("XHS_CAPTURE_FOR_MERGE").length, 0);
  assert.equal(elements["#basket-panel"].hidden, false);
  assert.equal(elements["#basket-count"].textContent, "1");
  assert.equal(elements["#basket-panel"].dataset.empty, "false");
  assert.match(elements["#basket-hint"].textContent, /链接可随时补到任意一条上/);
  assert.equal(elements["#merge-clear-button"].hidden, false);
  // 当前帖文已在合并里：按钮标明状态并置灰
  assert.equal(elements["#merge-add-button"].textContent, "✓ 已在合并里");
  assert.equal(elements["#merge-add-button"].disabled, true);
  assert.match(elements["#merge-list"].innerHTML, /第一条帖文/);
  assert.equal(elements["#basket-single-hint"].hidden, false);
  assert.equal(elements["#merge-summarize-button"].hidden, true);
  assert.equal(elements["#result-add-basket-button"].textContent, "✓ 已在合并里");
  assert.equal(elements["#result-add-basket-button"].disabled, true);

  // —— 痛点 2：页签 8 的结果直接加入清单，清单出现合并入口 ——
  await switchChromeTab(8);
  await elements["#result-add-basket-button"].listeners.click();
  await settle();
  assert.equal(elements["#basket-count"].textContent, "2");
  assert.equal(elements["#merge-summarize-button"].hidden, false);
  assert.equal(elements["#merge-summarize-label"].textContent, "合并概括（2 条）");
  assert.equal(elements["#result-add-basket-button"].textContent, "✓ 已在合并里");

  // —— 合并概括：焦点切到 merge，结果顶部标注来源 ——
  let resolveMerge;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return new Promise((resolve) => { resolveMerge = resolve; });
    }
    return { ok: true };
  });
  const mergeClick = elements["#merge-summarize-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "正在合并概括");
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /merge-badge-merge/);
  assert.equal(elements["#merge-summarize-button"].disabled, true);
  assert.equal(elements["#extract-button"].disabled, false);
  resolveMerge({
    ok: true,
    result: makeResult("★ 合并概括测试\n9月10日，甲发帖。（小红书 https://example.com/a）", {
      postCount: 2,
      merged: true,
      itemIds: [`note:${XHS_NOTE_7}`, `note:${XHS_NOTE_8}`]
    })
  });
  await mergeClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "合并概括完成");
  assert.equal(elements["#result-source-label"].textContent, "合并 2 条");
  assert.match(elements["#result-text"].value, /合并概括测试/);
  assert.equal(elements["#result-link-row"].hidden, true);
  assert.equal(elements["#result-add-basket-button"].hidden, true);
  assert.equal(taskCount(), 0);

  // —— v0.24.0 停止合并概括：后台按 merge 键中断模型请求，回复 cancelled；状态显示「已停止」，旧结果不被覆盖 ——
  let rejectStoppedMerge;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return new Promise((resolve) => { rejectStoppedMerge = () => resolve({ ok: false, error: "任务已停止。", cancelled: true }); });
    }
    if (message.type === "XHS_AI_CANCEL_TASK") {
      rejectStoppedMerge();
      return { ok: true, cancelled: 1 };
    }
    return { ok: true };
  });
  const stoppedMergeClick = elements["#regenerate-button"].listeners.click();
  await settle();
  assert.equal(taskCount(), 1);
  await elements["#task-list"].listeners.click({
    target: {
      closest: (selector) => {
        if (selector === ".task-item") return { dataset: { key: "merge" } };
        if (selector === ".task-stop") return {};
        return null;
      }
    }
  });
  await stoppedMergeClick;
  await settle();
  assert.deepEqual(findRuntime("XHS_AI_CANCEL_TASK").map((message) => message.key), ["merge"]);
  assert.equal(findTabMessage("XHS_CANCEL_CAPTURE").length, 0, "合并任务不涉及页签");
  assert.equal(taskCount(), 0);
  assert.equal(elements["#status-title"].textContent, "已停止");
  assert.match(elements["#status-detail"].textContent, /合并概括/);
  assert.match(elements["#result-text"].value, /合并概括测试/);

  // 合并焦点下重新生成走合并概括
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return { ok: true, result: makeResult("★ 合并概括测试\n9月10日，甲再次发帖。（小红书 https://example.com/a）", { postCount: 2, merged: true, itemIds: [`note:${XHS_NOTE_7}`, `note:${XHS_NOTE_8}`] }) };
    }
    return { ok: true };
  });
  await elements["#regenerate-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "重新生成完成");
  assert.match(elements["#result-text"].value, /再次发帖/);

  // —— 切回页签 7：显示页签自己的结果；清单区提供「查看合并结果」入口 ——
  await switchChromeTab(7);
  assert.equal(elements["#result-source-label"].textContent, "当前页签");
  assert.match(elements["#result-text"].value, /第一条概括/);
  assert.doesNotMatch(elements["#result-text"].value, /合并概括测试/);
  assert.equal(elements["#result-link-row"].hidden, false);
  assert.equal(elements["#merge-view-result-button"].hidden, false);
  assert.equal(elements["#merge-view-result-button"].textContent, "查看合并结果");
  const mergeSummarizeCallsBeforeView = findRuntime("XHS_AI_MERGE_SUMMARIZE").length;
  await elements["#merge-view-result-button"].listeners.click();
  await settle();
  assert.equal(elements["#result-source-label"].textContent, "合并 2 条");
  assert.match(elements["#result-text"].value, /再次发帖/);
  assert.equal(findRuntime("XHS_AI_MERGE_SUMMARIZE").length, mergeSummarizeCallsBeforeView);
  assert.equal(elements["#merge-view-result-button"].hidden, true);
  await switchChromeTab(8);
  await switchChromeTab(7);

  // —— 页签级重新生成：只锁页签按钮，任务条同步 ——
  let resolveRegenerate;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      assert.equal(tabId, 7);
      assert.equal(message.force, true);
      return new Promise((resolve) => { resolveRegenerate = resolve; });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  const regenerateClick = elements["#regenerate-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "正在重新生成");
  assert.equal(elements["#extract-button"].disabled, true);
  assert.equal(elements["#regenerate-button"].disabled, true);
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /第一条帖文/);
  resolveRegenerate({
    ok: true,
    result: makeResult("★ 第一条概括（新版本）\n第一条正文二。（小红书 https://example.com/7）"),
    capture: makeCapture(7, "第一条帖文", "甲")
  });
  await regenerateClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "重新生成完成");
  assert.match(elements["#result-text"].value, /新版本/);
  assert.equal(taskCount(), 0);
  assert.equal(elements["#extract-button"].disabled, false);

  // —— 并发不回退：页签任务与合并任务同时跑，各自只锁自己的按钮 ——
  let resolveConcurrentRegenerate;
  let resolveConcurrentMerge;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return new Promise((resolve) => { resolveConcurrentMerge = resolve; });
    }
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      return new Promise((resolve) => { resolveConcurrentRegenerate = resolve; });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  const concurrentRegenerateClick = elements["#regenerate-button"].listeners.click();
  await settle();
  const concurrentMergeClick = elements["#merge-summarize-button"].listeners.click();
  await settle();
  assert.equal(taskCount(), 2);
  assert.equal(elements["#status-title"].textContent, "正在合并概括");
  assert.equal(elements["#extract-button"].disabled, true);
  assert.equal(elements["#merge-add-button"].disabled, true);
  assert.equal(elements["#merge-summarize-button"].disabled, true);
  // 切到另一个页签：焦点回到 tab，页签 8 的按钮不被页签 7/合并任务锁住
  await switchChromeTab(8);
  assert.equal(elements["#status-title"].textContent, "已加入合并");
  assert.equal(elements["#extract-button"].disabled, false);
  assert.equal(elements["#merge-summarize-button"].disabled, true);
  assert.equal(taskCount(), 2);
  resolveConcurrentMerge({
    ok: true,
    result: makeResult("★ 并行合并\n并行合并正文。（小红书 https://example.com/parallel）", {
      postCount: 2,
      merged: true,
      itemIds: [`note:${XHS_NOTE_7}`, `note:${XHS_NOTE_8}`]
    })
  });
  await concurrentMergeClick;
  await settle();
  assert.equal(taskCount(), 1);
  assert.match(elements["#result-text"].value, /第二条概括/);
  resolveConcurrentRegenerate({
    ok: true,
    result: makeResult("★ 第一条概括（并行版）\n并行重新生成。（小红书 https://example.com/7）"),
    capture: makeCapture(7, "第一条帖文", "甲")
  });
  await concurrentRegenerateClick;
  await settle();
  assert.equal(taskCount(), 0);

  // —— 截图入口：一份暂存列表，两个提交动作 ——
  context.FileReader = class {
    readAsDataURL(file) {
      this.result = file.dataUrl;
      this.onload();
    }
  };
  function makeDataTransferEvent(clipboard) {
    return {
      clipboardData: clipboard,
      dataTransfer: clipboard,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }
    };
  }

  const shotPayload = {
    source: { platform: "xiaohongshu", noteId: null, url: null, origin: "user_screenshot", screenshotId: "shot-test-1" },
    note: { title: "截图帖文", author: "截图作者" },
    commentExport: { extractedTopLevelCount: 2 },
    media: { images: [] }
  };
  elements["#material-file-input"].files = [{ name: "shot.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.equal(elements["#material-staging"].hidden, false);
  assert.equal(elements["#material-shot-actions"].hidden, false);
  assert.match(elements["#shot-summarize-button"].textContent, /识别这张截图并概括/);
  assert.match(elements["#shot-basket-button"].textContent, /识别这张截图并加入合并/);

  let resolveShotSummarize;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_RECOGNIZE") {
      // 截图原样上传：data URL 与暂存的文件内容逐字一致，不再缩放转码
      assert.equal(message.images.join(","), "data:image/png;base64,QUJD");
      return { ok: true, payload: shotPayload, warnings: [], dateNotice: "发帖日期按上传当天换算为 10月26日" };
    }
    if (message.type === "XHS_AI_SUMMARIZE") {
      assert.equal(message.payload.source.origin, "user_screenshot");
      return new Promise((resolve) => { resolveShotSummarize = resolve; });
    }
    if (message.type === "XHS_AI_MERGE_ADD") {
      const item = basketItem(`shot:${shotPayload.source.screenshotId}`, "截图帖文", { kind: "user_screenshot", link: null });
      basket = basket.concat(item);
      return { ok: true, replaced: false, basket };
    }
    return { ok: true };
  });
  const shotClick = elements["#shot-summarize-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "正在撰写概括");
  assert.equal(elements["#result-card"].hidden, true);
  assert.equal(taskCount(), 1);
  assert.match(elements["#task-list"].innerHTML, /merge-badge-shot/);
  assert.equal(elements["#extract-button"].disabled, false);
  resolveShotSummarize({
    ok: true,
    result: makeResult("★ 截图帖文事件\n据截图整理。（原帖已删除，内容据用户上传截图整理）")
  });
  await shotClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "截图概括完成");
  // 相对时间换算提示出现在状态区
  assert.match(elements["#status-detail"].textContent, /发帖日期按上传当天换算为 10月26日/);
  assert.match(elements["#result-text"].value, /截图帖文事件/);
  assert.equal(elements["#result-source-label"].textContent, "截图");
  assert.equal(elements["#material-staging"].hidden, true);
  assert.equal(elements["#result-link-display"].textContent, "＋补充链接");
  assert.equal(elements["#result-add-basket-button"].textContent, "加入合并");

  // 截图结果的「加入清单」复用 payload
  await elements["#result-add-basket-button"].listeners.click();
  await settle();
  assert.equal(elements["#basket-count"].textContent, "3");
  assert.equal(findRuntime("XHS_AI_MERGE_ADD").length, 1);
  assert.equal(findRuntime("XHS_AI_MERGE_ADD")[0].payload.source.origin, "user_screenshot");
  assert.equal(elements["#result-add-basket-button"].textContent, "✓ 已在合并里");

  // 截图结果补链接：只校验网址合法，随后可清空回到“原帖已删除”
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source };
      if (message.givenUrl) source.givenUrl = message.givenUrl;
      else delete source.givenUrl;
      delete source.givenUrlVerified;
      const suffix = message.givenUrl
        ? `（小红书 ${message.givenUrl}）`
        : "（原帖已删除，内容据用户上传截图整理）";
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: `★ 截图帖文事件\n据截图整理。${suffix}` }
      };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl || null, linkVerified: null }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  elements["#result-link-edit"].listeners.click();
  elements["#result-link-input"].value = "https://xhslink.cn/o/shot-link";
  await elements["#result-link-save"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 1);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, "https://xhslink.cn/o/shot-link");
  assert.equal(findRuntime("XHS_AI_RELINK")[0].verified, false);
  assert.match(elements["#result-text"].value, /xhslink\.cn\/o\/shot-link/);
  assert.equal(elements["#result-link-state"].hidden, true);
  elements["#result-link-edit"].listeners.click();
  elements["#result-link-input"].value = "";
  await elements["#result-link-save"].listeners.click();
  await settle(10);
  assert.match(elements["#result-text"].value, /原帖已删除，内容据用户上传截图整理/);

  // 统一暂存列表的「识别并加入合并」：点下去截图立刻搬进合并概括成「识别中」占位条目，
  // 暂存区马上空出来，几批截图可以同时识别
  const shotAddResolvers = [];
  const XHS_NOTE_UNKNOWN = "6ab3c400000000000200d1ff";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_ADD") {
      return new Promise((resolve) => { shotAddResolvers.push(resolve); });
    }
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_UNKNOWN, resolvedUrl: `https://www.xiaohongshu.com/explore/${XHS_NOTE_UNKNOWN}` };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((entry) => entry.id === message.id ? { ...entry, link: message.givenUrl } : entry);
      return { ok: true, basket, linkChange: null };
    }
    return { ok: true };
  });
  documentListeners.paste(makeDataTransferEvent({
    files: [{ name: "paste-1.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }]
  }));
  await settle();
  documentListeners.paste(makeDataTransferEvent({
    files: [{ name: "paste-2.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }]
  }));
  await settle();
  assert.match(elements["#shot-basket-button"].textContent, /识别这 2 张截图并加入合并/);
  assert.equal(elements["#staging-link"].hidden, false);
  assert.match(elements["#staging-link-value"].textContent, /未添加/);
  await elements["#shot-basket-button"].listeners.click();
  await settle();
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD").length, 1);
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD")[0].images.length, 2);
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD")[0].sourceUrl, undefined);
  // 点击的同时：暂存区清空，合并概括里多出一条识别中的占位条目，合并按钮先置灰
  assert.equal(elements["#material-staging"].hidden, true);
  assert.equal(elements["#staging-link"].hidden, true);
  assert.match(elements["#merge-list"].innerHTML, /data-pending-id="pending-1"[^>]*data-state="working"/);
  assert.match(elements["#merge-list"].innerHTML, /识别中…/);
  assert.equal(elements["#basket-count"].textContent, "4");
  assert.equal(elements["#merge-summarize-button"].disabled, true);
  assert.equal(elements["#basket-single-hint"].hidden, false);
  assert.match(elements["#basket-single-hint"].textContent, /还有 1 条截图在识别/);
  assert.match(elements["#task-list"].innerHTML, /识别截图加入合并/);
  assert.match(elements["#material-feedback"].textContent, /已放进合并概括，正在识别/);

  // 第一批还在识别时可以接着提交第二批：两个请求同时在跑
  documentListeners.paste(makeDataTransferEvent({
    files: [{ name: "paste-3.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }]
  }));
  await settle();
  assert.equal(elements["#shot-basket-button"].disabled, false);
  await elements["#shot-basket-button"].listeners.click();
  await settle();
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD").length, 2);
  assert.match(elements["#merge-list"].innerHTML, /data-pending-id="pending-2"/);
  assert.equal(elements["#basket-count"].textContent, "5");
  assert.match(elements["#basket-single-hint"].textContent, /还有 2 条截图在识别/);

  // 识别中贴链接：对不上已有帖文时不直接当新帖打开，列出没链接的截图（含识别中的批次）让用户选
  const tabCreatesBeforeShotLink = tabsUpdates.filter((update) => update.tabId === "create").length;
  elements["#material-input"].value = "原帖 https://xhslink.cn/o/late-link";
  await elements["#material-link-button"].listeners.click();
  await settle();
  assert.equal(elements["#link-choice"].hidden, false);
  assert.match(elements["#link-choice-title"].textContent, /是下面截图帖文的原帖链接吗/);
  assert.match(elements["#link-choice-options"].innerHTML, /data-choice="pending:pending-1"/);
  assert.match(elements["#link-choice-options"].innerHTML, /都不是，作为新帖打开/);
  assert.equal(tabsUpdates.filter((update) => update.tabId === "create").length, tabCreatesBeforeShotLink);
  await elements["#link-choice-options"].listeners.click({
    target: { closest: (selector) => selector === "[data-choice]" ? { dataset: { choice: "pending:pending-1" } } : null }
  });
  await settle();
  assert.equal(elements["#link-choice"].hidden, true);
  assert.equal(elements["#material-input"].value, "");
  assert.match(elements["#merge-list"].innerHTML, /late-link/);
  assert.match(elements["#material-feedback"].textContent, /识别完会自动补上/);

  // 第二批识别失败：占位条目变红，给出重试与放回暂存区
  shotAddResolvers[1]({ ok: false, error: "模型请求失败：image too large" });
  await settle();
  assert.match(elements["#merge-list"].innerHTML, /data-pending-id="pending-2"[^>]*data-state="error"/);
  assert.match(elements["#merge-list"].innerHTML, /识别失败/);
  assert.match(elements["#merge-list"].innerHTML, /data-pending-action="retry"/);
  assert.match(elements["#merge-list"].innerHTML, /data-pending-action="restore"/);
  assert.match(elements["#material-feedback"].textContent, /有一批截图识别失败/);
  assert.match(elements["#basket-single-hint"].textContent, /还有 1 条截图在识别/);

  // 第一批识别成功：占位条目换成正常条目，识别期间补的链接按普通补链接写进去
  basket = basket.concat(basketItem("shot:shot-test-2", "粘贴截图", { kind: "user_screenshot" }));
  shotAddResolvers[0]({ ok: true, id: "shot:shot-test-2", basket, warnings: [] });
  await settle(10);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK").length, 1);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].id, "shot:shot-test-2");
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].givenUrl, "https://xhslink.cn/o/late-link");
  assert.doesNotMatch(elements["#merge-list"].innerHTML, /pending-1/);
  assert.match(elements["#merge-list"].innerHTML, /粘贴截图/);
  assert.match(elements["#material-feedback"].textContent, /截图已识别并加入合并.*识别期间补的链接已带上/);
  assert.equal(elements["#basket-count"].textContent, "5");
  assert.match(elements["#basket-single-hint"].textContent, /有 1 条截图识别失败/);
  assert.equal(elements["#merge-summarize-button"].disabled, true);

  // 重试：同一批截图再发一次
  const clickPending = (pendingId, action) => elements["#merge-list"].listeners.click({
    target: {
      closest: (selector) => {
        if (selector === ".basket-item") return { dataset: { pendingId } };
        if (selector === "[data-pending-action]") return { dataset: { pendingAction: action } };
        return null;
      }
    }
  });
  clickPending("pending-2", "retry");
  await settle();
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD").length, 3);
  assert.match(elements["#merge-list"].innerHTML, /data-pending-id="pending-2"[^>]*data-state="working"/);
  shotAddResolvers[2]({ ok: false, error: "截图识别失败。" });
  await settle();
  // 放回暂存区：截图回到暂存区，占位条目消失，合并按钮恢复
  clickPending("pending-2", "restore");
  await settle();
  assert.equal(elements["#material-staging"].hidden, false);
  assert.doesNotMatch(elements["#merge-list"].innerHTML, /pending-2/);
  assert.equal(elements["#basket-count"].textContent, "4");
  assert.equal(elements["#basket-single-hint"].hidden, true);
  assert.equal(elements["#merge-summarize-button"].disabled, false);
  const restoredIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(restoredIds.length, 1);
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: restoredIds[0] } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);

  // 纯文本粘贴不拦截；非图片拖入被拦下但不进暂存区
  const textPasteEvent = makeDataTransferEvent({ files: [] });
  documentListeners.paste(textPasteEvent);
  assert.equal(textPasteEvent.defaultPrevented, false);
  const nonImageDropEvent = makeDataTransferEvent({
    types: ["Files"],
    files: [{ name: "notes.txt", type: "text/plain", size: 10 }]
  });
  documentListeners.drop(nonImageDropEvent);
  await settle();
  assert.equal(nonImageDropEvent.defaultPrevented, true);
  assert.equal(elements["#material-staging"].hidden, true);

  // 暂存区有截图时贴入小红书链接：先问是不是截图的原帖链接；选了才挂到暂存卡上，提交时只认挂着的链接
  elements["#material-file-input"].files = [{ name: "shot-link.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  let resolveShotWithLink;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_RECOGNIZE") return { ok: true, payload: shotPayload, warnings: [] };
    if (message.type === "XHS_AI_SUMMARIZE") {
      return new Promise((resolve) => { resolveShotWithLink = resolve; });
    }
    return { ok: true };
  });
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.equal(elements["#link-choice"].hidden, true);
  elements["#material-input"].value = "备份 https://xhslink.cn/o/shot-with-link 备用";
  elements["#material-input"].listeners.input();
  await settle();
  assert.equal(elements["#link-choice"].hidden, false);
  assert.equal(elements["#link-choice-title"].textContent, "这条链接是：");
  assert.match(elements["#link-choice-options"].innerHTML, /data-choice="shot-stage"[^>]*>下面这组截图的原帖链接/);
  assert.match(elements["#link-choice-options"].innerHTML, /另一条帖文，识别它/);
  await elements["#link-choice-options"].listeners.click({
    target: { closest: (selector) => selector === "[data-choice]" ? { dataset: { choice: "shot-stage" } } : null }
  });
  await settle();
  assert.equal(elements["#link-choice"].hidden, true);
  assert.equal(elements["#material-input"].value, "");
  assert.match(elements["#staging-link-value"].textContent, /xhslink\.cn\/o\/shot-with-link/);
  assert.equal(elements["#staging-link"].dataset.empty, "false");
  assert.equal(elements["#staging-link-remove"].hidden, false);
  const shotWithLinkClick = elements["#shot-summarize-button"].listeners.click();
  await settle();
  const shotWithLinkCalls = findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE").length;
  assert.equal(shotWithLinkCalls >= 1, true);
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE")[shotWithLinkCalls - 1].sourceUrl, "https://xhslink.cn/o/shot-with-link");
  resolveShotWithLink({ ok: true, result: makeResult("★ 链接截图事件\n据截图整理。（小红书 https://xhslink.cn/o/shot-with-link）") });
  await shotWithLinkClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "截图概括完成");
  assert.equal(elements["#staging-link"].hidden, true);

  // 先贴链接、后加截图：加完截图也会问；回车识别时同样先问，不会把截图的原帖当新帖打开
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_ADD") return { ok: true, id: "shot:link-first", basket, warnings: [] };
    return { ok: true };
  });
  elements["#material-input"].value = "https://xhslink.cn/o/link-first";
  elements["#material-input"].listeners.input();
  assert.equal(elements["#link-choice"].hidden, true);
  elements["#material-file-input"].files = [{ name: "shot-first.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.equal(elements["#link-choice"].hidden, false);
  assert.equal(elements["#link-choice-title"].textContent, "这条链接是：");
  await elements["#material-input"].listeners.keydown({ key: "Enter", preventDefault() {} });
  await settle();
  assert.equal(findRuntime("XHS_AI_RESOLVE_LINK").length, 0);
  assert.equal(elements["#link-choice"].hidden, false);
  await elements["#link-choice-options"].listeners.click({
    target: { closest: (selector) => selector === "[data-choice]" ? { dataset: { choice: "shot-stage" } } : null }
  });
  await settle();
  // 移除截图会把挂着的链接放回输入框，不悄悄丢掉
  const linkFirstIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: linkFirstIds[0] } } : null }
  });
  assert.equal(elements["#material-input"].value, "https://xhslink.cn/o/link-first");
  assert.match(elements["#material-feedback"].textContent, /原帖链接放回了输入框/);
  elements["#material-file-input"].files = [{ name: "shot-first.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  await elements["#link-choice-options"].listeners.click({
    target: { closest: (selector) => selector === "[data-choice]" ? { dataset: { choice: "shot-stage" } } : null }
  });
  await settle();
  await elements["#shot-basket-button"].listeners.click();
  assert.match(elements["#merge-list"].innerHTML, /link-first/);
  await settle(10);
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_ADD")[0].sourceUrl, "https://xhslink.cn/o/link-first");
  assert.match(elements["#material-feedback"].textContent, /已带上原帖链接/);
  assert.doesNotMatch(elements["#merge-list"].innerHTML, /data-pending-id/);

  // 输入框里是微博链接时截图提交不带 sourceUrl：截图管线只覆盖小红书
  const weiboInInput = "微博 https://weibo.com/1257000310/RhJDvgyf3";
  elements["#material-input"].value = weiboInInput;
  elements["#material-file-input"].files = [{ name: "shot-weibo.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  let resolveShotWeiboLink;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_RECOGNIZE") return { ok: true, payload: shotPayload, warnings: [] };
    if (message.type === "XHS_AI_SUMMARIZE") {
      return new Promise((resolve) => { resolveShotWeiboLink = resolve; });
    }
    return { ok: true };
  });
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.equal(elements["#link-choice"].hidden, true);
  const shotWeiboLinkClick = elements["#shot-summarize-button"].listeners.click();
  await settle();
  const shotWeiboLinkCalls = findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE").length;
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE")[shotWeiboLinkCalls - 1].sourceUrl, undefined);
  resolveShotWeiboLink({ ok: true, result: makeResult("★ 微博截图事件\n据截图整理。（原帖已删除，内容据用户上传截图整理）") });
  await shotWeiboLinkClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "截图概括完成");
  assert.equal(elements["#material-input"].value, weiboInInput);

  // 图片模型拒收大图时：接口原始报错透出，并提示把长截图拆开重传
  elements["#material-file-input"].files = [{ name: "reject.png", type: "image/png", size: 1000, dataUrl: "data:image/png;base64,QUJD" }];
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_RECOGNIZE") {
      return { ok: false, error: "模型请求失败：image width/height ratio out of range" };
    }
    return { ok: true };
  });
  await elements["#material-file-input"].listeners.change();
  await settle();
  const rejectClick = elements["#shot-summarize-button"].listeners.click();
  await rejectClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "截图识别失败");
  assert.match(elements["#status-detail"].textContent, /模型请求失败：image width\/height ratio out of range/);
  assert.match(elements["#status-detail"].textContent, /可把长截图拆成几张再上传/);
  // 失败的截图保留在暂存区，不静默丢弃
  assert.equal(elements["#material-staging"].hidden, false);

  // 本批 data URL 总长超过扩展消息安全上限（32 MB）时，发送前直接拦下
  const recognizeCallsBefore = findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE").length;
  const oversizedDataUrl = `data:image/png;base64,${"A".repeat(33 * 1024 * 1024)}`;
  elements["#material-file-input"].files = [{ name: "big.png", type: "image/png", size: 1000, dataUrl: oversizedDataUrl }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  const oversizedClick = elements["#shot-summarize-button"].listeners.click();
  await oversizedClick;
  await settle();
  assert.equal(elements["#status-title"].textContent, "截图识别失败");
  assert.match(elements["#status-detail"].textContent, /截图总体积过大，请分批识别/);
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE").length, recognizeCallsBefore);

  // 清理暂存区里两批失败遗留的截图，恢复到空暂存状态
  const stagedIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(stagedIds.length, 2);
  for (const id of stagedIds) {
    elements["#material-staging"].listeners.click({
      target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id } } : null }
    });
  }
  assert.equal(elements["#material-staging"].hidden, true);

  // —— 链接自动识别：短链命中当前页签结果，只换链接不调用模型 ——
  const shortLink7 = "https://xhslink.cn/o/note7short";
  let basketLink = "https://xhslink.cn/o/note7short";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_7, resolvedUrl: pageUrlById[7] };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      const payload = { ...message.payload, source };
      return {
        ok: true,
        payload,
        result: { ...message.result, text: `★ 第一条概括\n第一条正文。（小红书 ${message.givenUrl}）` }
      };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  await switchChromeTab(8);
  await switchChromeTab(7);
  elements["#material-input"].value = `分享文案 ${shortLink7} 快看看`;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_RELINK").length >= 1, true);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, shortLink7);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].tabId, 7);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].pageSessionId, "page-session-7");
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK").length >= 1, true);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].id, `note:${XHS_NOTE_7}`);
  assert.match(elements["#result-text"].value, /xhslink\.cn\/o\/note7short/);
  assert.equal(elements["#material-feedback"].textContent, "链接已更新。");
  assert.equal(findRuntime("XHS_AI_MERGE_SUMMARIZE").length, 0);
  assert.equal(elements["#material-input"].value, "");

  // 短链只命中清单中的另一条：只更新清单，不动当前页签结果
  const shortLink8 = "https://xhslink.cn/o/note8short";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_8, resolvedUrl: pageUrlById[8] };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  elements["#material-input"].value = shortLink8;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK").length >= 1, true);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].id, `note:${XHS_NOTE_8}`);
  assert.doesNotMatch(elements["#result-text"].value, /note8short/);

  // 解析失败：内联选择列表包含当前帖文、清单每条（含截图）与新帖
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") return { ok: true, platform: "xiaohongshu", noteId: null, resolvedUrl: "https://www.xiaohongshu.com/login", landing: "www.xiaohongshu.com/login" };
    return { ok: true };
  });
  elements["#material-input"].value = "https://xhslink.cn/o/risk-control";
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(elements["#link-choice"].hidden, false);
  assert.match(elements["#link-choice-options"].innerHTML, /当前帖文/);
  assert.match(elements["#link-choice-options"].innerHTML, /截图/);
  assert.match(elements["#link-choice-options"].innerHTML, /作为新帖打开/);
  assert.match(elements["#material-feedback"].textContent, /短链落到 www\.xiaohongshu\.com\/login/);

  // 选择清单里的截图条目：链接补到该条目
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: null }
        : item);
      return { ok: true, basket };
    }
    return { ok: true };
  });
  await elements["#link-choice-options"].listeners.click({
    target: { closest: (selector) => selector === "[data-choice]" ? { dataset: { choice: "basket:shot:shot-test-1" } } : null }
  });
  await settle(8);
  assert.equal(elements["#link-choice"].hidden, true);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].id, "shot:shot-test-1");
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].givenUrl, "https://xhslink.cn/o/risk-control");

  // —— 先拿到短链、人已在帖子页：暂存到页签，提取时带入 ——
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_10, resolvedUrl: pageUrlById[10] };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      return {
        ok: true,
        result: makeResult(`★ 帖文十概括\n正文。（小红书 ${message.givenUrl}）`),
        capture: { ...makeCapture(10, "帖文十", "丁"), source: { ...makeCapture(10, "帖文十", "丁").source, givenUrl: message.givenUrl } }
      };
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  await switchChromeTab(10);
  elements["#material-input"].value = "https://xhslink.cn/o/note10short";
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(elements["#material-feedback"].textContent, "已记下链接，提取时会带入。");
  assert.equal(elements["#material-input"].value, "");
  assert.equal(elements["#material-staging"].hidden, true);
  await elements["#extract-button"].listeners.click();
  await settle(8);
  const tenCapture = findTabMessage("XHS_CAPTURE_AND_SUMMARIZE");
  assert.equal(tenCapture.length, 1);
  assert.equal(tenCapture[0].message.givenUrl, "https://xhslink.cn/o/note10short");
  assert.match(elements["#result-text"].value, /note10short/);

  // —— 短链指向别的帖子：开新页签采集并概括，结果沿用短链 ——
  activeTabIdMock = 7;
  sessionById[99] = "page-session-99";
  const shortLink99 = "https://xhslink.cn/o/note99short";
  tabsGetQueue = {
    99: [
      shortLink99,
      `https://www.xiaohongshu.com/discovery/item/${XHS_NOTE_99}?xsec_token=tok&xsec_source=app_share`
    ]
  };
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_99, resolvedUrl: pageUrlById[99] };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    return { ok: true };
  });
  let linkCaptureMessage = null;
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return { ...pageContextFor(tabId), detailReady: true };
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      linkCaptureMessage = message;
      return {
        ok: true,
        result: makeResult(`★ 短链帖文概括\n正文。（小红书 ${shortLink99}）`),
        capture: { ...makeCapture(99, "短链帖文", "丙"), source: { ...makeCapture(99, "短链帖文", "丙").source, givenUrl: shortLink99 } }
      };
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  elements["#material-input"].value = `已经精疲力尽了 ${shortLink99} \n先复制这段`;
  const linkClick = elements["#material-link-button"].listeners.click();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await linkClick;
  assert.ok(tabsUpdates.some((update) => update.tabId === "create" && update.options.url === shortLink99), "开页签应沿用给定短链");
  const rewrite = tabsUpdates.find((update) => update.tabId === 99);
  assert.ok(rewrite, "discovery 落地页应改写为 explore");
  assert.match(rewrite.options.url, /www\.xiaohongshu\.com\/explore\/6ab3c400000000000200d10e\?xsec_token=tok/);
  assert.ok(linkCaptureMessage);
  assert.equal(linkCaptureMessage.givenUrl, shortLink99);
  assert.match(elements["#result-text"].value, /短链帖文概括/);

  // —— 结果卡片指定目标补链接：不符时确认，取消不改动 ——
  await switchChromeTab(7);
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_8, resolvedUrl: pageUrlById[8] };
    }
    return { ok: true };
  });
  elements["#result-link-edit"].listeners.click();
  assert.equal(elements["#result-link-editor"].hidden, false);
  // 编辑时原链接行本身变成输入框，不再在下方另起一行
  assert.equal(elements["#result-link-display"].hidden, true);
  assert.equal(elements["#result-link-edit"].hidden, true);
  assert.ok(elements["#result-link-input"].value.length > 0);
  elements["#result-link-input"].value = pageUrlById[8];
  await elements["#result-link-save"].listeners.click();
  await settle(8);
  assert.match(elements["#result-link-hint"].innerHTML, /这条链接指向另一条帖文/);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  await elements["#result-link-hint"].listeners.click({
    target: { closest: (selector) => selector === "[data-link-choice]" ? { dataset: { linkChoice: "cancel" } } : null }
  });
  await settle();
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  assert.equal(elements["#result-link-hint"].hidden, true);

  // 指向同一帖子：直接保存并重新渲染，不调用模型
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_7, resolvedUrl: pageUrlById[7] };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: `★ 第一条概括\n换过的链接。（小红书 ${message.givenUrl}）` }
      };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  elements["#result-link-input"].value = "https://xhslink.cn/o/matched7";
  await elements["#result-link-save"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 1);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, "https://xhslink.cn/o/matched7");
  assert.equal(findRuntime("XHS_AI_RELINK")[0].verified, true);
  assert.match(elements["#result-text"].value, /换过的链接/);
  assert.equal(elements["#result-link-editor"].hidden, true);
  assert.equal(elements["#result-link-display"].hidden, false);
  assert.equal(elements["#result-link-edit"].hidden, false);
  assert.match(elements["#result-link-display"].textContent, /xhslink\.cn\/o\/matched7/);

  // 清空链接：网页帖文回到落地页地址
  elements["#result-link-edit"].listeners.click();
  elements["#result-link-input"].value = "";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source };
      delete source.givenUrl;
      delete source.givenUrlVerified;
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: `★ 第一条概括\n恢复落地页。（小红书 ${source.url}）` }
      };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  await elements["#result-link-save"].listeners.click();
  await settle(8);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, "");
  assert.match(elements["#result-text"].value, /恢复落地页/);
  assert.match(elements["#result-link-display"].textContent, /xiaohongshu\.com\/explore/);

  // —— 结果框可编辑；配置了飞书时显示手动发送图标 ——
  assert.doesNotMatch(panelHtml, /id="result-text"[^>]*readonly/);
  assert.equal(elements["#send-feishu-button"].hidden, true);
  const editedText = "用户编辑后的概括\n第二行内容（含换行）";
  elements["#result-text"].value = editedText;
  elements["#result-text"].listeners.input();
  await switchChromeTab(8);
  await switchChromeTab(7);
  assert.equal(elements["#result-text"].value, editedText);

  let feishuStatus = false;
  let sentFeishuText = null;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: feishuStatus };
    if (message.type === "XHS_AI_SEND_FEISHU") {
      sentFeishuText = message.text;
      return { ok: true, channel: "webhook" };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    return { ok: true };
  });
  await context.refreshFeishuStatus();
  assert.equal(elements["#send-feishu-button"].hidden, true);
  feishuStatus = true;
  await context.refreshFeishuStatus();
  assert.equal(elements["#send-feishu-button"].hidden, false);
  await elements["#send-feishu-button"].listeners.click();
  await settle();
  assert.equal(sentFeishuText, editedText);
  assert.equal(elements["#feishu-feedback"].hidden, false);
  assert.equal(elements["#feishu-feedback"].textContent, "已发送到飞书。");
  feishuStatus = false;
  await context.refreshFeishuStatus();
  assert.equal(elements["#send-feishu-button"].hidden, true);

  // —— 清单条目补链接：编辑框在清单下方，保存走 MERGE_SET_LINK ——
  await elements["#merge-list"].listeners.click({
    target: delegationTarget({
      rowSelector: ".basket-item",
      row: { dataset: { id: `note:${XHS_NOTE_7}` } },
      buttonSelector: ".basket-link-value",
      button: {}
    })
  });
  assert.equal(elements["#basket-link-editor"].hidden, false);
  assert.match(elements["#basket-link-editor-label"].textContent, /第一条帖文/);
  elements["#basket-link-input"].value = "https://xhslink.cn/o/basket7";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      return { ok: true, payload: { ...message.payload, source }, result: message.result };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  await elements["#basket-link-save"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK").length, 1);
  assert.equal(findRuntime("XHS_AI_MERGE_SET_LINK")[0].givenUrl, "https://xhslink.cn/o/basket7");
  assert.equal(elements["#basket-link-editor"].hidden, true);
  assert.match(elements["#material-feedback"].textContent, /链接已更新/);

  // —— 加入清单路径二：没有采集数据时先采集，并把暂存链接带进 payload ——
  const shortLink11 = "https://xhslink.cn/o/note11short";
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_11, resolvedUrl: pageUrlById[11] };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_ADD") {
      const item = basketItem(`note:${message.payload.source.noteId}`, message.payload.note.title, {
        link: message.payload.source.givenUrl || message.payload.source.url
      });
      basket = basket.filter((entry) => entry.id !== item.id).concat(item);
      return { ok: true, replaced: false, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  let resolveElevenCapture;
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_FOR_MERGE") {
      return new Promise((resolve) => {
        resolveElevenCapture = () => resolve({
          ok: true,
          payload: makeCapture(11, "帖文十一", "戊"),
          topLevelCount: 3,
          imageCount: 0
        });
      });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  await switchChromeTab(11);
  const elevenAddClick = elements["#merge-add-button"].listeners.click();
  await settle();
  assert.equal(findTabMessage("XHS_CAPTURE_FOR_MERGE").length, 1);
  assert.equal(findRuntime("XHS_AI_MERGE_ADD").length, 0);
  // 采集进行中贴入同一帖短链：以入清单那一刻槽位里的暂存链接为准
  elements["#material-input"].value = shortLink11;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(elements["#material-feedback"].textContent, "已记下链接，提取时会带入。");
  resolveElevenCapture();
  await elevenAddClick;
  await settle(10);
  const addedEleven = findRuntime("XHS_AI_MERGE_ADD")[0];
  assert.ok(addedEleven);
  assert.equal(addedEleven.payload.source.givenUrl, shortLink11);
  assert.equal(addedEleven.payload.source.givenUrlVerified, true);
  assert.equal(elements["#basket-count"].textContent, "5");

  // 清单新增条目后，旧合并结果只能作为「上次合并」查看
  assert.equal(elements["#merge-view-result-button"].hidden, false);
  assert.equal(elements["#merge-view-result-button"].textContent, "查看上次合并结果");
  const mergeCallsBeforeLastView = findRuntime("XHS_AI_MERGE_SUMMARIZE").length;
  await elements["#merge-view-result-button"].listeners.click();
  await settle();
  assert.equal(elements["#result-source-label"].textContent, "上次合并 2 条");
  assert.match(elements["#result-text"].value, /并行合并/);
  assert.equal(findRuntime("XHS_AI_MERGE_SUMMARIZE").length, mergeCallsBeforeLastView);

  await switchChromeTab(8);
  await switchChromeTab(7);

  // —— 0.16.0 修复项 1：提取进行中贴入链接，等结果与链接都归位后只推送一条飞书 ——
  const shortLink12 = "https://xhslink.cn/o/note12short";
  let resolveTwelveCapture;
  const twelveHistoryId = "hist-twelve";
  const twelveDeferredText = `★ 帖文十二概括\n正文。（小红书 ${pageUrlById[12]}）`;
  let deferredHintSnapshot = null;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: true };
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_12, resolvedUrl: pageUrlById[12] };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: `★ 帖文十二概括\n正文。（小红书 ${message.givenUrl}）` }
      };
    }
    if (message.type === "XHS_AI_NOTIFY_FEISHU_RESULT") {
      // 补发前结果仍是 deferred：此时应显示“还没有推送”的提示与图标红点
      deferredHintSnapshot = {
        hidden: elements["#feishu-stale-hint"].hidden,
        text: elements["#feishu-stale-hint"].textContent,
        stale: elements["#send-feishu-button"].dataset.stale,
        label: elements["#send-feishu-button"].attributes["aria-label"]
      };
      const sentText = String(message.text || "").trim();
      return { ok: true, notification: { status: "sent", channel: "webhook", sentAt: 1000, sentText } };
    }
    if (message.type === "XHS_AI_SEND_FEISHU") {
      const sentText = String(message.text || "").trim();
      return { ok: true, channel: "webhook", notification: { status: "sent", channel: "webhook", sentAt: 2000, sentText } };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      assert.equal(message.givenUrl, null);
      return new Promise((resolve) => {
        resolveTwelveCapture = () => resolve({
          ok: true,
          result: makeResult(twelveDeferredText, {
            notification: { status: "deferred" },
            historyId: twelveHistoryId
          }),
          capture: makeCapture(12, "帖文十二", "己")
        });
      });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  await switchChromeTab(12);
  await context.refreshFeishuStatus();
  const twelveExtractClick = elements["#extract-button"].listeners.click();
  await settle();
  assert.equal(taskCount(), 1);
  elements["#material-input"].value = shortLink12;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.match(elements["#material-feedback"].textContent, /任务完成后自动补上链接/);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  assert.equal(taskCount(), 1);

  // 面板同步回答后台的待补链接查询：自己的页签答 true；别的页签/会话不响应
  let twelveQueryReply = null;
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 12,
    pageSessionId: "page-session-12",
    givenUrl: ""
  }, {}, (response) => { twelveQueryReply = response; });
  assert.equal(twelveQueryReply.pending, true);
  let foreignQueryReply = null;
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 12,
    pageSessionId: "page-session-other",
    givenUrl: ""
  }, {}, (response) => { foreignQueryReply = response; });
  assert.equal(foreignQueryReply, null);
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 9999,
    pageSessionId: "page-session-9999",
    givenUrl: ""
  }, {}, (response) => { foreignQueryReply = response; });
  assert.equal(foreignQueryReply, null);

  // 非属主窗口：槽位存在、没有 pending、也不是自己当前活动页签 → 不响应，避免抢先答 false
  await switchChromeTab(8);
  assert.equal(elements["#result-card"].hidden, false, "页签 8 应有槽位与结果");
  await switchChromeTab(12);
  let nonOwnerReply = null;
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 8,
    pageSessionId: "page-session-8",
    givenUrl: ""
  }, {}, (response) => { nonOwnerReply = response; });
  assert.equal(nonOwnerReply, null);

  // 属主已切到别的页签，但 pending 还在：仍要答 true
  await switchChromeTab(8);
  let awayReply = null;
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 12,
    pageSessionId: "page-session-12",
    givenUrl: ""
  }, {}, (response) => { awayReply = response; });
  assert.equal(awayReply.pending, true);
  await switchChromeTab(12);

  // 没有合并任务时不响应合并查询
  let mergeQueryReply = null;
  runtimeListener({ type: "XHS_AI_QUERY_PENDING_LINK", kind: "merge" }, {}, (response) => { mergeQueryReply = response; });
  assert.equal(mergeQueryReply, null);

  resolveTwelveCapture();
  await twelveExtractClick;
  await settle(14);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 1);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, shortLink12);
  assert.match(elements["#result-text"].value, /note12short/);
  const twelveNotifies = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT");
  assert.equal(twelveNotifies.length, 1, "延迟推送只应补发一条飞书消息");
  assert.match(twelveNotifies[0].text, /note12short/);
  assert.equal(twelveNotifies[0].historyId, twelveHistoryId);
  assert.equal(twelveNotifies[0].tabId, 12);
  assert.equal(twelveNotifies[0].pageSessionId, "page-session-12");
  assert.equal(twelveNotifies[0].kind, "single");
  assert.equal(deferredHintSnapshot.hidden, false);
  assert.equal(deferredHintSnapshot.text, "这条概括还没有推送到飞书，点飞书图标发送当前内容。");
  assert.equal(deferredHintSnapshot.stale, "true");
  assert.equal(deferredHintSnapshot.label, "还没有推送到飞书，点击发送");
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, 0);
  assert.equal(elements["#status-title"].textContent, "概括完成");
  assert.equal(elements["#status-detail"].textContent, "链接已更新，并已推送到飞书。");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);
  assert.equal(elements["#send-feishu-button"].dataset.stale, undefined);
  assert.equal(taskCount(), 0);
  assert.equal(findRuntime("XHS_AI_SUMMARIZE").length, 0);
  // 链接已经归位：同一个页签再查询时回答 false
  twelveQueryReply = null;
  runtimeListener({
    type: "XHS_AI_QUERY_PENDING_LINK",
    kind: "page",
    tabId: 12,
    pageSessionId: "page-session-12",
    givenUrl: shortLink12
  }, {}, (response) => { twelveQueryReply = response; });
  assert.equal(twelveQueryReply.pending, false);

  // relink 的工作流广播晚到：不能把刚补发成功的 sent 状态冲回 deferred
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(12, {
      status: "done",
      capture: makeCapture(12, "帖文十二", "己"),
      result: makeResult(`★ 帖文十二概括\n正文。（小红书 ${shortLink12}）`, {
        notification: { status: "deferred" },
        historyId: twelveHistoryId
      }),
      progress: { state: "done", title: "链接已更新", detail: "链接已更新。", percent: 100 }
    })
  });
  await settle(4);
  assert.equal(elements["#feishu-stale-hint"].hidden, true);
  assert.equal(elements["#status-detail"].textContent, "链接已更新，并已推送到飞书。");

  // —— 已发送后再补链接：不自动重发，结果卡出现旧版本提示与图标红点 ——
  const twelveRerenderCount = findRuntime("XHS_AI_RELINK").length;
  elements["#material-input"].value = "https://xhslink.cn/o/note12short2";
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_RELINK").length, twelveRerenderCount + 1);
  assert.equal(findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length, 1, "已发送后补链接不应自动重发");
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, 0);
  assert.equal(elements["#feishu-stale-hint"].hidden, false);
  assert.equal(elements["#feishu-stale-hint"].textContent, "飞书里仍是旧版本，点飞书图标重发当前内容。");
  assert.equal(elements["#send-feishu-button"].dataset.stale, "true");
  assert.equal(elements["#send-feishu-button"].attributes.title, "飞书里仍是旧版本，点击重发");
  assert.equal(elements["#send-feishu-button"].attributes["aria-label"], "飞书里仍是旧版本，点击重发");

  // 点图标重发当前文本：notification.sentText 更新，提示与红点消失
  await elements["#send-feishu-button"].listeners.click();
  await settle(10);
  const twelveSends = findRuntime("XHS_AI_SEND_FEISHU");
  assert.equal(twelveSends.length, 1);
  assert.match(twelveSends[0].text, /note12short2/);
  assert.equal(twelveSends[0].historyId, twelveHistoryId);
  assert.equal(twelveSends[0].tabId, 12);
  assert.equal(twelveSends[0].pageSessionId, "page-session-12");
  assert.equal(twelveSends[0].kind, "single");
  assert.equal(elements["#feishu-feedback"].hidden, false);
  assert.equal(elements["#feishu-feedback"].textContent, "已发送到飞书。");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);
  assert.equal(elements["#send-feishu-button"].dataset.stale, undefined);

  // 手工编辑：旧版本提示随输入实时出现；改回已发送文本即消失；重发后 sentText 正确
  const twelveSentText = elements["#result-text"].value;
  elements["#result-text"].value = `${twelveSentText}\n手工补充`;
  elements["#result-text"].listeners.input();
  assert.equal(elements["#feishu-stale-hint"].hidden, false);
  assert.equal(elements["#feishu-stale-hint"].textContent, "飞书里仍是旧版本，点飞书图标重发当前内容。");
  elements["#result-text"].value = twelveSentText;
  elements["#result-text"].listeners.input();
  assert.equal(elements["#feishu-stale-hint"].hidden, true);
  elements["#result-text"].value = `${twelveSentText}\n再补一句`;
  elements["#result-text"].listeners.input();
  await elements["#send-feishu-button"].listeners.click();
  await settle(10);
  const twelveSecondSend = findRuntime("XHS_AI_SEND_FEISHU")[1];
  assert.equal(twelveSecondSend.text, `${twelveSentText}\n再补一句`.trim());
  assert.equal(elements["#feishu-stale-hint"].hidden, true);

  // 后台返回 deferred 但面板没有待补链接：直接用最终结果文本补发，状态为已推送
  let resolveDeferredNoPending;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: true };
    if (message.type === "XHS_AI_NOTIFY_FEISHU_RESULT") {
      const sentText = String(message.text || "").trim();
      return { ok: true, notification: { status: "sent", channel: "webhook", sentAt: 4000, sentText } };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      assert.equal(message.force, true);
      return new Promise((resolve) => {
        resolveDeferredNoPending = () => resolve({
          ok: true,
          result: makeResult(twelveDeferredText, {
            notification: { status: "deferred" },
            historyId: "hist-twelve-deferred"
          }),
          capture: makeCapture(12, "帖文十二", "己")
        });
      });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  const twelveRegenerateClick = elements["#regenerate-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "正在重新生成");
  resolveDeferredNoPending();
  await twelveRegenerateClick;
  await settle(14);
  assert.equal(findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length, 1);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  assert.equal(elements["#status-title"].textContent, "重新生成完成");
  assert.equal(elements["#status-detail"].textContent, "概括已生成，并已推送到飞书。");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);

  // —— 0.16.0 延迟补发慢请求：期间迟到的 relink 广播换掉结果对象，sent 仍要写到当前对象 ——
  const slowShortLink = "https://xhslink.cn/o/note13short";
  const slowDeferredText = `★ 帖文十三概括\n正文。（小红书 ${pageUrlById[13]}）`;
  const slowRelinkedText = `★ 帖文十三概括\n正文。（小红书 ${slowShortLink}）`;
  let resolveSlowNotify = null;
  let slowNotifyText = null;
  let resolveSlowCapture = null;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: true };
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_13, resolvedUrl: pageUrlById[13] };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: slowRelinkedText }
      };
    }
    if (message.type === "XHS_AI_NOTIFY_FEISHU_RESULT") {
      slowNotifyText = String(message.text || "").trim();
      return new Promise((resolve) => {
        resolveSlowNotify = () => resolve({
          ok: true,
          notification: { status: "sent", channel: "webhook", sentAt: 7000, sentText: slowNotifyText }
        });
      });
    }
    if (message.type === "XHS_AI_SEND_FEISHU") {
      const sentText = String(message.text || "").trim();
      return { ok: true, channel: "webhook", notification: { status: "sent", channel: "webhook", sentAt: 7001, sentText } };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      assert.equal(message.givenUrl, null);
      return new Promise((resolve) => {
        resolveSlowCapture = () => resolve({
          ok: true,
          result: makeResult(slowDeferredText, {
            notification: { status: "deferred" },
            historyId: "hist-thirteen"
          }),
          capture: makeCapture(13, "帖文十三", "庚")
        });
      });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  // setRuntime 会清空已收集的消息，计数放在它之后
  const slowNotifyBefore = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length;
  const slowSendBefore = findRuntime("XHS_AI_SEND_FEISHU").length;
  await switchChromeTab(13);
  await context.refreshFeishuStatus();
  const slowExtractClick = elements["#extract-button"].listeners.click();
  await settle();
  assert.equal(taskCount(), 1);
  elements["#material-input"].value = slowShortLink;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.match(elements["#material-feedback"].textContent, /任务完成后自动补上链接/);
  resolveSlowCapture();
  await settle(16);
  assert.equal(findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length, slowNotifyBefore + 1);
  assert.equal(typeof resolveSlowNotify, "function");
  // 补发在等待后台响应：结果卡仍是“还没有推送”，此时点图标不应发出第二条
  assert.equal(elements["#feishu-stale-hint"].hidden, false);
  assert.equal(elements["#feishu-stale-hint"].textContent, "这条概括还没有推送到飞书，点飞书图标发送当前内容。");
  await elements["#send-feishu-button"].listeners.click();
  await settle(4);
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, slowSendBefore);
  assert.equal(elements["#feishu-feedback"].textContent, "正在推送飞书，请稍候。");
  // 迟到的 relink 广播把槽位结果换成一个新的 deferred 对象
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(13, {
      status: "done",
      capture: makeCapture(13, "帖文十三", "庚"),
      result: makeResult(slowRelinkedText, {
        notification: { status: "deferred" },
        historyId: "hist-thirteen"
      }),
      progress: { state: "done", title: "链接已更新", detail: "链接已更新。", percent: 100 }
    })
  });
  await settle(4);
  assert.match(elements["#result-text"].value, /note13short/);
  // resolve 补发：sent 写到广播换上的当前对象，提示消失、状态一致
  resolveSlowNotify();
  await slowExtractClick;
  await settle(16);
  assert.equal(slowNotifyText, slowRelinkedText);
  assert.equal(elements["#feishu-stale-hint"].hidden, true);
  assert.equal(elements["#send-feishu-button"].dataset.stale, undefined);
  assert.equal(elements["#status-title"].textContent, "概括完成");
  assert.equal(elements["#status-detail"].textContent, "链接已更新，并已推送到飞书。");
  assert.equal(findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length, slowNotifyBefore + 1);
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, slowSendBefore);
  // 补发结束后图标恢复可用
  await elements["#send-feishu-button"].listeners.click();
  await settle(8);
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, slowSendBefore + 1);

  // 面板重开后看到 deferred 结果（模拟新的历史 ID）：手动点图标发送后状态行同步为“已推送到飞书。”
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(13, {
      status: "done",
      capture: makeCapture(13, "帖文十三", "庚"),
      result: makeResult(slowRelinkedText, {
        notification: { status: "deferred" },
        historyId: "hist-thirteen-reopen"
      }),
      progress: { state: "done", title: "概括完成", detail: "概括已生成，链接更新后会自动推送到飞书。", percent: 100 }
    })
  });
  await settle(4);
  assert.equal(elements["#feishu-stale-hint"].hidden, false);
  await elements["#send-feishu-button"].listeners.click();
  await settle(10);
  assert.equal(findRuntime("XHS_AI_SEND_FEISHU").length, slowSendBefore + 2);
  assert.equal(elements["#status-title"].textContent, "概括完成");
  assert.equal(elements["#status-detail"].textContent, "已推送到飞书。");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);

  // —— 0.16.0 合并：运行中改条目链接 → 重渲染后只推送一条最终文本 ——
  const mergeDeferredText = "★ 合并延迟\n合并正文。（小红书 https://xhslink.cn/o/merge-deferred-new）";
  let resolveDeferredMerge;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: true };
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return new Promise((resolve) => { resolveDeferredMerge = resolve; });
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") {
      return {
        ok: true,
        result: { ...message.result, text: mergeDeferredText, renderedText: mergeDeferredText },
        linkApplied: "rerendered"
      };
    }
    if (message.type === "XHS_AI_NOTIFY_FEISHU_RESULT") {
      const sentText = String(message.text || "").trim();
      return { ok: true, notification: { status: "sent", channel: "webhook", sentAt: 5000, sentText } };
    }
    if (message.type === "XHS_AI_SEND_FEISHU") {
      const sentText = String(message.text || "").trim();
      return { ok: true, channel: "webhook", notification: { status: "sent", channel: "webhook", sentAt: 5001, sentText } };
    }
    return { ok: true };
  });
  await context.refreshFeishuStatus();
  await switchChromeTab(7);
  const mergeNotifyBefore = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length;
  const mergeRerenderBefore = findRuntime("XHS_AI_MERGE_RERENDER").length;
  const mergeClickDeferred = elements["#merge-summarize-button"].listeners.click();
  await settle();
  assert.equal(elements["#status-title"].textContent, "正在合并概括");
  let mergePendingReply = null;
  runtimeListener({ type: "XHS_AI_QUERY_PENDING_LINK", kind: "merge" }, {}, (response) => { mergePendingReply = response; });
  assert.equal(mergePendingReply.pending, false);
  await context.setBasketItemLink(basket[0].id, "https://xhslink.cn/o/merge-dirty", true);
  await settle(4);
  mergePendingReply = null;
  runtimeListener({ type: "XHS_AI_QUERY_PENDING_LINK", kind: "merge" }, {}, (response) => { mergePendingReply = response; });
  assert.equal(mergePendingReply.pending, true);
  resolveDeferredMerge({
    ok: true,
    result: makeResult("★ 旧合并文本\n旧正文。", {
      postCount: basket.length,
      merged: true,
      itemIds: basket.map((item) => item.id),
      notification: { status: "deferred" },
      historyId: "hist-merge-deferred"
    })
  });
  await mergeClickDeferred;
  await settle(16);
  assert.equal(findRuntime("XHS_AI_MERGE_RERENDER").length, mergeRerenderBefore + 1);
  assert.equal(findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length, mergeNotifyBefore + 1);
  const mergeNotifies = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT");
  const mergeNotify = mergeNotifies[mergeNotifies.length - 1];
  assert.equal(mergeNotify.text, mergeDeferredText);
  assert.equal(mergeNotify.kind, "merge");
  assert.equal(mergeNotify.historyId, "hist-merge-deferred");
  assert.equal(elements["#result-text"].value, mergeDeferredText);
  assert.equal(elements["#status-detail"].textContent, "链接已更新，并已推送到飞书。");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);

  // 合并结果编辑后同样出现旧版本提示，点图标重发当前文本
  elements["#result-text"].value = `${mergeDeferredText}\n合并后补充`;
  elements["#result-text"].listeners.input();
  assert.equal(elements["#feishu-stale-hint"].hidden, false);
  assert.equal(elements["#feishu-stale-hint"].textContent, "飞书里仍是旧版本，点飞书图标重发当前内容。");
  assert.equal(elements["#send-feishu-button"].dataset.stale, "true");
  const mergeSendBefore = findRuntime("XHS_AI_SEND_FEISHU").length;
  await elements["#send-feishu-button"].listeners.click();
  await settle(10);
  const mergeSends = findRuntime("XHS_AI_SEND_FEISHU");
  assert.equal(mergeSends.length, mergeSendBefore + 1);
  assert.equal(mergeSends[mergeSends.length - 1].kind, "merge");
  assert.equal(mergeSends[mergeSends.length - 1].historyId, "hist-merge-deferred");
  assert.equal(elements["#feishu-stale-hint"].hidden, true);

  // 合并期间条目集合变化（重渲染 unchanged）：保留原结果推送原文本，并提示
  let resolveMergeUnchanged;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_GET_FEISHU_STATUS") return { ok: true, configured: true };
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
      return new Promise((resolve) => { resolveMergeUnchanged = resolve; });
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    if (message.type === "XHS_AI_NOTIFY_FEISHU_RESULT") {
      const sentText = String(message.text || "").trim();
      return { ok: true, notification: { status: "sent", channel: "webhook", sentAt: 5002, sentText } };
    }
    return { ok: true };
  });
  const mergeNotifyBeforeUnchanged = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT").length;
  const mergeClickUnchanged = elements["#merge-summarize-button"].listeners.click();
  await settle();
  await context.setBasketItemLink(basket[0].id, "https://xhslink.cn/o/merge-unchanged", false);
  await settle(4);
  const mergeUnchangedText = "★ 合并原文本\n原正文。";
  resolveMergeUnchanged({
    ok: true,
    result: makeResult(mergeUnchangedText, {
      postCount: basket.length,
      merged: true,
      itemIds: basket.map((item) => item.id),
      notification: { status: "deferred" },
      historyId: "hist-merge-unchanged"
    })
  });
  await mergeClickUnchanged;
  await settle(16);
  assert.equal(elements["#material-feedback"].textContent, "合并条目已变化，本次合并结果未包含新的链接。");
  const unchangedNotifies = findRuntime("XHS_AI_NOTIFY_FEISHU_RESULT");
  assert.equal(unchangedNotifies.length, mergeNotifyBeforeUnchanged + 1);
  assert.equal(unchangedNotifies[unchangedNotifies.length - 1].text, mergeUnchangedText);
  assert.equal(elements["#status-detail"].textContent, "概括已生成，并已推送到飞书。");

  // 合并焦点切回页签 7，后续页签级重新生成走 tab 流程
  await switchChromeTab(8);
  await switchChromeTab(7);

  // —— 修复项 3：重新生成进行中补链接，任务不提前消失，完成后应用 ——
  await switchChromeTab(7);
  const shortLinkBusy = "https://xhslink.cn/o/busy7";
  let resolveBusyRegenerate;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_7, resolvedUrl: pageUrlById[7] };
    }
    if (message.type === "XHS_AI_RELINK") {
      const source = { ...message.payload.source, givenUrl: message.givenUrl, givenUrlVerified: message.verified };
      return {
        ok: true,
        payload: { ...message.payload, source },
        result: { ...message.result, text: `★ 第一条概括\n补过链接。（小红书 ${message.givenUrl}）` }
      };
    }
    if (message.type === "XHS_AI_MERGE_LIST") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_SET_LINK") {
      basket = basket.map((item) => item.id === message.id
        ? { ...item, link: message.givenUrl, linkVerified: message.verified }
        : item);
      return { ok: true, basket };
    }
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  setTabHandler(async (tabId, message) => {
    if (message.type === "XHS_PAGE_CONTEXT") return pageContextFor(tabId);
    if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
      assert.equal(message.force, true);
      return new Promise((resolve) => {
        resolveBusyRegenerate = () => resolve({
          ok: true,
          result: makeResult(`★ 第一条概括\n旧链接版本。（小红书 ${pageUrlById[7]}）`),
          capture: makeCapture(7, "第一条帖文", "甲")
        });
      });
    }
    throw new Error(`Unexpected tab message: ${message.type}`);
  });
  const busyRegenerateClick = elements["#regenerate-button"].listeners.click();
  await settle();
  assert.equal(taskCount(), 1);
  assert.equal(elements["#status-title"].textContent, "正在重新生成");
  elements["#material-input"].value = shortLinkBusy;
  await elements["#material-link-button"].listeners.click();
  await settle(10);
  assert.match(elements["#material-feedback"].textContent, /任务完成后自动补上链接/);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 0);
  assert.equal(taskCount(), 1);
  assert.equal(elements["#status-title"].textContent, "正在重新生成");
  resolveBusyRegenerate();
  await busyRegenerateClick;
  await settle(12);
  assert.equal(findRuntime("XHS_AI_RELINK").length, 1);
  assert.equal(findRuntime("XHS_AI_RELINK")[0].givenUrl, shortLinkBusy);
  assert.match(elements["#result-text"].value, /busy7/);
  assert.equal(elements["#status-title"].textContent, "链接已更新");
  assert.equal(taskCount(), 0);
  assert.ok(findRuntime("XHS_AI_MERGE_SET_LINK").some((message) => message.id === `note:${XHS_NOTE_7}`));

  await switchChromeTab(8);
  await switchChromeTab(7);

  // —— 历史屏：独立状态，可回看、打开原帖、删除与清空 ——
  const historyEntryA = {
    id: "hist-1",
    kind: "single",
    platform: "xiaohongshu",
    title: "历史帖文甲",
    author: "甲",
    url: pageUrlById[7],
    createdAt: Date.now(),
    result: makeResult("★ 历史帖文甲\n历史概括正文。（小红书 https://example.com）")
  };
  const historyEntryB = {
    id: "hist-2",
    kind: "merge",
    platform: null,
    title: "合并 2 条帖文",
    author: null,
    url: null,
    createdAt: Date.now() - 86400000,
    result: makeResult("★ 合并历史\n合并概括正文。")
  };
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_HISTORY_LIST") return { ok: true, items: [historyEntryA, historyEntryB] };
    if (message.type === "XHS_AI_HISTORY_REMOVE") return { ok: true };
    if (message.type === "XHS_AI_HISTORY_CLEAR") return { ok: true };
    return { ok: true };
  });
  await elements["#history-button"].listeners.click();
  await settle();
  assert.equal(elements["#history-button"].dataset.active, "true");
  assert.equal(elements["#view-history"].hidden, false);
  assert.equal(elements["#workspace"].hidden, true);
  assert.equal(elements["#result-card"].hidden, true);
  assert.match(elements["#history-list"].innerHTML, /历史帖文甲/);
  assert.match(elements["#history-list"].innerHTML, /合并历史/);
  assert.match(elements["#history-list"].innerHTML, /merge-badge merge-badge-xhs">小红书</);

  const historyTarget = (id, remove = false) => ({
    closest(selector) {
      if (selector === ".history-item") return { dataset: { id } };
      if (selector === ".merge-remove") return remove ? {} : null;
      return null;
    }
  });
  await elements["#history-list"].listeners.click({ target: historyTarget("hist-1") });
  assert.equal(elements["#result-card"].hidden, false);
  assert.equal(elements["#result-source-label"].textContent, "历史");
  assert.match(elements["#result-text"].value, /历史概括正文/);
  assert.equal(elements["#regenerate-button"].hidden, true);
  assert.equal(elements["#open-source-button"].hidden, false);
  assert.equal(elements["#result-link-row"].hidden, true);
  assert.equal(elements["#result-add-basket-button"].hidden, true);
  await elements["#open-source-button"].listeners.click();
  assert.ok(tabsUpdates.some((update) => update.tabId === "create" && update.options.url === pageUrlById[7]));

  await elements["#history-list"].listeners.click({ target: historyTarget("hist-2") });
  assert.equal(elements["#open-source-button"].hidden, true);

  await elements["#history-back-button"].listeners.click();
  assert.equal(elements["#workspace"].hidden, false);
  assert.equal(elements["#view-history"].hidden, true);
  assert.equal(elements["#history-button"].dataset.active, "false");
  assert.equal(elements["#result-source-label"].textContent, "当前页签");
  assert.equal(elements["#result-link-row"].hidden, false);

  await elements["#history-button"].listeners.click();
  await settle();
  await elements["#history-list"].listeners.click({ target: historyTarget("hist-1") });
  await elements["#history-list"].listeners.click({ target: historyTarget("hist-1", true) });
  assert.equal(elements["#result-card"].hidden, true);

  await elements["#history-clear-button"].listeners.click();
  assert.equal(elements["#history-clear-button"].textContent, "再点一次确认清空");
  assert.equal(elements["#history-clear-button"].dataset.confirming, "true");
  await elements["#history-clear-button"].listeners.click();
  assert.equal(elements["#history-list"].hidden, true);
  assert.equal(elements["#history-clear-button"].hidden, true);
  assert.equal(elements["#result-card"].hidden, true);

  // —— 补链接：编辑过的结果无法自动替换时，用提示态显示 kept 文案 ——
  assert.equal(context.relinkFeedbackText("kept"), "链接已记录，但概括正文编辑过，未能自动替换，请手动修改。");
  assert.equal(context.relinkFeedbackText("rerendered"), "链接已更新。");
  await elements["#history-back-button"].listeners.click();
  await switchChromeTab(7);
  assert.equal(elements["#result-card"].hidden, false);
  context.clearMaterialFeedback();
  const keptEditedText = "★ 第一条概括\n用户编辑后的正文。（小红书 https://xhslink.cn/o/old-kept）";
  elements["#result-text"].value = keptEditedText;
  elements["#result-text"].listeners.input();
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_RESOLVE_LINK") {
      return { ok: true, platform: "xiaohongshu", noteId: XHS_NOTE_7, resolvedUrl: pageUrlById[7] };
    }
    if (message.type === "XHS_AI_RELINK") {
      return {
        ok: true,
        payload: message.payload,
        result: { ...message.result, text: message.result.text, renderedText: message.result.text },
        linkApplied: "kept"
      };
    }
    if (message.type === "XHS_AI_MERGE_SET_LINK") return { ok: true, basket };
    if (message.type === "XHS_AI_MERGE_RERENDER") return { ok: true, unchanged: true };
    return { ok: true };
  });
  elements["#result-link-edit"].listeners.click();
  elements["#result-link-input"].value = "https://xhslink.cn/o/new-kept";
  await elements["#result-link-save"].listeners.click();
  await settle(10);
  const keptRelink = findRuntime("XHS_AI_RELINK")[0];
  assert.ok(keptRelink);
  assert.equal(keptRelink.result.text, keptEditedText);
  assert.equal(elements["#result-text"].value, keptEditedText);
  assert.equal(
    elements["#material-feedback"].textContent,
    "链接已记录，但概括正文编辑过，未能自动替换，请手动修改。"
  );
  assert.equal(elements["#material-feedback"].dataset.state, "info");

  // —— 0.16.2：页签内的地址变化只发 onUpdated，按钮不能停在旧地址上 ——
  const XHS_NOTE_14 = "6a76029300000000250070ce";
  const feedUrl = "https://www.xiaohongshu.com/explore?channel_id=homefeed";
  const postUrl14 = `https://www.xiaohongshu.com/explore/${XHS_NOTE_14}?xsec_token=tok-14`;
  pageUrlById[14] = feedUrl;
  noteIdById[14] = null;
  sessionById[14] = "page-session-14";
  await switchChromeTab(14);
  assert.equal(elements["#extract-button"].disabled, true, "首页不是帖文页，按钮应置灰");
  assert.equal(elements["#current-post-label"].hidden, false);

  // 从首页点开笔记：同一页签内 URL 变化，不触发 onActivated，只发 onUpdated
  pageUrlById[14] = postUrl14;
  noteIdById[14] = XHS_NOTE_14;
  tabsUpdatedListener(14, { url: postUrl14 });
  await settle(8);
  assert.equal(elements["#extract-button"].disabled, false, "页签内跳到帖文页后按钮应恢复可用");
  assert.equal(elements[".button-label"].textContent, "提取并概括");
  assert.equal(elements["#current-post-badge"].textContent, "小红书");
  assert.equal(elements["#current-post-label"].hidden, true);

  // 完成一条概括后，在同一页签里回到首页：按钮置灰，旧页面的结果不再显示
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(14, {
      status: "done",
      result: makeResult("★ 第十四条\n概括正文。"),
      progress: { title: "概括完成", detail: "已按固定格式生成，可直接复制。", percent: 100 }
    })
  });
  await settle();
  assert.equal(elements["#result-card"].hidden, false);
  pageUrlById[14] = feedUrl;
  noteIdById[14] = null;
  tabsUpdatedListener(14, { url: feedUrl });
  await settle(8);
  assert.equal(elements["#extract-button"].disabled, true, "离开帖文页后按钮应置灰");
  assert.equal(elements["#result-card"].hidden, true, "旧页面的概括不再挂在当前页签上");
  assert.equal(elements["#current-post-label"].hidden, false);

  // 刷新只发 status=complete 且地址没变：结果与按钮保持原样
  pageUrlById[14] = postUrl14;
  noteIdById[14] = XHS_NOTE_14;
  tabsUpdatedListener(14, { url: postUrl14 });
  await settle(8);
  runtimeListener({
    type: "XHS_AI_WORKFLOW_STATE",
    workflow: workflowMessage(14, { status: "done", result: makeResult("★ 第十四条\n刷新后仍在。") })
  });
  await settle();
  assert.equal(elements["#result-card"].hidden, false);
  tabsUpdatedListener(14, { status: "complete" });
  await settle(8);
  assert.equal(elements["#result-card"].hidden, false, "刷新不应清掉当前页签的结果");
  assert.equal(elements["#extract-button"].disabled, false);
  await switchChromeTab(7);

  // —— 长截图自动切段：按原分辨率切、相邻段有重叠；普通截图保持原样 ——
  // 切段数学边界：2.5 倍宽高比、单边 4096 像素上限（DeepSeek 一次 15 张及以上时的上限）、单张 20 段上限
  const sliceOutputsWithin4096 = (slices) => slices.every((slice) => slice.outputWidth <= 4096 && slice.outputHeight <= 4096);
  const sliceCoversTo = (slices, height) => slices[0].y === 0 && slices[slices.length - 1].y + slices[slices.length - 1].height === height;
  assert.equal(context.planScreenshotSlices(1080, 2700), null);
  assert.equal(context.planScreenshotSlices(1080, 2400), null, "普通手机截图不切也不缩");
  assert.equal(context.planScreenshotSlices(4096, 4096), null, "两边都在 4096 以内且不够长时不处理");
  assert.equal(context.planScreenshotSlices(1080, 2701).length, 2);
  const tallTablet = context.planScreenshotSlices(2000, 4500);
  assert.equal(tallTablet.length, 2, "宽高比不到 2.5 但高度超过 4096 也应切");
  assert.ok(sliceOutputsWithin4096(tallTablet) && sliceCoversTo(tallTablet, 4500));
  const tallWide = context.planScreenshotSlices(4000, 9000);
  assert.equal(tallWide.length, 3);
  assert.ok(sliceOutputsWithin4096(tallWide) && sliceCoversTo(tallWide, 9000));
  // 1080 宽的长图约 7.8 万像素以内切满 20 段仍按原分辨率输出
  const longest = context.planScreenshotSlices(1080, 77816);
  assert.equal(longest.length, 20, "单张最多切 20 段");
  assert.ok(longest.every((slice) => slice.outputWidth === 1080 && slice.outputHeight === slice.height), "段高在 4096 以内时不缩放");
  assert.ok(sliceCoversTo(longest, 77816));
  // 再长一点：段数已封顶，每段等比缩到 4096 以内，不报错、不要求用户拆图
  const overLongest = context.planScreenshotSlices(1080, 77817);
  assert.equal(overLongest.length, 20);
  assert.ok(sliceOutputsWithin4096(overLongest) && sliceCoversTo(overLongest, 77817));
  assert.deepEqual(
    { height: overLongest[0].height, outputHeight: overLongest[0].outputHeight },
    { height: 4097, outputHeight: 4096 },
    "段数封顶后超出上限的段应等比缩小"
  );
  // 宽度超过 4096 但不够长：单段等比缩到 4096 宽
  const wideOnly = context.planScreenshotSlices(9000, 5000);
  assert.equal(wideOnly.length, 1);
  assert.deepEqual({ ...wideOnly[0] }, { y: 0, height: 5000, outputWidth: 4096, outputHeight: 2276 });

  const longShotFile = {
    name: "long.jpg", type: "image/jpeg", size: 2000, width: 1080, height: 8332,
    dataUrl: "data:image/jpeg;base64,LONG"
  };
  drawnSlices.length = 0;
  closedBitmaps = 0;
  elements["#material-file-input"].files = [longShotFile];
  await elements["#material-file-input"].listeners.change();
  await settle(12);
  assert.equal(elements["#material-staging"].hidden, false);
  assert.match(elements["#shot-summarize-button"].textContent, /识别这张截图并概括/);
  assert.match(elements["#material-feedback"].textContent, /识别时会自动切成 4 段上传/);
  assert.equal((elements["#material-staging"].innerHTML.match(/class="staging-item"/g) || []).length, 1, "长截图在暂存区仍只显示一张缩略图");
  assert.match(elements["#material-staging"].innerHTML, /长图 · 4 段/);
  assert.equal(drawnSlices.length, 4);
  assert.equal(closedBitmaps, 1, "切段结束后应释放 ImageBitmap");
  assert.equal(drawnSlices[0].sy, 0);
  const lastDrawn = drawnSlices[drawnSlices.length - 1];
  assert.equal(lastDrawn.sy + lastDrawn.sh, 8332, "最后一段应覆盖到图片底部");
  for (let index = 1; index < drawnSlices.length; index += 1) {
    assert.ok(drawnSlices[index].sy < drawnSlices[index - 1].sy + drawnSlices[index - 1].sh, "相邻两段应有重叠");
  }
  for (const slice of drawnSlices) {
    assert.ok(slice.sh <= 4096, "每段高度不应超过模型单边上限");
    assert.equal(slice.sx, 0);
    assert.equal(slice.sw, 1080);
    assert.equal(slice.canvasWidth, 1080, "画布宽度应为原图宽度");
    assert.equal(slice.canvasHeight, slice.sh, "画布高度应为该段高度");
  }

  // 一张长图在暂存区只有一张卡片；点它的移除按钮会移除整张截图，避免只删中间段
  const firstSplitIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(firstSplitIds.length, 1, "长截图只渲染一张卡片");
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: firstSplitIds[0] } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);
  assert.match(elements["#material-feedback"].textContent, /已移除整张长截图（4 段）/);

  // 重新暂存同一张长图，继续验证提交的图片序列
  drawnSlices.length = 0;
  elements["#material-file-input"].files = [longShotFile];
  await elements["#material-file-input"].listeners.change();
  await settle(12);
  assert.equal(drawnSlices.length, 4);

  let resolveSplitRecognize;
  let resolveSplitShot;
  setRuntime(async (message) => {
    if (message.type === "XHS_AI_SCREENSHOT_RECOGNIZE") {
      return new Promise((resolve) => { resolveSplitRecognize = resolve; });
    }
    if (message.type === "XHS_AI_SUMMARIZE") {
      return new Promise((resolve) => { resolveSplitShot = resolve; });
    }
    return { ok: true };
  });
  const splitShotClick = elements["#shot-summarize-button"].listeners.click();
  await settle();
  assert.match(elements["#status-detail"].textContent, /共 1 张截图（自动切成 4 段）/);
  const splitCalls = findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE");
  assert.equal(splitCalls.length, 1);
  assert.equal(splitCalls[0].images.length, 4);
  assert.ok(splitCalls[0].images.every((url) => url.startsWith("data:image/jpeg;base64,SLICE-")));
  assert.equal(
    Array.from(splitCalls[0].images, (url) => url.split("SLICE-")[1]).join(","),
    "1,2,3,4",
    "分段应按顺序上传"
  );
  resolveSplitRecognize({ ok: true, payload: shotPayload, warnings: [] });
  await settle(4);
  resolveSplitShot({ ok: true, result: makeResult("★ 长截图事件\n长截图正文。（原帖已删除，内容据用户上传截图整理）") });
  await splitShotClick;
  await settle();
  assert.equal(elements["#material-staging"].hidden, true);

  // 普通手机截图（高度未超过宽度 2.5 倍）不切段，仍以原始文件上传
  drawnSlices.length = 0;
  elements["#material-file-input"].files = [{
    name: "normal.png", type: "image/png", size: 1000, width: 1080, height: 2400,
    dataUrl: "data:image/png;base64,NORMAL"
  }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.match(elements["#shot-summarize-button"].textContent, /识别这张截图并概括/);
  assert.equal(drawnSlices.length, 0);
  assert.doesNotMatch(elements["#material-staging"].innerHTML, /staging-part/);
  assert.match(elements["#material-staging"].innerHTML, /data:image\/png;base64,NORMAL/);
  const normalStageId = elements["#material-staging"].innerHTML.match(/data-id="([^"]+)"/)[1];
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: normalStageId } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);

  // PNG 长截图切段后仍以 PNG 输出
  drawnSlices.length = 0;
  elements["#material-file-input"].files = [{
    name: "long.png", type: "image/png", size: 1000, width: 1080, height: 8332,
    dataUrl: "data:image/png;base64,LONGPNG"
  }];
  await elements["#material-file-input"].listeners.change();
  await settle(12);
  assert.match(elements["#shot-summarize-button"].textContent, /识别这张截图并概括/);
  assert.equal((elements["#material-staging"].innerHTML.match(/class="staging-item"/g) || []).length, 1, "PNG 长截图也只显示一张卡片");
  assert.match(elements["#material-staging"].innerHTML, /data:image\/png;base64,SLICE-1/);
  assert.match(elements["#material-staging"].innerHTML, /长图 · 4 段/);
  const pngSplitIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: pngSplitIds[0] } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);

  // 浏览器解不出图片尺寸（或图片损坏）时退回原样上传，不因自动切段失败挡住普通使用
  const savedCreateImageBitmap = context.createImageBitmap;
  context.createImageBitmap = async () => { throw new Error("decode failed"); };
  elements["#material-file-input"].files = [{
    name: "nodecode.jpg", type: "image/jpeg", size: 1000, dataUrl: "data:image/jpeg;base64,NODECODE"
  }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.match(elements["#material-staging"].innerHTML, /data:image\/jpeg;base64,NODECODE/);
  assert.match(elements["#shot-summarize-button"].textContent, /识别这张截图并概括/);
  const noDecodeId = elements["#material-staging"].innerHTML.match(/data-id="([^"]+)"/)[1];
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: noDecodeId } } : null }
  });
  context.createImageBitmap = savedCreateImageBitmap;

  // 超长图切满 20 段后每段仍超过单边上限：各段等比缩到 4096 以内，照常暂存，不提示用户拆图
  drawnSlices.length = 0;
  elements["#material-file-input"].files = [{
    name: "giant.png", type: "image/png", size: 1000, width: 1080, height: 100000,
    dataUrl: "data:image/png;base64,GIANT"
  }];
  await elements["#material-file-input"].listeners.change();
  await settle(40);
  assert.equal(elements["#material-staging"].hidden, false);
  assert.match(elements["#material-staging"].innerHTML, /长图 · 20 段/);
  assert.match(elements["#material-feedback"].textContent, /识别时会自动切成 20 段上传/);
  assert.equal(drawnSlices.length, 20);
  assert.equal(drawnSlices[drawnSlices.length - 1].sy + drawnSlices[drawnSlices.length - 1].sh, 100000, "缩放后仍应覆盖到图片底部");
  for (const slice of drawnSlices) {
    assert.equal(slice.sw, 1080, "从源图取整行宽度");
    assert.ok(slice.canvasWidth < 1080 && slice.canvasHeight <= 4096, "输出画布应等比缩到 4096 以内");
  }
  const giantId = elements["#material-staging"].innerHTML.match(/data-id="([^"]+)"/)[1];
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: giantId } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);

  // 宽度超过单边上限的图：等比缩到 4096 宽，仍是一张普通截图，不提示用户
  drawnSlices.length = 0;
  elements["#material-feedback"].textContent = "";
  elements["#material-file-input"].files = [{
    name: "wide.png", type: "image/png", size: 1000, width: 9000, height: 4000,
    dataUrl: "data:image/png;base64,WIDE"
  }];
  await elements["#material-file-input"].listeners.change();
  await settle();
  assert.equal(elements["#material-staging"].hidden, false);
  assert.doesNotMatch(elements["#material-staging"].innerHTML, /staging-part/);
  assert.match(elements["#material-staging"].innerHTML, /data:image\/png;base64,SLICE-1/, "缩小后的图仍以 PNG 输出");
  assert.equal(elements["#material-feedback"].textContent, "", "超宽图缩小不提示");
  assert.equal(drawnSlices.length, 1);
  assert.deepEqual(
    { sw: drawnSlices[0].sw, sh: drawnSlices[0].sh, canvasWidth: drawnSlices[0].canvasWidth, canvasHeight: drawnSlices[0].canvasHeight },
    { sw: 9000, sh: 4000, canvasWidth: 4096, canvasHeight: 1820 }
  );
  const wideId = elements["#material-staging"].innerHTML.match(/data-id="([^"]+)"/)[1];
  elements["#material-staging"].listeners.click({
    target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id: wideId } } : null }
  });
  assert.equal(elements["#material-staging"].hidden, true);

  // 切段后暂存超过单次上限 20 张：暂存时提示，提交前拦下且不发请求
  drawnSlices.length = 0;
  elements["#material-file-input"].files = [
    { name: "long-a.jpg", type: "image/jpeg", size: 2000, width: 1080, height: 20000, dataUrl: "data:image/jpeg;base64,A" },
    { name: "long-b.jpg", type: "image/jpeg", size: 2000, width: 1080, height: 20000, dataUrl: "data:image/jpeg;base64,B" },
    { name: "long-c.jpg", type: "image/jpeg", size: 2000, width: 1080, height: 8332, dataUrl: "data:image/jpeg;base64,C" },
    { name: "normal2.png", type: "image/png", size: 1000, width: 1080, height: 2400, dataUrl: "data:image/png;base64,NORMAL2" }
  ];
  await elements["#material-file-input"].listeners.change();
  await settle(40);
  assert.match(elements["#shot-summarize-button"].textContent, /识别这 4 张截图并概括/);
  assert.match(elements["#material-feedback"].textContent, /单次最多识别 20 张截图（长图自动切段后共 21 段）/);
  setRuntime(async () => ({ ok: true }));
  const overLimitClick = elements["#shot-summarize-button"].listeners.click();
  await settle();
  assert.equal(findRuntime("XHS_AI_SCREENSHOT_RECOGNIZE").length, 0);
  assert.equal(elements["#status-title"].textContent, "截图识别失败");
  assert.match(elements["#status-detail"].textContent, /单次最多识别 20 张截图/);
  await overLimitClick;
  await settle();
  const overLimitIds = [...elements["#material-staging"].innerHTML.matchAll(/data-id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(overLimitIds.length, 4, "长截图按原图显示为一张卡片，普通截图各一张");
  for (const id of overLimitIds) {
    elements["#material-staging"].listeners.click({
      target: { closest: (selector) => selector === ".staging-remove" ? { dataset: { id } } : null }
    });
  }
  assert.equal(elements["#material-staging"].hidden, true);

  // —— 解析工具：小红书短链/长链、微博长链、非帖文地址 ——
  assert.equal(
    context.extractPostUrl("已经精疲力尽了 https://xhslink.cn/o/8Edwk521FBf \n先复制这段，去【小红书】看看有多精彩~"),
    "https://xhslink.cn/o/8Edwk521FBf"
  );
  assert.equal(
    context.extractPostUrl("https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=abc，看看！"),
    "https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=abc"
  );
  assert.equal(
    context.extractPostUrl("https://www.xiaohongshu.com/discovery/item/6ab3c400000000000200d10e?xsec_source=app_share"),
    "https://www.xiaohongshu.com/discovery/item/6ab3c400000000000200d10e?xsec_source=app_share"
  );
  assert.equal(
    context.extractPostUrl("https://weibo.com/1257000310/RhJDvgyf3"),
    "https://weibo.com/1257000310/RhJDvgyf3"
  );
  assert.equal(context.extractPostUrl("主页在这 https://www.xiaohongshu.com/user/profile/abc"), null);
  assert.equal(
    context.extractPostUrl("http://xhslink.cn/o/1qbjU0B1ODG"),
    "https://xhslink.cn/o/1qbjU0B1ODG"
  );
  assert.equal(context.extractPostUrl("这段文案里没有链接"), null);
  // 新版 App 分享文案的短链域名是 xhslink.com
  assert.equal(
    context.extractPostUrl("学生没有生存空间了 https://xhslink.com/o/59IdAq1ate0 存好内容，去【小红书】一睹为快~"),
    "https://xhslink.com/o/59IdAq1ate0"
  );
  assert.equal(context.isSupportedGivenLink("https://xhslink.com/o/59IdAq1ate0"), true);
  assert.equal(context.validateScreenshotLink("https://xhslink.com/o/59IdAq1ate0"), "https://xhslink.com/o/59IdAq1ate0");
  assert.equal(context.extractPostUrl("https://notxhslink.com/o/abc"), null);

  // —— 链接行内编辑：粘入带全角括号的整段文字，只保存干净的帖文链接 ——
  const editorLink = "https://www.xiaohongshu.com/explore/6af918430000000022038c3c?xsec_source=app_share";
  for (const isScreenshot of [false, true]) {
    const applied = [];
    await context.saveLinkEditor({
      raw: `（小红书 ${editorLink}）`,
      isScreenshot,
      targetNoteId: null,
      apply: async (url) => { applied.push(url); },
      close: () => {},
      showHint: (text) => { throw new Error(`不应提示：${text}`); },
      showConfirm: () => { throw new Error("不应要求确认"); },
      rememberPending: () => {}
    });
    assert.deepEqual(applied, [editorLink], `${isScreenshot ? "截图" : "网页"}帖文链接不应带上全角括号`);
  }

  process.stdout.write("panel unified workspace tests passed\n");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
