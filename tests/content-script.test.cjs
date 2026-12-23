const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const NOTE_ID = "6a82bd6000000000330309ec";

function textNode(text, extra = {}) {
  return { innerText: text, textContent: text, ...extra };
}

function createDetailRoot(usePrimaryInteractionContainer = true) {
  const firstCommentLike = textNode("1");
  const nodes = new Map([
    ["#detail-title, #detail-desc, .comments-container", textNode("清华听涛园食堂异物")],
    ["#detail-title, .title", textNode("清华听涛园食堂异物")],
    [".author-wrapper .username", textNode("紫罗兰花铃")],
    [".author-wrapper a.name", { href: "https://www.xiaohongshu.com/user/profile/example" }],
    ["#detail-desc .note-text, #detail-desc, .desc .note-text", textNode("帖文正文")],
    [".bottom-container .date", textNode("08-17 北京")],
    [".comments-container .total", textNode("共 67 条评论")]
  ]);
  const interactionPrefix = usePrimaryInteractionContainer ? ".interact-container" : ".interactions";
  nodes.set(`${interactionPrefix} .like-wrapper .count`, textNode("1.2万"));
  nodes.set(`${interactionPrefix} .collect-wrapper .count`, textNode("345"));
  nodes.set(`${interactionPrefix} .chat-wrapper .count`, textNode("67"));
  if (usePrimaryInteractionContainer) nodes.set(".interactions .like-wrapper .count", firstCommentLike);

  return {
    querySelector(selector) {
      if (
        usePrimaryInteractionContainer &&
        selector === ".interact-container .like-wrapper .count, .interactions .like-wrapper .count"
      ) {
        return firstCommentLike;
      }
      return selector
        .split(",")
        .map((item) => item.trim())
        .map((item) => nodes.get(item))
        .find(Boolean) || nodes.get(selector) || null;
    },
    querySelectorAll() {
      return [];
    }
  };
}

async function captureFromPage(rootSelector, detailRoot = createDetailRoot()) {
  let messageListener;
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector(selector) {
      return selector === rootSelector ? detailRoot : null;
    }
  };
  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        }
      },
      sendMessage: async () => ({ ok: true })
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    // mock 里没有评论区：缩短「等待评论区挂载」的上限，避免用例空等真实时长
    __XHS_CAPTURE_TIMING__: { readyPollMs: 20, commentAreaWaitMs: 300 },
    crypto: { randomUUID: () => "page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("capture response timed out")), 1000);
    const keepChannelOpen = messageListener(
      { type: "XHS_CAPTURE_FOR_MERGE", options: { limit: 50 } },
      {},
      (response) => {
        clearTimeout(timeout);
        resolve(response);
      }
    );
    assert.equal(keepChannelOpen, true);
  });
}

async function pageContextFromPage(rootSelector, detailRoot = createDetailRoot()) {
  let messageListener;
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector(selector) {
      return selector === rootSelector ? detailRoot : null;
    }
  };
  const chrome = {
    runtime: {
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        }
      },
      sendMessage: async () => ({ ok: true })
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    // mock 里没有评论区：缩短「等待评论区挂载」的上限，避免用例空等真实时长
    __XHS_CAPTURE_TIMING__: { readyPollMs: 20, commentAreaWaitMs: 300 },
    crypto: { randomUUID: () => "page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );
  let response;
  const keepChannelOpen = messageListener({ type: "XHS_PAGE_CONTEXT" }, {}, (res) => { response = res; });
  assert.equal(keepChannelOpen, false);
  return response;
}

async function captureAndSummarizeWithOverlappingVision() {
  let commentLoaded = false;
  const image = {
    currentSrc: "https://sns-webpic-qc.xhscdn.com/parallel-test.webp",
    src: "https://sns-webpic-qc.xhscdn.com/parallel-test.webp",
    naturalWidth: 1080,
    naturalHeight: 1440
  };
  const commentItem = {
    id: "comment-parallel",
    querySelector: () => null
  };
  const commentParent = {
    querySelector: () => commentItem,
    querySelectorAll: () => []
  };
  const scroller = {
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 500,
    dispatchEvent() { commentLoaded = true; }
  };
  const detailRoot = createDetailRoot();
  const baseQuerySelector = detailRoot.querySelector.bind(detailRoot);
  detailRoot.querySelector = (selector) => selector === ".note-scroller" ? scroller : baseQuerySelector(selector);
  detailRoot.querySelectorAll = (selector) => {
    if (selector === ".img-container img, .note-slider-img img, [class*='slider'] img") return [image];
    if (selector === ".parent-comment") return commentLoaded ? [commentParent] : [];
    return [];
  };

  let messageListener;
  let resolveVision;
  let signalVisionStarted;
  const visionStarted = new Promise((resolve) => { signalVisionStarted = resolve; });
  const runtimeMessages = [];
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector: (selector) => selector === "#noteContainer" ? detailRoot : null
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListener = listener; } },
      sendMessage(message) {
        runtimeMessages.push(message);
        if (message.type === "XHS_AI_PREPARE_VISION") {
          signalVisionStarted();
          return new Promise((resolve) => {
            resolveVision = () => resolve({
              ok: true,
              preparedVision: { key: "vision-key", items: [], status: "analyzed" }
            });
          });
        }
        if (message.type === "XHS_AI_SUMMARIZE_PAGE") {
          return Promise.resolve({ ok: true, result: { text: "测试概括" } });
        }
        return Promise.resolve({ ok: true });
      }
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    crypto: { randomUUID: () => "parallel-page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );

  const responsePromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("parallel workflow response timed out")), 2000);
    const keepChannelOpen = messageListener(
      { type: "XHS_CAPTURE_AND_SUMMARIZE", options: { limit: 1 } },
      {},
      (response) => {
        clearTimeout(timeout);
        resolve(response);
      }
    );
    assert.equal(keepChannelOpen, true);
  });

  await visionStarted;
  assert.ok(runtimeMessages.some((message) => message.type === "XHS_AI_PREPARE_VISION"));
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"), false);
  // 采集进度携带帖文标题，供侧边栏任务列表区分并行任务
  const progressMessage = runtimeMessages.find((message) => message.type === "XHS_EXPORT_PROGRESS");
  assert.ok(progressMessage);
  assert.equal(progressMessage.noteTitle, "清华听涛园食堂异物");

  // 同一页面的并发请求立刻被拒绝（概括与合并采集共用同一个页面锁），
  // 不再并到进行中的任务上导致拿到别的帖文结果。
  let busySummaryResponse = null;
  messageListener({ type: "XHS_CAPTURE_AND_SUMMARIZE", options: { limit: 1 } }, {}, (response) => {
    busySummaryResponse = response;
  });
  assert.ok(busySummaryResponse);
  assert.equal(busySummaryResponse.ok, false);
  assert.match(busySummaryResponse.error, /已有任务/);
  let busyMergeResponse = null;
  messageListener({ type: "XHS_CAPTURE_FOR_MERGE", options: { limit: 1 } }, {}, (response) => {
    busyMergeResponse = response;
  });
  assert.ok(busyMergeResponse);
  assert.equal(busyMergeResponse.ok, false);
  assert.match(busyMergeResponse.error, /已有任务/);

  resolveVision();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"), false);

  const response = await responsePromise;
  assert.equal(response.ok, true);
  const summaryMessage = runtimeMessages.find((message) => message.type === "XHS_AI_SUMMARIZE_PAGE");
  assert.equal(summaryMessage.preparedVision.key, "vision-key");
}

// v0.24.0 停止任务：侧边栏发 XHS_CANCEL_CAPTURE 后，当前任务不再调用文字模型，回复 cancelled，并按停止上报
async function cancelCaptureMidway() {
  let commentLoaded = false;
  const image = {
    currentSrc: "https://sns-webpic-qc.xhscdn.com/parallel-test.webp",
    src: "https://sns-webpic-qc.xhscdn.com/parallel-test.webp",
    naturalWidth: 1080,
    naturalHeight: 1440
  };
  const commentItem = {
    id: "comment-parallel",
    querySelector: () => null
  };
  const commentParent = {
    querySelector: () => commentItem,
    querySelectorAll: () => []
  };
  const scroller = {
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 500,
    dispatchEvent() { commentLoaded = true; }
  };
  const detailRoot = createDetailRoot();
  const baseQuerySelector = detailRoot.querySelector.bind(detailRoot);
  detailRoot.querySelector = (selector) => selector === ".note-scroller" ? scroller : baseQuerySelector(selector);
  detailRoot.querySelectorAll = (selector) => {
    if (selector === ".img-container img, .note-slider-img img, [class*='slider'] img") return [image];
    if (selector === ".parent-comment") return commentLoaded ? [commentParent] : [];
    return [];
  };

  let messageListener;
  let resolveVision;
  let signalVisionStarted;
  const visionStarted = new Promise((resolve) => { signalVisionStarted = resolve; });
  const runtimeMessages = [];
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector: (selector) => selector === "#noteContainer" ? detailRoot : null
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListener = listener; } },
      sendMessage(message) {
        runtimeMessages.push(message);
        if (message.type === "XHS_AI_PREPARE_VISION") {
          signalVisionStarted();
          return new Promise((resolve) => {
            resolveVision = () => resolve({
              ok: true,
              preparedVision: { key: "vision-key", items: [], status: "analyzed" }
            });
          });
        }
        if (message.type === "XHS_AI_SUMMARIZE_PAGE") {
          return Promise.resolve({ ok: true, result: { text: "测试概括" } });
        }
        return Promise.resolve({ ok: true });
      }
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    crypto: { randomUUID: () => "cancel-page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );

  const send = (message) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("cancel workflow response timed out")), 2000);
    messageListener(message, {}, (response) => {
      clearTimeout(timeout);
      resolve(response);
    });
  });

  // 没有任务时停止不留标记
  const idleCancel = await send({ type: "XHS_CANCEL_CAPTURE" });
  assert.equal(idleCancel.cancelled, false);

  const responsePromise = send({ type: "XHS_CAPTURE_AND_SUMMARIZE", options: { limit: 1 } });
  await visionStarted;
  const cancelResponse = await send({ type: "XHS_CANCEL_CAPTURE" });
  assert.equal(cancelResponse.ok, true);
  assert.equal(cancelResponse.cancelled, true);
  resolveVision();
  const response = await responsePromise;
  assert.equal(response.ok, false);
  assert.equal(response.cancelled, true);
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"), false, "停止后不应再调用文字模型");
  const failure = runtimeMessages.find((message) => message.type === "XHS_AI_WORKFLOW_FAILED");
  assert.ok(failure);
  assert.equal(failure.cancelled, true);

  // 停止标记只作用于那一次：再次提取照常完成
  commentLoaded = false;
  const nextPromise = send({ type: "XHS_CAPTURE_AND_SUMMARIZE", options: { limit: 1 } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  resolveVision();
  const next = await nextPromise;
  assert.equal(next.ok, true);
  assert.ok(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"));
}

async function captureForMergeWithOverlappingVision() {
  let commentLoaded = false;
  const image = {
    currentSrc: "https://sns-webpic-qc.xhscdn.com/merge-test.webp",
    src: "https://sns-webpic-qc.xhscdn.com/merge-test.webp",
    naturalWidth: 1080,
    naturalHeight: 1440
  };
  const commentItem = {
    id: "comment-merge",
    querySelector: () => null
  };
  const commentParent = {
    querySelector: () => commentItem,
    querySelectorAll: () => []
  };
  const scroller = {
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 500,
    dispatchEvent() { commentLoaded = true; }
  };
  const detailRoot = createDetailRoot();
  const baseQuerySelector = detailRoot.querySelector.bind(detailRoot);
  detailRoot.querySelector = (selector) => selector === ".note-scroller" ? scroller : baseQuerySelector(selector);
  detailRoot.querySelectorAll = (selector) => {
    if (selector === ".img-container img, .note-slider-img img, [class*='slider'] img") return [image];
    if (selector === ".parent-comment") return commentLoaded ? [commentParent] : [];
    return [];
  };

  let messageListener;
  let resolveVision;
  let signalVisionStarted;
  const visionStarted = new Promise((resolve) => { signalVisionStarted = resolve; });
  const runtimeMessages = [];
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector: (selector) => selector === "#noteContainer" ? detailRoot : null
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListener = listener; } },
      sendMessage(message) {
        runtimeMessages.push(message);
        if (message.type === "XHS_AI_PREPARE_VISION") {
          signalVisionStarted();
          return new Promise((resolve) => {
            resolveVision = () => resolve({ ok: true, preparedVision: { key: "vision-key", items: [], status: "analyzed" } });
          });
        }
        return Promise.resolve({ ok: true });
      }
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    crypto: { randomUUID: () => "merge-page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );

  const responsePromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("merge capture response timed out")), 2000);
    const keepChannelOpen = messageListener(
      { type: "XHS_CAPTURE_FOR_MERGE", options: { limit: 1 } },
      {},
      (response) => {
        clearTimeout(timeout);
        resolve(response);
      }
    );
    assert.equal(keepChannelOpen, true);
  });

  await visionStarted;
  await new Promise((resolve) => setTimeout(resolve, 0));
  // 图片识别尚未返回前不应结束采集，也不应触发文字概括。
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_MERGE_CAPTURE_DONE"), false);
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"), false);
  resolveVision();

  const response = await responsePromise;
  assert.equal(response.ok, true);
  assert.equal(response.payload.source.noteId, NOTE_ID);
  assert.equal(response.payload.commentExport.extractedTopLevelCount, 1);
  const doneMessage = runtimeMessages.find((message) => message.type === "XHS_AI_MERGE_CAPTURE_DONE");
  assert.ok(doneMessage);
  assert.equal(doneMessage.noteId, NOTE_ID);
  assert.equal(runtimeMessages.some((message) => message.type === "XHS_AI_SUMMARIZE_PAGE"), false);
}

// 模拟「链接概括流新开页签」的页面：帖文标题一直可用（detailReady 为真），
// 互动条/评论区/评论数据按各自延迟陆续挂载，模拟 SPA 的渐进渲染与评论接口返回。
function createDelayedDetailRoot({
  countsDelayMs = 0,
  scrollerDelayMs = 0,
  commentsDelayMs = 0,
  countsTexts = ["1.2万", "345", "67"],
  totalCountText = "共 67 条评论",
  commentCount = 1
} = {}) {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const commentItem = { id: "comment-delayed", querySelector: () => null };
  const commentParent = { querySelector: () => commentItem, querySelectorAll: () => [] };
  const scroller = {
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 500,
    dispatchEvent() {}
  };
  const title = textNode("清华听涛园食堂异物");
  const baseNodes = new Map([
    ["#detail-title, #detail-desc, .comments-container", title],
    ["#detail-title, .title", title],
    ["#detail-desc .note-text, #detail-desc, .desc .note-text", textNode("帖文正文")],
    [".bottom-container .date", textNode("08-17 北京")]
  ]);
  // 互动数与评论总数按单段选择器做键：getInteraction/textOf 逐段查询
  const readyNodes = new Map([
    ...baseNodes,
    [".interact-container .like-wrapper .count", textNode(countsTexts[0])],
    [".interact-container .collect-wrapper .count", textNode(countsTexts[1])],
    [".interact-container .chat-wrapper .count", textNode(countsTexts[2])],
    [".comments-container .total", textNode(totalCountText)]
  ]);
  const activeNodes = () => (elapsed() >= countsDelayMs ? readyNodes : baseNodes);
  return {
    querySelector(selector) {
      if (selector === ".note-scroller") return elapsed() >= scrollerDelayMs ? scroller : null;
      return selector
        .split(",")
        .map((item) => item.trim())
        .map((item) => activeNodes().get(item))
        .find(Boolean) || activeNodes().get(selector) || null;
    },
    querySelectorAll(selector) {
      if (selector === ".parent-comment") {
        return elapsed() >= commentsDelayMs && commentCount > 0 ? [commentParent] : [];
      }
      return [];
    }
  };
}

// 与 captureFromPage 同构，但使用延迟挂载的详情根，并记录采集进度与耗时
function captureFromDelayedPage(detailRoot, timing = {}, archiveRespond = null, extraContext = {}) {
  let messageListener;
  const progressMessages = [];
  const runtimeTypes = [];
  const archiveMessages = [];
  const document = {
    title: "清华听涛园食堂异物 - 小红书",
    querySelector: (selector) => selector === "#noteContainer" ? detailRoot : null
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { messageListener = listener; } },
      sendMessage: async (message) => {
        runtimeTypes.push(message.type);
        if (message.type === "XHS_EXPORT_PROGRESS") progressMessages.push(message);
        if (message.type === "XHS_ARCHIVE_FRAME") {
          archiveMessages.push({ phase: message.phase, scrollTop: detailRoot.querySelector(".note-scroller")?.scrollTop ?? null });
          return archiveRespond ? archiveRespond(message) : { ok: true };
        }
        return { ok: true };
      }
    },
    storage: { local: { set: async () => {} } }
  };
  const context = {
    chrome,
    __XHS_CAPTURE_TIMING__: { readyPollMs: 20, interactionReadyWaitMs: 2000, commentAreaWaitMs: 900, ...timing },
    crypto: { randomUUID: () => "delayed-page-session" },
    document,
    Event,
    globalThis: null,
    location: {
      href: `https://www.xiaohongshu.com/explore/${NOTE_ID}`,
      pathname: `/explore/${NOTE_ID}`
    },
    setTimeout,
    clearTimeout,
    URL,
    ...extraContext
  };
  context.globalThis = context;
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "capture-common.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(__dirname, "..", "content-script.js"), "utf8"),
    context,
    { filename: "content-script.js" }
  );
  return {
    run(options) {
      const startedAt = Date.now();
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("delayed capture response timed out")), 8000);
        const keepChannelOpen = messageListener(
          { type: "XHS_CAPTURE_FOR_MERGE", options: { limit: options?.limit ?? 1, ...(options?.archive ? { archive: true } : {}) } },
          {},
          (response) => {
            clearTimeout(timeout);
            resolve({ response, progressMessages, runtimeTypes, archiveMessages, elapsedMs: Date.now() - startedAt });
          }
        );
        assert.equal(keepChannelOpen, true);
      });
    }
  };
}

(async () => {
  const directPage = await captureFromPage("#noteContainer");
  assert.equal(directPage.ok, true);
  assert.equal(directPage.payload.source.noteId, NOTE_ID);
  assert.equal(directPage.payload.note.title, "清华听涛园食堂异物");
  assert.equal(directPage.payload.interactions.likes.value, 12000);
  assert.equal(directPage.payload.interactions.collects.value, 345);
  assert.equal(directPage.payload.interactions.comments.value, 67);
  // mock 里评论区从未挂载：应如实注明评论缺失，而不是静默按 0 条处理
  assert.equal(directPage.payload.commentExport.stopReason, "comment_scroller_missing");
  assert.ok(directPage.payload.uncertainties.some((item) => item.includes("评论未能读取")));

  assert.equal(directPage.payload.note.publishedDisplay, "08-17");
  assert.equal(directPage.payload.note.location, "北京");

  // 页面不显示 IP 属地时日期行只有「编辑于 10-13」：末尾是日期本身，不能当属地拆走
  for (const [raw, display] of [["编辑于 10-13 ", "编辑于 10-13"], ["昨天 14:20", "昨天 14:20"], ["编辑于 3天前", "编辑于 3天前"]]) {
    const noLocationRoot = createDetailRoot();
    const baseNoLocationQuery = noLocationRoot.querySelector.bind(noLocationRoot);
    noLocationRoot.querySelector = (selector) => (
      selector === ".bottom-container .date" ? textNode(raw) : baseNoLocationQuery(selector)
    );
    const noLocationPage = await captureFromPage("#noteContainer", noLocationRoot);
    assert.equal(noLocationPage.payload.note.publishedDisplay, display);
    assert.equal(noLocationPage.payload.note.location, null);
  }

  const modalPage = await captureFromPage(".note-detail-mask", createDetailRoot(false));
  assert.equal(modalPage.ok, true);
  assert.equal(modalPage.payload.note.content, "帖文正文");
  assert.equal(modalPage.payload.commentExport.stopReason, "comment_scroller_missing");

  // XHS_PAGE_CONTEXT 带 detailReady：链接概括流据此判断详情 DOM 是否已渲染
  const readyContext = await pageContextFromPage("#noteContainer");
  assert.equal(readyContext.ok, true);
  assert.equal(readyContext.detailReady, true);

  const notReadyRoot = createDetailRoot();
  const baseQuery = notReadyRoot.querySelector.bind(notReadyRoot);
  notReadyRoot.querySelector = (selector) => (
    selector === "#detail-title, #detail-desc, .comments-container" ? null : baseQuery(selector)
  );
  const notReadyContext = await pageContextFromPage("#noteContainer", notReadyRoot);
  assert.equal(notReadyContext.detailReady, false);

  await captureAndSummarizeWithOverlappingVision();
  await cancelCaptureMidway();
  await captureForMergeWithOverlappingVision();

  // 1) 新页签场景：标题先渲染（detailReady 为真），互动条与评论数据 250ms 后才挂载。
  //    采集应等待就绪，读到互动数与评论，而不是把「还没加载出来」当成「没有」。
  const delayed = captureFromDelayedPage(createDelayedDetailRoot({ countsDelayMs: 250, scrollerDelayMs: 250, commentsDelayMs: 250 }));
  const delayedRun = await delayed.run();
  assert.equal(delayedRun.response.ok, true);
  assert.equal(delayedRun.response.payload.interactions.likes.value, 12000);
  assert.equal(delayedRun.response.payload.commentExport.extractedTopLevelCount, 1);
  assert.equal(delayedRun.response.payload.uncertainties, undefined);
  assert.ok(delayedRun.progressMessages.some((message) => message.title === "正在等待页面就绪"), "应上报等待页面就绪的进度");

  // 2) 评论区始终未挂载：等待有上限，结束时应如实注明评论缺失
  const neverMounted = captureFromDelayedPage(createDelayedDetailRoot({
    scrollerDelayMs: Number.MAX_SAFE_INTEGER,
    commentsDelayMs: Number.MAX_SAFE_INTEGER,
    commentCount: 0
  }), { commentAreaWaitMs: 300 });
  const neverRun = await neverMounted.run();
  assert.equal(neverRun.response.ok, true);
  assert.equal(neverRun.response.payload.commentExport.stopReason, "comment_scroller_missing");
  assert.equal(neverRun.response.payload.commentExport.extractedTopLevelCount, 0);
  assert.ok(neverRun.response.payload.uncertainties.some((item) => item.includes("评论未能读取")));
  assert.ok(neverRun.progressMessages.some((message) => message.detail === "等待评论区加载"));

  // 3) 评论总数明确为 0（「共 0 条评论」）：接口已答复，立即结束，不算评论缺失
  const zeroComments = captureFromDelayedPage(createDelayedDetailRoot({
    totalCountText: "共 0 条评论",
    commentCount: 0
  }));
  const zeroRunStart = Date.now();
  const zeroRun = await zeroComments.run({ limit: 50 });
  assert.equal(zeroRun.response.ok, true);
  assert.equal(zeroRun.response.payload.commentExport.stopReason, "page_exhausted");
  assert.equal(zeroRun.response.payload.uncertainties, undefined);
  assert.ok(zeroRun.progressMessages.some((message) => message.detail === "该帖没有评论"));
  assert.ok(Date.now() - zeroRunStart < 3000, "确认没有评论后应立即结束，不再空等");

  // 3b) 没有「共 N 条评论」、按钮只显示「评论」二字：同样是没有评论，不算评论缺失
  const zeroLabel = captureFromDelayedPage(createDelayedDetailRoot({
    countsTexts: ["102", "收藏", "评论"],
    totalCountText: "",
    commentCount: 0
  }), { commentAreaWaitMs: 300, scrollWaitMs: 30 });
  const zeroLabelRun = await zeroLabel.run({ limit: 50 });
  assert.equal(zeroLabelRun.response.ok, true);
  assert.equal(zeroLabelRun.response.payload.interactions.comments.raw, "评论");
  assert.equal(zeroLabelRun.response.payload.uncertainties, undefined);

  // 4) 评论接口慢：滚动到底但一条评论都没出现时，在宽限上限内继续等而不是判「到底」
  const slowComments = captureFromDelayedPage(createDelayedDetailRoot({ commentsDelayMs: 600 }), { scrollWaitMs: 30 });
  const slowRun = await slowComments.run();
  assert.equal(slowRun.response.ok, true);
  assert.equal(slowRun.response.payload.commentExport.extractedTopLevelCount, 1);
  assert.equal(slowRun.response.payload.commentExport.stopReason, "limit_reached");
  assert.equal(slowRun.response.payload.uncertainties, undefined);
  assert.ok(slowRun.progressMessages.some((message) => message.detail === "已加载 0 条一级评论"), "等待期间应如实上报 0 条");
  assert.ok(slowRun.progressMessages.some((message) => message.detail === "已加载 1 条一级评论"));

  // 5) 截图存档开启：加载评论的同一遍滚动里请侧边栏截图——先 start，每滚一步 frame，
  //    收尾 end 在恢复滚动位置之前，最后才发截图信号与采集结果
  const archived = captureFromDelayedPage(createDelayedDetailRoot({ commentsDelayMs: 300 }), { scrollWaitMs: 30 });
  const archivedRun = await archived.run({ archive: true });
  assert.equal(archivedRun.response.ok, true);
  const phases = archivedRun.archiveMessages.map((item) => item.phase);
  assert.equal(phases[0], "start");
  assert.equal(phases[phases.length - 1], "end");
  assert.ok(phases.filter((phase) => phase === "frame").length >= 1, "每滚一步都应请求截一帧");
  assert.equal(phases.filter((phase) => phase === "end").length, 1);
  const endMessage = archivedRun.archiveMessages[archivedRun.archiveMessages.length - 1];
  const lastFrame = archivedRun.archiveMessages.filter((item) => item.phase === "frame").pop();
  assert.equal(endMessage.scrollTop, lastFrame.scrollTop, "收尾时还没恢复滚动位置（侧边栏要在这时补截）");
  const types = archivedRun.runtimeTypes;
  assert.ok(types.lastIndexOf("XHS_ARCHIVE_FRAME") < types.indexOf("XHS_ARCHIVE_PAGE_READY"), "截图信号在收尾之后");

  // 6) 侧边栏没接（start 未获 ok）：不再请求截图，评论照常加载
  const declined = captureFromDelayedPage(createDelayedDetailRoot({ commentsDelayMs: 300 }), { scrollWaitMs: 30 }, () => ({ ok: false }));
  const declinedRun = await declined.run({ archive: true });
  assert.equal(declinedRun.response.ok, true);
  assert.equal(declinedRun.response.payload.commentExport.extractedTopLevelCount, 1);
  assert.deepEqual(declinedRun.archiveMessages.map((item) => item.phase), ["start"]);

  // 8) 窄窗口上下排列：.note-scroller 不再滚动，滚的是外层弹层；要滚外层才能加载出后面的评论，结束后恢复原位
  {
    const narrowRoot = createDelayedDetailRoot({ commentCount: 1 });
    const note = narrowRoot.querySelector(".note-scroller");
    const mask = { scrollTop: 0, scrollHeight: 3000, clientHeight: 800, dispatchEvent() {}, style: { overflowY: "auto", position: "fixed" } };
    Object.assign(note, { scrollHeight: 2600, clientHeight: 2600, parentElement: mask, style: { overflowY: "visible", position: "static" } });
    let maxMaskScroll = 0;
    const commentParent = { querySelector: () => ({ id: "narrow", querySelector: () => null }), querySelectorAll: () => [] };
    narrowRoot.querySelectorAll = (selector) => {
      if (selector !== ".parent-comment") return [];
      maxMaskScroll = Math.max(maxMaskScroll, mask.scrollTop);
      // 外层滚动过才会冒出更多评论
      return Array.from({ length: maxMaskScroll > 0 ? 3 : 1 }, () => commentParent);
    };
    const narrowRun = await captureFromDelayedPage(narrowRoot, { scrollWaitMs: 20 }, null, {
      getComputedStyle: (element) => element.style || { overflowY: "visible", position: "static" }
    }).run({ limit: 3 });
    assert.equal(narrowRun.response.ok, true);
    assert.equal(narrowRun.response.payload.commentExport.extractedTopLevelCount, 3, "应滚动外层弹层加载出更多评论");
    assert.ok(maxMaskScroll > 0, "应滚动外层弹层而不是 .note-scroller");
    assert.equal(note.scrollTop, 0);
    assert.equal(mask.scrollTop, 0, "结束后恢复外层滚动位置");
  }

  // 9) 直接粘贴链接打开：帖文是盖在推荐流上的弹层，评论还没撑开 .note-scroller；
  //    弹层外的容器和页面都因推荐流而可滚，但滚它们帖文不动——只能滚 .note-scroller，不能滚背景
  for (const variant of ["fixed-mask", "page-feed"]) {
    const overlayRoot = createDelayedDetailRoot({ commentCount: 1 });
    const note = overlayRoot.querySelector(".note-scroller");
    const startedAt = Date.now();
    const auto = { overflowY: "auto", position: "static" };
    const feedWrap = { scrollTop: 0, scrollHeight: 6000, clientHeight: 800, dispatchEvent() {}, style: auto };
    const mask = { parentElement: feedWrap, style: { overflowY: "visible", position: variant === "fixed-mask" ? "fixed" : "absolute" } };
    const body = {};
    feedWrap.parentElement = body;
    const page = { scrollTop: 0, scrollHeight: 6000, clientHeight: 800, dispatchEvent() {} };
    Object.assign(note, { parentElement: mask, style: auto, clientHeight: 700, getBoundingClientRect: () => ({ top: 80 }) });
    // 评论接口返回前 .note-scroller 内容不超出，之后才撑开
    Object.defineProperty(note, "scrollHeight", { get: () => (Date.now() - startedAt > 150 ? 2400 : 700) });
    let maxNoteScroll = 0;
    let backgroundScrolled = false;
    const commentParent = { querySelector: () => ({ id: "overlay", querySelector: () => null }), querySelectorAll: () => [] };
    overlayRoot.querySelectorAll = (selector) => {
      if (selector !== ".parent-comment") return [];
      maxNoteScroll = Math.max(maxNoteScroll, note.scrollTop);
      if (feedWrap.scrollTop > 0 || page.scrollTop > 0) backgroundScrolled = true;
      return Array.from({ length: maxNoteScroll > 0 ? 3 : 1 }, () => commentParent);
    };
    const run = await captureFromDelayedPage(overlayRoot, { scrollWaitMs: 20 }, null, {
      getComputedStyle: (element) => element.style || { overflowY: "visible", position: "static" },
      document: {
        title: "清华听涛园食堂异物 - 小红书",
        body,
        documentElement: {},
        scrollingElement: page,
        querySelector: (selector) => selector === "#noteContainer" ? overlayRoot : null
      }
    }).run({ limit: 3 });
    assert.equal(run.response.ok, true);
    assert.equal(run.response.payload.commentExport.extractedTopLevelCount, 3, `${variant}: 应滚 .note-scroller 加载出更多评论`);
    assert.equal(backgroundScrolled, false, `${variant}: 不应滚动背后的推荐流`);
    assert.equal(note.scrollTop, 0, `${variant}: 结束后恢复帖文滚动位置`);
  }

  // 7) 未开启存档：不发任何截图请求
  const plainRun = await captureFromDelayedPage(createDelayedDetailRoot({ commentsDelayMs: 300 }), { scrollWaitMs: 30 }).run();
  assert.equal(plainRun.archiveMessages.length, 0);

  console.log("content-script tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
