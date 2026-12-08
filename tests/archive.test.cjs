// 截图存档（v0.21.0）：archive.js 的纯函数、截图流程、文件读写，以及侧边栏的存档联动。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const archiveSource = fs.readFileSync(path.join(root, "archive.js"), "utf8");
const mediaAccessSource = fs.readFileSync(path.join(root, "media-access.js"), "utf8");
// vm 上下文里产生的数组/对象与本上下文原型不同，比较前转成普通 JSON
const plain = (value) => JSON.parse(JSON.stringify(value));
const deepEqual = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function notFound() {
  const error = new Error("not found");
  error.name = "NotFoundError";
  return error;
}

// 内存版目录句柄：覆盖 archive.js 用到的 File System Access 接口
function createFakeDir(name) {
  const entries = new Map();
  const dir = {
    name,
    kind: "directory",
    entries,
    permission: "granted",
    async getDirectoryHandle(child, options = {}) {
      const entry = entries.get(child);
      if (entry?.kind === "directory") return entry;
      if (entry) throw new Error("type mismatch");
      if (!options.create) throw notFound();
      const created = createFakeDir(child);
      entries.set(child, created);
      return created;
    },
    async getFileHandle(child, options = {}) {
      const entry = entries.get(child);
      if (entry?.kind === "file") return entry;
      if (entry) throw new Error("type mismatch");
      if (!options.create) throw notFound();
      const file = {
        kind: "file",
        name: child,
        data: null,
        async createWritable() {
          return {
            async write(blob) { file.data = blob; },
            async close() {}
          };
        }
      };
      entries.set(child, file);
      return file;
    },
    async removeEntry(child) {
      if (!entries.has(child)) throw notFound();
      entries.delete(child);
    },
    async queryPermission() { return dir.permission; },
    async requestPermission() { return dir.permission; }
  };
  return dir;
}

function createStorage() {
  const store = {};
  const listeners = [];
  return {
    store,
    listeners,
    local: {
      async get(key) {
        if (typeof key === "string") return key in store ? { [key]: structuredClone(store[key]) } : {};
        return structuredClone(store);
      },
      async set(values) {
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          changes[key] = { newValue: value };
          store[key] = structuredClone(value);
        }
        listeners.forEach((listener) => listener(changes, "local"));
      },
      async remove() {}
    },
    onChanged: { addListener(listener) { listeners.push(listener); } }
  };
}

function loadArchive(chromeMock, extra = {}) {
  const context = {
    chrome: chromeMock,
    console,
    Blob,
    fetch,
    URL,
    Date,
    Math,
    JSON,
    Promise,
    setTimeout,
    clearTimeout,
    structuredClone,
    ...extra
  };
  vm.createContext(context);
  vm.runInContext(archiveSource, context, { filename: "archive.js" });
  return { context, Archive: context.XhsArchive };
}

async function settle(rounds = 20) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

(async () => {
  // —— 纯函数 ——
  {
    const { Archive } = loadArchive({});
    const payload = {
      exportedAt: "2026-11-19T04:05:06.000Z",
      source: { platform: "xiaohongshu", noteId: "6afd91e6000000001802d5b8" },
      note: { title: "某高校食堂/后厨:卫生问题*曝光?", author: "测试用户" }
    };
    assert.equal(Archive.captureKey(payload), "xiaohongshu|6afd91e6000000001802d5b8|2026-11-19T04:05:06.000Z");
    assert.equal(Archive.captureKey(Archive.captureMeta(payload)), Archive.captureKey(payload));
    assert.equal(
      Archive.captureKey({ exportedAt: "2026-11-19T00:00:00.000Z", source: { origin: "user_screenshot", screenshotId: "abc" } }),
      "xiaohongshu|shot-abc|2026-11-19T00:00:00.000Z"
    );
    assert.equal(Archive.captureKey({ source: { platform: "weibo", noteId: "x" } }), null, "没有采集时刻就没有存档键");

    // 与 service-worker.js 的 archiveCaptureKey 同格式：两边各自实现，这里对齐
    const swSource = fs.readFileSync(path.join(root, "service-worker.js"), "utf8");
    const swFunction = /function archiveCaptureKey\(payload\) \{[\s\S]*?\n\}/.exec(swSource)?.[0];
    assert.ok(swFunction, "service-worker.js 缺少 archiveCaptureKey");
    const swKey = vm.runInNewContext(`(${swFunction.replace("function archiveCaptureKey", "function")})`);
    for (const sample of [
      payload,
      { exportedAt: "2026-11-19T00:00:00.000Z", source: { platform: "weibo", noteId: "RnHpD2nzq" } },
      { exportedAt: "2026-11-19T00:00:00.000Z", source: { origin: "user_screenshot", screenshotId: "s1" } }
    ]) {
      assert.equal(swKey(sample), Archive.captureKey(sample));
    }

    // 文件夹名：时间_平台_标题前 20 字_帖子 ID 后 6 位，非法字符替换掉
    const name = Archive.folderName(Archive.captureMeta(payload));
    assert.match(name, /^\d{4}-\d{2}-\d{2}_\d{6}_小红书_/);
    assert.ok(name.endsWith("_02d5b8"));
    assert.doesNotMatch(name, /[\\/:*?"<>|]/);
    assert.equal(
      Archive.folderName({ origin: "screenshot", title: "", author: "某人", exportedAt: "2026-01-02T03:04:05" }),
      "2026-01-02_030405_截图_某人"
    );
    assert.match(Archive.folderName({ platform: "weibo", origin: "page", title: "", noteId: "RnHpD2nzq" }), /_微博_无标题_pD2nzq$/);
    assert.equal(Archive.sanitizeName("标题结尾带点...  ", 20), "标题结尾带点");

    // 存放文件夹的完整路径：浏览器不给，由用户粘贴；去引号和末尾斜杠，末级名要和选定文件夹一致
    deepEqual(Archive.checkFolderPath('  "D:\\舆情存档\\小红书帖文存档\\"  ', "小红书帖文存档"), { path: "D:\\舆情存档\\小红书帖文存档", ok: true, reason: "" });
    deepEqual(Archive.checkFolderPath("/Users/me/存档/", "存档"), { path: "/Users/me/存档", ok: true, reason: "" });
    assert.equal(Archive.checkFolderPath("D:\\Archive", "archive").ok, true, "Windows 路径大小写不敏感");
    assert.equal(Archive.checkFolderPath("D:\\别的文件夹", "小红书帖文存档").reason, "mismatch");
    assert.equal(Archive.checkFolderPath("   ", "小红书帖文存档").reason, "empty");

    assert.equal(Archive.imageExtension("image/webp", ""), "webp");
    assert.equal(Archive.imageExtension("", "https://wx1.sinaimg.cn/large/abc.jpeg?x=1"), "jpg");
    assert.equal(Archive.imageExtension("application/octet-stream", "https://sns-img.xhscdn.com/abc!nd_dft"), "jpg");

    // 采集数据 JSON：视频截帧的 dataUrl 不内联
    const json = JSON.parse(Archive.payloadJson({ media: { images: [{ dataUrl: "data:image/jpeg;base64,AAAA", timestampSec: 3 }] } }));
    assert.equal(json.media.images[0].dataUrl, "（已另存为图片文件）");
    assert.equal(json.media.images[0].timestampSec, 3);

    // 拼接方案：各屏首尾相接、不重叠不留缝，超高按上限分张
    const rect = { left: 600, top: 80, width: 400, height: 700 };
    const segments = [
      { from: 900, to: 1600, scrollTop: 900, rect, scale: 2 },
      { from: 1600, to: 2300, scrollTop: 1600, rect, scale: 2 },
      { from: 2300, to: 2600, scrollTop: 1900, rect, scale: 2 }
    ];
    const plan = Archive.planComposite(segments, 900, 2600, 1500);
    assert.equal(plan.width, 800);
    assert.equal(plan.height, 3400);
    assert.equal(plan.parts.length, 3);
    deepEqual(plan.parts.map((part) => part.height), [1500, 1500, 400]);
    const covered = plan.parts.flatMap((part, partIndex) => part.draws.map((draw) => ({
      top: partIndex * 1500 + draw.dy,
      bottom: partIndex * 1500 + draw.dy + draw.sh
    }))).sort((a, b) => a.top - b.top);
    assert.equal(covered[0].top, 0);
    covered.forEach((range, index) => {
      if (index) assert.equal(range.top, covered[index - 1].bottom, "拼接处出现重叠或缝隙");
    });
    assert.equal(covered[covered.length - 1].bottom, 3400);
    // 第三屏滚动被夹在底部（scrollTop 1900）：内容 y=2300 在画面里位于 (80 + 400) * 2 = 960 像素处，
    // 它横跨第 2、3 张：第 2 张取 960 起 200 像素，第 3 张接着从 1160 起取 400 像素
    const thirdInPart2 = plan.parts[1].draws.find((draw) => draw.index === 2);
    const thirdInPart3 = plan.parts[2].draws.find((draw) => draw.index === 2);
    deepEqual([thirdInPart2.sy, thirdInPart2.sh, thirdInPart2.dy], [960, 200, 1300]);
    deepEqual([thirdInPart3.sy, thirdInPart3.sh, thirdInPart3.dy], [1160, 400, 0]);
    const firstDraw = plan.parts[0].draws[0];
    assert.equal(firstDraw.sx, 1200);
    assert.equal(firstDraw.sy, 160);

    // 删除联动：只删「被删记录引用、且没有现存记录再引用」的文件夹
    const index = [
      { folder: "A", historyIds: ["h1"] },
      { folder: "B", historyIds: ["h1", "h2"] },
      { folder: "C", historyIds: ["h3"] },
      { folder: "D", historyIds: ["h1", "evicted"] },
      { folder: "E", historyIds: [] }
    ];
    const released = Archive.foldersToRelease(index, ["h1"], ["h2", "h3"]);
    deepEqual(released.release.map((entry) => entry.folder), ["A", "D"]);
    deepEqual(released.keep.map((entry) => entry.folder), ["B", "C", "E"]);
    deepEqual(released.keep.find((entry) => entry.folder === "B").historyIds, ["h2"]);
    deepEqual(Archive.foldersToRelease(index, ["h1", "h2", "h3"], []).release.map((entry) => entry.folder), ["A", "B", "C", "D"]);
    deepEqual(Archive.entriesForHistory(index, "h2").map((entry) => entry.folder), ["B"]);
  }

  // —— v0.21.3 微博配图防盗链：用 declarativeNetRequest 只给本扩展自己的 sinaimg 请求补 Referer ——
  {
    // 规则形状：改的是 Referer，条件是 sinaimg 的 XHR、发起方限本扩展（initiatorDomains 用扩展 ID）
    const rules = [];
    const chromeMock = {
      runtime: { id: "testextensionid" },
      declarativeNetRequest: {
        async updateDynamicRules(options) {
          rules.push(options);
        }
      }
    };
    const mediaContext = { chrome: chromeMock, console, Promise };
    vm.createContext(mediaContext);
    vm.runInContext(mediaAccessSource, mediaContext, { filename: "media-access.js" });
    const Media = mediaContext.XhsMediaAccess;
    const rule = plain(Media.weiboMediaRefererRule("testextensionid"));
    assert.equal(rule.id, Media.RULE_ID);
    deepEqual(rule.action.requestHeaders, [
      { header: "Referer", operation: "set", value: "https://weibo.com/" }
    ]);
    deepEqual(rule.condition.requestDomains, ["sinaimg.cn"]);
    deepEqual(rule.condition.resourceTypes, ["xmlhttprequest"]);
    deepEqual(rule.condition.initiatorDomains, ["testextensionid"], "规则只能匹配本扩展发出的请求");

    assert.equal(await Media.ensureWeiboMediaReferer(), true);
    assert.equal(await Media.ensureWeiboMediaReferer(), true, "重复调用不能重复注册");
    assert.equal(rules.length, 1, "规则只注册一次");
    deepEqual(rules[0].removeRuleIds, [Media.RULE_ID]);
    deepEqual(plain(rules[0].addRules), [rule]);

    // 没有 declarativeNetRequest 权限时（Node 测试、旧版浏览器）安静返回 false，不抛错
    const noApi = { chrome: {}, console, Promise };
    vm.createContext(noApi);
    vm.runInContext(mediaAccessSource, noApi, { filename: "media-access.js" });
    assert.equal(await noApi.XhsMediaAccess.ensureWeiboMediaReferer(), false);

    // 注册接口失败时不能挡住配图下载；失败不缓存（下次取图重试），只警告一次
    let attempts = 0;
    const warnings = [];
    const brokenApi = {
      chrome: {
        runtime: { id: "testextensionid" },
        declarativeNetRequest: {
          async updateDynamicRules() {
            attempts += 1;
            throw new Error("rule failed");
          }
        }
      },
      console: { warn: (message) => warnings.push(String(message)) },
      Promise
    };
    vm.createContext(brokenApi);
    vm.runInContext(mediaAccessSource, brokenApi, { filename: "media-access.js" });
    assert.equal(await brokenApi.XhsMediaAccess.ensureWeiboMediaReferer(), false);
    assert.equal(await brokenApi.XhsMediaAccess.ensureWeiboMediaReferer(), false, "注册失败不缓存，下一次还要试");
    assert.equal(attempts, 2, "注册失败后应重试而不是永久缓存失败结果");
    assert.equal(warnings.length, 1, "注册失败只警告一次，避免每张图都刷警告");
  }

  // —— 存档下载配图：先注册补 Referer 的规则，再 fetch 图片；文件名按返回类型定扩展名 ——
  {
    const order = [];
    const ruleDelayMs = 5;
    const imageContext = {
      chrome: {
        runtime: { id: "testextensionid" },
        declarativeNetRequest: {
          // 故意异步完成：archive.js 若漏掉 await，fetch 会先于 rule 记录，断言能发现
          async updateDynamicRules() {
            await new Promise((resolve) => setTimeout(resolve, ruleDelayMs));
            order.push("rule");
          }
        }
      },
      console,
      Blob,
      URL,
      Date,
      Math,
      JSON,
      Promise,
      setTimeout,
      clearTimeout,
      structuredClone,
      fetch: async (url) => {
        order.push(`fetch:${url}`);
        return { ok: true, blob: async () => new Blob(["img"], { type: "image/jpeg" }) };
      }
    };
    vm.createContext(imageContext);
    vm.runInContext(mediaAccessSource, imageContext, { filename: "media-access.js" });
    vm.runInContext(archiveSource, imageContext, { filename: "archive.js" });
    const media = await imageContext.XhsArchive.collectMediaFiles({
      media: { images: [{ url: "https://wx3.sinaimg.cn/large/4aec4d76ly1ih0ock070wj20nx0tngp0.jpg" }] }
    });
    deepEqual(order, ["rule", "fetch:https://wx3.sinaimg.cn/large/4aec4d76ly1ih0ock070wj20nx0tngp0.jpg"], "补 Referer 的规则必须先于图片请求");
    assert.equal(media.failed, 0);
    deepEqual(media.files.map((file) => file.name), ["配图-01.jpg"]);

    // 没加载 media-access.js 时（Node 测试、旧页面缓存）照旧下载，不因缺规则报错
    const { Archive } = loadArchive({}, {
      fetch: async () => ({ ok: true, blob: async () => new Blob(["img"], { type: "image/webp" }) })
    });
    const fallback = await Archive.collectMediaFiles({ media: { images: [{ url: "https://sns-webpic-qc.xhscdn.com/a.webp" }] } });
    assert.equal(fallback.failed, 0);
    deepEqual(fallback.files.map((file) => file.name), ["配图-01.webp"]);
  }

  // —— 页面测量：微博截取正文那一栏，顶部固定导航与吸顶返回栏连在一起算遮挡 ——
  {
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const element = (rect, position = "static") => ({ rect, position, getBoundingClientRect: () => rect });
    const article = element(box(211, 114, 640, 697));
    const column = element(box(210, 114, 642, 4886));
    column.contains = (node) => node === article;
    column.querySelectorAll = () => [];
    const tab = element(box(211, 904, 640, 46));
    tab.parentElement = column;
    const nav = element(box(0, 0, 1200, 60), "fixed");
    const stickyCard = element(box(210, 68, 642, 46), "sticky");
    const leftNav = element(box(20, 68, 182, 575), "sticky");
    const body = { querySelectorAll: (selector) => (selector === "*" ? [nav, stickyCard, leftNav] : []) };
    column.parentElement = body;
    const documentMock = {
      body,
      scrollingElement: { scrollHeight: 5100 },
      documentElement: { clientWidth: 1200, clientHeight: 800 },
      querySelector: (selector) => ({ ".wbpro-tab3": tab, article }[selector] || null)
    };
    const pageContext = {
      document: documentMock,
      window: { scrollY: 0, innerWidth: 1215, scrollTo() {} },
      getComputedStyle: (node) => ({ position: node.position }),
      Event: class {},
      Date,
      Math,
      Array,
      setTimeout
    };
    const { Archive } = loadArchive({});
    vm.createContext(pageContext);
    const measure = vm.runInContext(`(${Archive.pageMeasure.toString()})`, pageContext);
    const geometry = await measure("weibo", null);
    deepEqual(geometry.rect, { left: 210, top: 0, width: 642, height: 800 });
    assert.equal(geometry.inset, 114, "顶部导航 60px 与吸顶返回栏（68–114px）应合并为遮挡");
    assert.equal(geometry.bottomInset, 0);
    assert.equal(geometry.contentEnd, 5000);

    const commentRange = vm.runInContext(`(${Archive.weiboCommentRange.toString()})`, pageContext);
    assert.equal(commentRange().startY, 811);
  }

  // —— 页面测量：小红书窄窗口上下排列，.note-scroller 不再滚动，滚的是外层弹层 ——
  {
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const mask = {
      style: { overflowY: "auto", position: "fixed" },
      scrollTop: 0,
      scrollHeight: 4000,
      clientHeight: 900,
      clientWidth: 885,
      clientLeft: 0,
      clientTop: 0,
      getBoundingClientRect: () => box(0, 0, 900, 900),
      dispatchEvent() {},
      querySelectorAll: () => [],
      contains: (node) => node === mask || node === note || node === inside
    };
    const commentsBox = { getBoundingClientRect: () => box(40, 1500 - mask.scrollTop, 820, 1000) };
    const comments = [1600, 1700].map((top) => ({ getBoundingClientRect: () => box(40, top - mask.scrollTop, 820, 90) }));
    const note = {
      style: { overflowY: "visible", position: "static" },
      scrollHeight: 3900,
      clientHeight: 3900,
      parentElement: mask,
      getBoundingClientRect: () => box(40, 60 - mask.scrollTop, 820, 3900),
      querySelector: (selector) => (selector === ".comments-container" ? commentsBox : null),
      querySelectorAll: (selector) => (selector === ".parent-comment" ? comments : [])
    };
    const inside = {};
    const header = { style: { position: "fixed" } };
    const body = { querySelectorAll: () => [] };
    mask.parentElement = body;
    const pageContext = {
      document: {
        body,
        documentElement: { clientWidth: 900, clientHeight: 900 },
        scrollingElement: { scrollHeight: 900, clientHeight: 900 },
        querySelector: (selector) => (selector === ".note-scroller" ? note : null),
        // 弹层自带的顶栏（0–56px）盖在滚动区域上沿，不在滚动容器里
        elementFromPoint: (x, y) => (y < 56 ? header : inside)
      },
      window: { scrollY: 0, innerWidth: 900, scrollTo() {} },
      getComputedStyle: (node) => node.style || { overflowY: "visible", position: "static" },
      Event: class {},
      Date,
      Math,
      Array,
      setTimeout
    };
    const { Archive } = loadArchive({});
    vm.createContext(pageContext);
    const measure = vm.runInContext(`(${Archive.pageMeasure.toString()})`, pageContext);
    const geometry = await measure("xhs", 1000);
    assert.equal(mask.scrollTop, 1000, "应滚动外层弹层");
    deepEqual(geometry.rect, { left: 40, top: 0, width: 820, height: 900 });
    assert.equal(geometry.scrollTop, 1000);
    assert.equal(geometry.contentEnd, 4000);
    assert.equal(geometry.inset, 56, "弹层顶栏盖住的部分算遮挡");
    assert.equal(geometry.bottomInset, 0);
    deepEqual(geometry.anchors, { box: 1500, items: [1600, 1700] });
    const range = vm.runInContext(`(${Archive.xhsCommentRange.toString()})`, pageContext)(50);
    deepEqual(range, { startY: 1500, endY: 2500, comments: 2 });

    // 宽窗口：.note-scroller 自己在滚，照旧截它
    note.scrollHeight = 5000;
    note.clientHeight = 700;
    note.clientWidth = 400;
    note.clientLeft = 0;
    note.clientTop = 0;
    note.style = { overflowY: "auto", position: "static" };
    note.scrollTop = 0;
    note.dispatchEvent = () => {};
    note.getBoundingClientRect = () => box(500, 100, 410, 700);
    mask.scrollTop = 0;
    pageContext.document.elementFromPoint = () => inside;
    mask.contains = () => true;
    note.contains = () => true;
    const wide = await measure("xhs", 300);
    assert.equal(note.scrollTop, 300);
    assert.equal(mask.scrollTop, 0);
    deepEqual(wide.rect, { left: 500, top: 100, width: 400, height: 700 });
    assert.equal(wide.scrollTop, 300);
  }

  // —— 拼接防护：截取位置超出这一屏画面时报错，不再静默拼出空白图 ——
  {
    class FakeCanvas {
      getContext() { return { drawImage() {} }; }
      async convertToBlob() { return new Blob(["png"]); }
    }
    const { Archive } = loadArchive({}, {
      createImageBitmap: async () => ({ width: 1000, height: 800, close() {} }),
      OffscreenCanvas: FakeCanvas
    });
    const tall = { left: 0, top: 0, width: 500, height: 3000 };
    await assert.rejects(
      Archive.composeCommentFiles([{ dataUrl: PNG_DATA_URL, from: 0, to: 2000, scrollTop: 0, rect: tall, innerWidth: 500 }]),
      /超出画面/
    );
  }

  // —— 截图流程：初始屏 + 评论区按屏截取拼接，结束后恢复滚动位置 ——
  async function runCapture({ activeAfter = Infinity, permission = true, rangeError = null, shouldStop } = {}) {
    const calls = { executed: [], captures: 0, restored: null, draws: [] };
    let tabsGetCount = 0;
    let scrollTop = 0;
    const chromeMock = {
      permissions: { contains: async () => permission },
      windows: { get: async () => ({ state: "normal" }) },
      tabs: {
        get: async (tabId) => {
          tabsGetCount += 1;
          return { id: tabId, windowId: 1, active: tabsGetCount <= activeAfter };
        },
        captureVisibleTab: async () => {
          calls.captures += 1;
          return PNG_DATA_URL;
        }
      },
      scripting: {
        executeScript: async ({ func, args }) => {
          calls.executed.push(func.name);
          if (func.name === "pageScrollPosition") return [{ result: 120 }];
          if (func.name === "pageRestoreScroll") {
            calls.restored = args[1];
            return [{ result: true }];
          }
          if (func.name === "xhsCommentRange") {
            return [{ result: rangeError ? { error: rangeError } : { startY: 900, endY: 2600, comments: 12 } }];
          }
          if (func.name === "pageMeasure") {
            if (args[1] != null) scrollTop = Math.max(0, Math.min(3000 - 700, args[1]));
            return [{
              result: {
                scrollTop,
                contentEnd: 3000,
                rect: { left: 600, top: 80, width: 400, height: 700 },
                inset: 0,
                bottomInset: 0,
                innerWidth: 1000
              }
            }];
          }
          return [{ result: null }];
        }
      }
    };
    class FakeCanvas {
      constructor(width, height) {
        this.width = width;
        this.height = height;
      }
      getContext() {
        return { drawImage: (...drawArgs) => calls.draws.push({ canvasHeight: this.height, args: drawArgs }) };
      }
      async convertToBlob() { return new Blob(["png"], { type: "image/png" }); }
    }
    const { Archive } = loadArchive(chromeMock, {
      createImageBitmap: async () => ({ width: 2000, height: 1600, close() {} }),
      OffscreenCanvas: FakeCanvas
    });
    let result;
    let error;
    const progress = [];
    try {
      result = await Archive.captureScreens({ tabId: 7, platform: "xiaohongshu", limit: 50, onProgress: (text) => progress.push(text), shouldStop });
    } catch (caught) {
      error = caught;
    }
    return { Archive, calls, result, error, progress };
  }

  // v0.24.3 停止任务：截到一半停下，下一屏不再截，滚动位置照样恢复
  {
    const unstopped = await runCapture({ shouldStop: () => false });
    assert.equal(unstopped.calls.captures, 4, "对照：不停止时截 4 屏");
    const capturedBeforeStop = [];
    const half = await runCapture({
      shouldStop: () => {
        capturedBeforeStop.push(1);
        return capturedBeforeStop.length > 2;
      }
    });
    assert.equal(half.error?.message, half.Archive.STOPPED_MESSAGE);
    assert.ok(half.calls.captures < 4, "停止后不再继续截");
    assert.equal(half.calls.restored, 120, "停止后也要恢复原来的滚动位置");
  }

  {
    const { Archive, calls, result, progress } = await runCapture();
    deepEqual(result.files.map((file) => file.name), ["01-帖文初始屏.png", "02-评论区长截图.png"]);
    deepEqual(result.warnings, []);
    assert.equal(calls.captures, 4, "初始屏 1 张 + 评论区 900→2600 每屏 700px 共 3 张");
    assert.equal(calls.restored, 120, "截完要恢复原来的滚动位置");
    assert.ok(progress.includes("正在截取评论区（第 3 屏）"));
    const drawnHeight = calls.draws.reduce((sum, draw) => sum + draw.args[4], 0);
    assert.equal(drawnHeight, 3400, "拼接高度应等于评论区高度 × 缩放");
    assert.equal(Archive.FILE_NAMES.firstScreen, "01-帖文初始屏.png");
  }

  {
    // 第 3 次查询页签时已被切走：停止截图、带回已截到的初始屏，仍恢复滚动位置
    const { Archive, calls, error } = await runCapture({ activeAfter: 3 });
    assert.equal(error?.message, Archive.SWITCHED_MESSAGE);
    deepEqual(error.partialFiles.map((file) => file.name), ["01-帖文初始屏.png"]);
    assert.equal(calls.restored, 120);
  }

  {
    const { Archive, error, calls } = await runCapture({ permission: false });
    assert.equal(error?.message, Archive.PERMISSION_MESSAGE);
    assert.equal(calls.captures, 0);
  }

  {
    const { result } = await runCapture({ rangeError: "页面上找不到评论区" });
    deepEqual(result.files.map((file) => file.name), ["01-帖文初始屏.png"]);
    assert.match(result.warnings[0], /评论区未截取：页面上找不到评论区/);
  }

  // —— 边加载边截：帧校验、覆盖规划与收尾补截 ——
  {
    const { Archive } = loadArchive({});
    const rect = { left: 600, top: 80, width: 400, height: 700 };
    // 截图后没变：位移 0；帧里的评论间距变了：作废；截图时还没出现、或位于帧下方的评论不影响
    const frame = { scrollTop: 800, rect, anchors: { box: 900, items: [1000, 1300, 1600] } };
    assert.equal(Archive.frameOffset(frame, { box: 900, items: [1000, 1300, 1600, 1900] }), 0);
    assert.equal(Archive.frameOffset(frame, { box: 900, items: [1000, 1350, 1650] }), null);
    assert.equal(Archive.frameOffset({ ...frame, anchors: { box: 900, items: [1000, 1300, 2600] } }, { box: 900, items: [1000, 1300, 2700] }), 0,
      "截图时位于这一帧下方的评论移动不影响这一帧");
    assert.equal(Archive.frameOffset(frame, { box: 950, items: [1050, 1350, 1650] }), 50, "评论区整体下移：画面没变，按新位置复用");
    assert.equal(Archive.frameOffset(frame, { box: 900, items: [1000] }), null, "截图时可见的评论消失了，这一帧作废");
    assert.equal(Archive.frameOffset(frame, { box: 901, items: [1001, 1300.5] }), 0, "1.5px 以内的抖动视为没动");
    // 帧顶上方的评论变高把这一帧整体推下去：只要帧里和帧顶上方最近的锚点一起平移，就复用
    const lower = { scrollTop: 1400, rect, anchors: { box: 900, items: [1000, 1300, 1600, 1900] } };
    assert.equal(Archive.frameOffset(lower, { box: 900, items: [1030, 1330, 1630, 1930] }), 30, "楼上评论变高，后面的帧不再作废");
    assert.equal(Archive.frameOffset(lower, { box: 900, items: [1000, 1300, 1630, 1930] }), null,
      "横跨帧顶的那条评论自己变高了，帧里画面已不对，作废");
    assert.equal(Archive.frameOffset({ scrollTop: 0, rect, anchors: { box: 900, items: [] } }, { box: 960, items: [] }), 0,
      "截图时还看不到评论区的帧不受评论区移动影响");

    const plan = Archive.planCoverage([
      { scrollTop: 800, rect, inset: 0, bottomInset: 0 },
      { scrollTop: 1300, rect, inset: 0, bottomInset: 0 },
      { scrollTop: 2400, rect, inset: 0, bottomInset: 0 }
    ], 900, 3000);
    deepEqual(plan.segments, [
      { index: 0, from: 900, to: 1500 },
      { index: 1, from: 1500, to: 2000 },
      { index: 2, from: 2400, to: 3000 }
    ]);
    deepEqual(plan.gaps, [{ from: 2000, to: 2400 }]);
    deepEqual(Archive.planCoverage([], 900, 1200).gaps, [{ from: 900, to: 1200 }]);
  }

  {
    // 收尾：A、C 两帧仍有效，B 截完后上方评论下移了 50px（作废），B 的位置补截一屏
    const rect = { left: 600, top: 80, width: 400, height: 700 };
    const finalAnchors = { box: 900, items: [1000, 1300, 1650, 2050] };
    const frames = [
      { dataUrl: "A", scrollTop: 800, rect, inset: 0, bottomInset: 0, innerWidth: 1000, anchors: { box: 900, items: [1000, 1300] } },
      { dataUrl: "B", scrollTop: 1374, rect, inset: 0, bottomInset: 0, innerWidth: 1000, anchors: { box: 900, items: [1000, 1300, 1600] } },
      { dataUrl: "C", scrollTop: 1948, rect, inset: 0, bottomInset: 0, innerWidth: 1000, anchors: { box: 900, items: [1000, 1300, 1650, 2050] } }
    ];
    let captures = 0;
    let scrollTop = 1948;
    const chromeMock = {
      permissions: { contains: async () => true },
      windows: { get: async () => ({ state: "normal" }) },
      tabs: {
        get: async (tabId) => ({ id: tabId, windowId: 1, active: true }),
        captureVisibleTab: async () => { captures += 1; return PNG_DATA_URL; }
      },
      scripting: {
        executeScript: async ({ func, args }) => {
          if (func.name === "xhsCommentRange") return [{ result: { startY: 900, endY: 2600, comments: 4 } }];
          if (func.name === "pageMeasure") {
            if (args[1] != null) scrollTop = Math.max(0, Math.min(3000 - 700, args[1]));
            return [{ result: { scrollTop, contentEnd: 3000, rect, inset: 0, bottomInset: 0, innerWidth: 1000, anchors: finalAnchors } }];
          }
          return [{ result: null }];
        }
      }
    };
    const { Archive } = loadArchive(chromeMock);
    const topUps = [];
    // v0.24.3 任务被停止：不再补截，直接报停止
    const stoppedFinish = await Archive.liveFinish(7, frames, 50, null, () => true).catch((error) => error);
    assert.equal(stoppedFinish.message, Archive.STOPPED_MESSAGE);
    assert.equal(captures, 0, "停止后一屏都不截");
    const finished = await Archive.liveFinish(7, frames, 50, (screen) => topUps.push(screen));
    assert.equal(finished.reused, 2);
    assert.equal(finished.topUp, 1);
    deepEqual(topUps, [1]);
    assert.equal(captures, 1, "只补截作废那一帧的位置");
    deepEqual(finished.segments.map((segment) => [segment.dataUrl === PNG_DATA_URL ? "补" : segment.dataUrl, segment.from, segment.to]), [
      ["A", 900, 1500], ["补", 1500, 1948], ["C", 1948, 2600]
    ]);
    deepEqual(finished.warnings, []);

    // 帧都有效时一屏都不补
    captures = 0;
    const allValid = await Archive.liveFinish(7, [frames[0], { ...frames[1], anchors: { box: 900, items: [1000, 1300, 1650] } }, frames[2]], 50);
    assert.equal(allValid.topUp, 0);
    assert.equal(captures, 0);

    // 评论区在截完后整体下移 50px（例如帖文配图晚加载）：三帧都按新位置复用，一屏都不补
    captures = 0;
    const shiftedFrames = [
      { ...frames[0], anchors: { box: 850, items: [950, 1250] } },
      { ...frames[1], anchors: { box: 850, items: [950, 1250, 1600] } },
      { ...frames[2], anchors: { box: 850, items: [950, 1250, 1600, 2000] } }
    ];
    const shifted = await Archive.liveFinish(7, shiftedFrames, 50);
    assert.equal(shifted.topUp, 0, "整体平移不该触发补截");
    assert.equal(shifted.shifted, 3);
    assert.equal(captures, 0);
    deepEqual(shifted.segments.map((segment) => [segment.dataUrl, segment.from, segment.to, segment.scrollTop]), [
      ["A", 900, 1550, 850], ["B", 1550, 2124, 1424], ["C", 2124, 2600, 1998]
    ]);
  }

  // —— 写文件、重名、删除与索引 ——
  {
    const storage = createStorage();
    const { Archive } = loadArchive({ storage });
    const rootDir = createFakeDir("舆情存档");
    const first = await Archive.createFolder(rootDir, "2026-11-19_120000_小红书_标题");
    const second = await Archive.createFolder(rootDir, "2026-11-19_120000_小红书_标题");
    assert.equal(first, "2026-11-19_120000_小红书_标题");
    assert.equal(second, "2026-11-19_120000_小红书_标题-2");
    await Archive.writeFiles(rootDir, first, [
      { name: "概括.txt", blob: Archive.textBlob("★ 标题\n正文") },
      { name: "采集数据.json", blob: Archive.jsonBlob({ a: 1 }) }
    ]);
    const folder = rootDir.entries.get(first);
    deepEqual([...folder.entries.keys()], ["概括.txt", "采集数据.json"]);
    assert.equal(await folder.entries.get("概括.txt").data.text(), "★ 标题\n正文");
    await Archive.removeFolder(rootDir, first);
    await Archive.removeFolder(rootDir, "不存在的文件夹");
    assert.ok(!rootDir.entries.has(first));

    await Archive.upsertIndexEntry({ folder: "F1", key: "k1", files: ["a"], historyIds: ["h1"] });
    await Archive.upsertIndexEntry({ folder: "F1", key: "k1", files: ["a", "b"], historyIds: ["h2"] });
    await Archive.linkIndexHistory("k1", "h3");
    await Archive.linkIndexHistory("k1", "h3");
    const stored = await Archive.getIndex();
    assert.equal(stored.length, 1);
    deepEqual(stored[0].files, ["a", "b"]);
    deepEqual(stored[0].historyIds, ["h1", "h2", "h3"]);

    const settings = await Archive.setSettings({ enabled: true });
    assert.equal(settings.enabled, true);
    assert.equal((await Archive.getSettings()).enabled, true);
    assert.equal((await Archive.getSettings()).folderPath, "");
    await Archive.setSettings({ folderPath: "D:\\舆情存档" });
    const withPath = await Archive.getSettings();
    assert.equal(withPath.folderPath, "D:\\舆情存档");
    assert.equal(withPath.enabled, true, "记路径不影响开关");
  }

  // —— 侧边栏联动：开启存档 → 采集时带 archive 标记 → 收到截图信号截图 → 概括完写入文件夹 → 删除历史时删文件夹 ——
  {
    const pageUrl = "https://www.xiaohongshu.com/explore/6afd91e6000000001802d5b8?xsec_token=t";
    const elements = {};
    const element = () => ({
      hidden: true, disabled: false, checked: true, textContent: "", value: "", innerHTML: "",
      dataset: {}, attributes: {}, style: {}, listeners: {},
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      removeAttribute(name) { delete this.attributes[name]; },
      select() {}, focus() {}, contains() { return false; }
    });
    const storage = createStorage();
    const rootDir = createFakeDir("舆情存档");
    let runtimeListener = null;
    const tabMessages = [];
    const captureCalls = [];
    let historyItems = [];
    const payload = {
      exportedAt: "2026-11-19T04:05:06.000Z",
      source: { platform: "xiaohongshu", noteId: "6afd91e6000000001802d5b8", url: pageUrl },
      note: { title: "测试帖文", author: "测试用户" },
      commentExport: { extractedTopLevelCount: 3 },
      media: { images: [{ url: "https://sns-img.xhscdn.com/a" }] }
    };
    const result = {
      text: "★ 测试标题\n测试正文",
      createdAt: Date.now(),
      historyId: "hist-1",
      evidence: { topLevelComments: 3 },
      notification: null
    };
    let readySender = { id: undefined, tab: { id: 7 } };
    let tabsActivated = null;
    let tabsRemoved = null;
    let mergeCaptureCount = 0;
    let failNextSummary = false;
    let liveNext = false;
    const liveCalls = [];
    const livePayload = { ...payload, exportedAt: "2026-11-19T08:00:00.000Z" };
    const askFrame = (phase, sender = { tab: { id: 7 } }) => new Promise((resolve) => {
      const keep = runtimeListener({ type: "XHS_ARCHIVE_FRAME", pageSessionId: "ps-7", phase }, sender, resolve);
      if (keep !== true) resolve(null);
    });
    const framePhases = [];
    const RETRY_TEXT = ["★ 重试标题", "重试正文"].join("\n");
    const retryPayload = { ...payload, exportedAt: "2026-11-19T07:00:00.000Z" };
    let lastMergeKey = null;
    const context = {
      chrome: {
        storage,
        cookies: { get: async () => ({ name: "web_session", value: "session" }) },
        runtime: {
          onMessage: { addListener(listener) { runtimeListener = listener; } },
          openOptionsPage() {},
          sendMessage: async (message) => {
            if (message.type === "XHS_AI_HISTORY_LIST") return { ok: true, items: historyItems };
            if (message.type === "XHS_AI_MERGE_ADD") return { ok: true, basket: [{ id: "note:a" }, { id: `note:${payload.source.noteId}` }] };
            if (message.type === "XHS_AI_MERGE_SUMMARIZE") {
              return {
                ok: true,
                result: {
                  text: "★ 合并标题\n合并正文", historyId: "hist-merge", merged: true, postCount: 2,
                  itemIds: ["note:a", `note:${payload.source.noteId}`], captureKeys: [lastMergeKey], evidence: {}, notification: null
                }
              };
            }
            if (message.type === "XHS_AI_HISTORY_REMOVE") {
              historyItems = historyItems.filter((item) => item.id !== message.id);
              return { ok: true };
            }
            return { ok: true };
          }
        },
        scripting: { executeScript: async () => [] },
        tabs: {
          query: async () => [{ id: 7, url: pageUrl }],
          get: async (tabId) => ({ id: tabId, url: pageUrl, active: true }),
          update: async () => ({}),
          onActivated: { addListener(listener) { tabsActivated = listener; } },
          onRemoved: { addListener(listener) { tabsRemoved = listener; } },
          onUpdated: { addListener() {} },
          sendMessage: async (tabId, message) => {
            tabMessages.push(message);
            if (message.type === "XHS_PAGE_CONTEXT") return { ok: true, pageSessionId: "ps-7", pageUrl, noteId: payload.source.noteId };
            if (message.type === "XHS_CAPTURE_FOR_MERGE") {
              // 「加入清单」没有模型调用：采集响应可能先于截图信号到达
              mergeCaptureCount += 1;
              const mergePayload = { ...payload, exportedAt: `2026-11-19T06:00:0${mergeCaptureCount}.000Z` };
              lastMergeKey = `xiaohongshu|${payload.source.noteId}|${mergePayload.exportedAt}`;
              setTimeout(() => runtimeListener({ type: "XHS_ARCHIVE_PAGE_READY", pageSessionId: "ps-7", payload: mergePayload }, { tab: { id: 7 } }, () => {}), 5);
              return { ok: true, payload: mergePayload };
            }
            if (message.type === "XHS_CAPTURE_AND_SUMMARIZE" && message.payload) {
              // 重新生成：复用失败时留下的 payload，不再采集
              return { ok: true, result: { ...result, text: RETRY_TEXT, historyId: "hist-retry" }, capture: message.payload };
            }
            if (message.type === "XHS_CAPTURE_AND_SUMMARIZE" && liveNext) {
              liveNext = false;
              // 小红书采集脚本：加载评论时每滚一步请侧边栏截一帧，收尾后才恢复滚动、发截图信号
              assert.equal(await askFrame("frame", { tab: { id: 8 } }), null, "别的页签的截图请求不响应");
              for (const phase of ["start", "frame", "frame", "end"]) framePhases.push([phase, (await askFrame(phase))?.ok]);
              runtimeListener({ type: "XHS_ARCHIVE_PAGE_READY", pageSessionId: "ps-7", payload: livePayload }, { tab: { id: 7 } }, () => {});
              return { ok: true, result: { ...result, historyId: "hist-live" }, capture: livePayload };
            }
            if (message.type === "XHS_CAPTURE_AND_SUMMARIZE" && failNextSummary) {
              failNextSummary = false;
              runtimeListener({ type: "XHS_ARCHIVE_PAGE_READY", pageSessionId: "ps-7", payload: retryPayload }, { tab: { id: 7 } }, () => {});
              // 后台工作流在失败时保留 payload，侧边栏据此可以「重新生成」
              runtimeListener({
                type: "XHS_AI_WORKFLOW_STATE",
                workflow: { tabId: 7, pageSessionId: "ps-7", pageUrl, status: "error", capture: retryPayload, error: "模型请求失败" }
              }, {}, () => {});
              return { ok: false, error: "模型请求失败" };
            }
            if (message.type === "XHS_CAPTURE_AND_SUMMARIZE") {
              // 内容脚本采集完先发截图信号，再返回概括结果
              runtimeListener({ type: "XHS_ARCHIVE_PAGE_READY", pageSessionId: "ps-7", payload }, readySender, () => {});
              return { ok: true, result, capture: payload };
            }
            return { ok: true };
          }
        },
        windows: { WINDOW_ID_NONE: -1, update: async () => {}, onFocusChanged: { addListener() {} } }
      },
      document: {
        querySelector: (selector) => {
          if (!elements[selector]) elements[selector] = element();
          return elements[selector];
        },
        execCommand: () => true,
        addEventListener: () => {}
      },
      navigator: { clipboard: { writeText: async () => {} } },
      confirm: () => true,
      console, Intl, URL, Date, Math, JSON, Blob, fetch, Promise, setTimeout, clearTimeout, structuredClone
    };
    vm.createContext(context);
    vm.runInContext(archiveSource, context, { filename: "archive.js" });
    const real = context.XhsArchive;
    context.XhsArchive = {
      ...real,
      getRootHandle: async () => rootDir,
      permissionState: async (handle) => (handle ? "granted" : "none"),
      captureScreens: async (options) => {
        captureCalls.push(options);
        return {
          files: [
            { name: real.FILE_NAMES.firstScreen, blob: new Blob(["first"]) },
            { name: `${real.FILE_NAMES.comments}.png`, blob: new Blob(["long"]) }
          ],
          warnings: []
        };
      },
      collectMediaFiles: async () => ({ files: [{ name: "配图-01.jpg", blob: new Blob(["img"]) }], failed: 0 }),
      liveStart: async (tabId) => {
        liveCalls.push(["start", tabId]);
        return { file: { name: real.FILE_NAMES.firstScreen, blob: new Blob(["first"]) }, frame: { scrollTop: 0 } };
      },
      liveFrame: async (tabId) => {
        liveCalls.push(["frame", tabId]);
        return { scrollTop: liveCalls.length * 500 };
      },
      liveFinish: async (tabId, frames) => {
        liveCalls.push(["finish", tabId, frames.length]);
        return { segments: [{ from: 900, to: 1500 }], warnings: [], topUp: 0, reused: 1 };
      },
      composeCommentFiles: async (segments) => [{ name: `${real.FILE_NAMES.comments}.png`, blob: new Blob([`long-${segments.length}`]) }]
    };
    await storage.local.set({ [real.SETTINGS_KEY]: { enabled: true } });
    vm.runInContext(fs.readFileSync(path.join(root, "panel.js"), "utf8"), context, { filename: "panel.js" });
    await settle();
    assert.equal(elements["#archive-hint"].hidden, false, "开启存档后提取按钮下要提醒不要切换页签");
    assert.doesNotMatch(elements["#archive-hint"].textContent, /还没有选择存放文件夹/);
    // 开启了存档却没选文件夹：提取前就在侧边栏提醒
    const withRoot = context.XhsArchive.getRootHandle;
    context.XhsArchive.getRootHandle = async () => null;
    await context.refreshArchiveSettings();
    assert.equal(elements["#archive-hint"].hidden, false);
    assert.match(elements["#archive-hint"].textContent, /还没有选择存放文件夹/);
    context.XhsArchive.getRootHandle = withRoot;
    await context.refreshArchiveSettings();
    assert.doesNotMatch(elements["#archive-hint"].textContent, /还没有选择存放文件夹/);

    // 长截图暂存时会切段：存档取原始上传文件，同一张长图只存一次
    const longOriginal = new Blob(["original-long"], { type: "image/png" });
    const sources = context.shotArchiveSources([
      { dataUrl: "data:image/png;base64,AAAA", sourceFile: longOriginal },
      { dataUrl: "data:image/png;base64,BBBB", sourceFile: longOriginal },
      { dataUrl: PNG_DATA_URL }
    ]);
    assert.equal(sources.length, 2);
    assert.equal(sources[0], longOriginal);
    assert.equal(sources[1], PNG_DATA_URL);
    const shotFiles = await real.screenshotFiles(sources);
    deepEqual(shotFiles.map((file) => file.name), ["原始截图-01.png", "原始截图-02.png"]);
    assert.equal(await shotFiles[0].blob.text(), "original-long");

    await elements["#extract-button"].listeners.click();
    await settle(40);

    const captureMessage = tabMessages.find((message) => message.type === "XHS_CAPTURE_AND_SUMMARIZE");
    deepEqual(captureMessage.options, { limit: 50, archive: true });
    assert.equal(captureCalls.length, 1);
    assert.equal(captureCalls[0].tabId, 7);
    assert.equal(captureCalls[0].platform, "xiaohongshu");

    const folders = [...rootDir.entries.keys()];
    assert.equal(folders.length, 1);
    assert.match(folders[0], /_小红书_测试帖文_02d5b8$/);
    deepEqual([...rootDir.entries.get(folders[0]).entries.keys()].sort(), [
      "01-帖文初始屏.png", "02-评论区长截图.png", "概括.txt", "配图-01.jpg", "采集数据.json"
    ].sort());
    const index = await real.getIndex();
    assert.equal(index.length, 1);
    deepEqual(index[0].historyIds, ["hist-1"]);
    assert.equal(elements["#archive-status"].hidden, false);
    assert.match(elements["#archive-status-text"].textContent, /已保存到「舆情存档\//);
    assert.match(elements["#archive-status-text"].textContent, /共 5 个文件/);
    assert.equal(elements["#archive-banner"].hidden, true, "截图结束后提示条要收起");

    // 别的页签发来的截图信号不响应（只响应自己发起的采集）
    readySender = { tab: { id: 8 } };
    runtimeListener({ type: "XHS_ARCHIVE_PAGE_READY", pageSessionId: "ps-7", payload: { ...payload, exportedAt: "2026-11-19T05:00:00.000Z" } }, readySender, () => {});
    await settle();
    assert.equal(captureCalls.length, 1);

    // 删除历史：只被这条记录引用的存档文件夹一并删除
    historyItems = [{ id: "hist-1", kind: "single", platform: "xiaohongshu", title: "测试帖文", result, createdAt: Date.now() }];
    await elements["#history-button"].listeners.click();
    await settle();
    const row = { dataset: { id: "hist-1" } };
    await elements["#history-list"].listeners.click({
      target: { closest: (selector) => (selector === ".history-item" || selector === ".merge-remove" ? row : null) }
    });
    await settle(20);
    assert.equal(rootDir.entries.size, 0, "删除历史后存档文件夹应被删除");
    deepEqual(await real.getIndex(), []);
    assert.match(elements["#history-hint"].textContent, /已一并删除 1 个存档文件夹/);

    // 「加入清单」：截图照常进行（响应先到、截图信号后到也不漏），但合并概括之前不写入文件夹
    await elements["#history-back-button"].listeners.click();
    tabsRemoved(7);
    await tabsActivated({ tabId: 7 });
    await settle();
    const addToBasket = async () => {
      await elements["#merge-add-button"].listeners.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await settle(40);
    };
    await addToBasket();
    const mergeCapture = tabMessages.filter((message) => message.type === "XHS_CAPTURE_FOR_MERGE");
    assert.equal(mergeCapture.length, 1);
    deepEqual(mergeCapture[0].options, { limit: 50, archive: true });
    assert.equal(captureCalls.length, 2);
    assert.equal(rootDir.entries.size, 0, "加入清单后、合并概括前不应写入存档");

    // 清空清单：这条没合并的存档直接丢弃；再加入一次，合并概括后才写入
    const droppedKey = lastMergeKey;
    await elements["#merge-clear-button"].listeners.click();
    await settle();
    await addToBasket();
    assert.equal(captureCalls.length, 3);
    assert.notEqual(lastMergeKey, droppedKey);
    assert.equal(rootDir.entries.size, 0);
    await elements["#merge-summarize-button"].listeners.click();
    await settle(40);
    const mergeFolders = [...rootDir.entries.keys()];
    assert.equal(mergeFolders.length, 1, "只写入合并了的那次采集");
    deepEqual([...rootDir.entries.get(mergeFolders[0]).entries.keys()].sort(), [
      "01-帖文初始屏.png", "02-评论区长截图.png", "配图-01.jpg", "采集数据.json"
    ].sort());
    const mergeIndex = await real.getIndex();
    assert.equal(mergeIndex.length, 1);
    assert.equal(mergeIndex[0].key, lastMergeKey);
    deepEqual(mergeIndex[0].historyIds, ["hist-merge"]);

    // 概括失败：截图先留在内存不写入；重新生成成功后写入，概括文本取新结果
    tabsRemoved(7);
    await tabsActivated({ tabId: 7 });
    await settle();
    failNextSummary = true;
    await elements["#extract-button"].listeners.click();
    await settle(40);
    assert.equal(captureCalls.length, 4);
    assert.equal(rootDir.entries.size, 1, "概括失败时不写入存档");
    await elements["#regenerate-button"].listeners.click();
    await settle(40);
    assert.equal(captureCalls.length, 4, "重新生成不再截图");
    assert.equal(rootDir.entries.size, 2);
    const retryIndex = (await real.getIndex()).find((entry) => entry.key.endsWith(retryPayload.exportedAt));
    deepEqual(retryIndex.historyIds, ["hist-retry"]);
    const retryFolder = rootDir.entries.get(retryIndex.folder);
    assert.equal(await retryFolder.entries.get("概括.txt").data.text(), RETRY_TEXT);

    // 小红书边加载边截：截图在加载评论那一遍完成，不再单独滚一遍
    tabsRemoved(7);
    await tabsActivated({ tabId: 7 });
    await settle();
    liveNext = true;
    const secondPassBefore = captureCalls.length;
    await elements["#extract-button"].listeners.click();
    await settle(40);
    deepEqual(framePhases, [["start", true], ["frame", true], ["frame", true], ["end", true]]);
    deepEqual(liveCalls, [["start", 7], ["frame", 7], ["frame", 7], ["finish", 7, 3]]);
    assert.equal(captureCalls.length, secondPassBefore, "边加载边截时不再单独滚一遍截图");
    const liveIndex = (await real.getIndex()).find((entry) => entry.key.endsWith(livePayload.exportedAt));
    deepEqual(liveIndex.historyIds, ["hist-live"]);
    const liveFolder = rootDir.entries.get(liveIndex.folder);
    deepEqual([...liveFolder.entries.keys()].sort(), [
      "01-帖文初始屏.png", "02-评论区长截图.png", "概括.txt", "配图-01.jpg", "采集数据.json"
    ].sort());
    assert.equal(await liveFolder.entries.get("02-评论区长截图.png").data.text(), "long-1");
    assert.equal(elements["#archive-banner"].hidden, true);
  }

  // —— 关闭存档：采集消息不带 archive 标记，不截图 ——
  {
    const tabMessages = [];
    const storage = createStorage();
    const elements = {};
    const element = () => ({
      hidden: true, disabled: false, textContent: "", value: "", innerHTML: "", dataset: {}, style: {}, listeners: {},
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute() {}, removeAttribute() {}, select() {}, focus() {}, contains() { return false; }
    });
    const pageUrl = "https://www.xiaohongshu.com/explore/6afd91e6000000001802d5b8?xsec_token=t";
    const context = {
      chrome: {
        storage,
        cookies: { get: async () => ({ name: "web_session", value: "session" }) },
        runtime: { onMessage: { addListener() {} }, openOptionsPage() {}, sendMessage: async () => ({ ok: true }) },
        scripting: { executeScript: async () => [] },
        tabs: {
          query: async () => [{ id: 7, url: pageUrl }],
          get: async (tabId) => ({ id: tabId, url: pageUrl, active: true }),
          onActivated: { addListener() {} },
          onRemoved: { addListener() {} },
          onUpdated: { addListener() {} },
          sendMessage: async (tabId, message) => {
            tabMessages.push(message);
            if (message.type === "XHS_PAGE_CONTEXT") return { ok: true, pageSessionId: "ps-7", pageUrl };
            return { ok: true, result: { text: "★ 标题", historyId: "h", evidence: {} }, capture: null };
          }
        },
        windows: { WINDOW_ID_NONE: -1, onFocusChanged: { addListener() {} } }
      },
      document: {
        querySelector: (selector) => {
          if (!elements[selector]) elements[selector] = element();
          return elements[selector];
        },
        execCommand: () => true,
        addEventListener: () => {}
      },
      navigator: { clipboard: { writeText: async () => {} } },
      console, Intl, URL, Date, Math, JSON, Blob, fetch, Promise, setTimeout, clearTimeout, structuredClone
    };
    vm.createContext(context);
    vm.runInContext(archiveSource, context, { filename: "archive.js" });
    vm.runInContext(fs.readFileSync(path.join(root, "panel.js"), "utf8"), context, { filename: "panel.js" });
    await settle();
    assert.equal(elements["#archive-hint"].hidden, true);
    await elements["#extract-button"].listeners.click();
    await settle(20);
    const captureMessage = tabMessages.find((message) => message.type === "XHS_CAPTURE_AND_SUMMARIZE");
    deepEqual(captureMessage.options, { limit: 50 });
  }

  // —— 静态结构：页面引用、提示文案、内容脚本信号 ——
  {
    const panelHtml = fs.readFileSync(path.join(root, "panel.html"), "utf8");
    const optionsHtml = fs.readFileSync(path.join(root, "options.html"), "utf8");
    assert.ok(panelHtml.indexOf('src="archive.js"') > 0 && panelHtml.indexOf('src="archive.js"') < panelHtml.indexOf('src="panel.js"'));
    assert.ok(optionsHtml.indexOf('src="archive.js"') > 0 && optionsHtml.indexOf('src="archive.js"') < optionsHtml.indexOf('src="options.js"'));
    for (const id of ["archive-banner", "archive-hint", "archive-status", "archive-grant-button", "archive-retry-button"]) {
      assert.match(panelHtml, new RegExp(`id="${id}"`), `panel.html 缺少 #${id}`);
    }
    for (const id of ["archive-enabled", "archive-folder-button", "archive-folder-status", "archive-folder-missing", "archive-folder-path"]) {
      assert.match(optionsHtml, new RegExp(`id="${id}"`), `options.html 缺少 #${id}`);
    }
    assert.match(optionsHtml, /截图期间请停留在帖文页签，不要切换/);
    assert.match(archiveSource, /const MAX_WEIBO_COMMENT_SCREENS = 10;/, "微博评论区截图按 10 屏封顶");
    const common = fs.readFileSync(path.join(root, "capture-common.js"), "utf8");
    assert.match(common, /XHS_ARCHIVE_PAGE_READY/);
    assert.equal((common.match(/^\s+announceArchiveReady\(rawOptions, /gm) || []).length, 2, "单条采集与加入清单两条路径都要发截图信号");
  }

  process.stdout.write("archive tests passed\n");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
