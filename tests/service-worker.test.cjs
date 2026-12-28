const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { webcrypto } = require("node:crypto");

const storageState = { local: {}, session: {} };
const accessLevels = [];
const runtimeMessages = [];
const panelBehaviors = [];
// 后台推送飞书前会向面板查询待补链接；测试按需切换回复内容或模拟无面板
let panelPendingLinkReply = { pending: false };

function storageArea(name) {
  return {
    // 与真实 chrome.storage 一致：每次读到的都是拷贝，改了不写回就不生效（并发读-改-写才测得出覆盖）
    get: async (keys) => {
      const state = storageState[name];
      if (keys == null) return structuredClone({ ...state });
      const requested = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(requested.filter((key) => key in state).map((key) => [key, state[key]])));
    },
    set: async (values) => { Object.assign(storageState[name], values); },
    remove: async (keys) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete storageState[name][key];
    },
    setAccessLevel: async (options) => { accessLevels.push({ name, ...options }); }
  };
}

let context;
context = {
  chrome: {
    sidePanel: {
      setPanelBehavior: async (behavior) => {
        panelBehaviors.push(behavior);
        return undefined;
      }
    },
    runtime: {
      onMessage: { addListener: () => {} },
      getURL: (value = "") => `chrome-extension://test/${value}`,
      sendMessage: async (message) => {
        runtimeMessages.push(message);
        if (message?.type === "XHS_AI_QUERY_PENDING_LINK") {
          if (panelPendingLinkReply === null) throw new Error("Could not establish connection");
          return { ok: true, ...panelPendingLinkReply };
        }
        return { ok: true };
      }
    },
    storage: {
      local: storageArea("local"),
      session: storageArea("session")
    }
  },
  console,
  encodeURIComponent,
  Promise,
  URL,
  Date,
  Uint8Array,
  AbortController,
  TextEncoder,
  crypto: webcrypto,
  setTimeout,
  clearTimeout,
  btoa: (value) => Buffer.from(value, "binary").toString("base64"),
  importScripts: (...filenames) => {
    for (const filename of filenames) {
      const imported = fs.readFileSync(path.join(__dirname, "..", filename), "utf8");
      vm.runInContext(imported, context, { filename });
    }
  }
};

vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, "..", "service-worker.js"), "utf8");
vm.runInContext(source, context, { filename: "service-worker.js" });

// —— 侧边栏形态：图标点击开/关面板，不再使用弹出气泡 ——
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
assert.ok(manifest.permissions.includes("sidePanel"), "manifest 缺少 sidePanel 权限");
assert.equal(manifest.side_panel?.default_path, "panel.html");
assert.ok(!("default_popup" in manifest.action), "action 不应再定义 default_popup");
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
// v0.21.3 微博配图防盗链：扩展自己发起的请求不带 Referer，需要 declarativeNetRequest 补请求头。
// 用 WithHostAccess 变体：只依赖已有的安装时 host_permissions，不新增用户可见的权限提示。
assert.ok(
  manifest.permissions.includes("declarativeNetRequestWithHostAccess"),
  "微博配图下载与识别需要 declarativeNetRequestWithHostAccess 权限"
);
assert.ok(!manifest.permissions.includes("declarativeNetRequest"), "不要用会改所有网站请求的 declarativeNetRequest 权限");
// v0.21.0 截图存档：「所有网站」只作为可选权限，开启存档时才申请；安装时的权限不变
assert.ok(manifest.optional_host_permissions.includes("<all_urls>"), "截图存档需要可选的 <all_urls>");
assert.ok(!manifest.host_permissions.includes("<all_urls>"), "<all_urls> 不能出现在安装时的 host_permissions");
assert.ok(manifest.host_permissions.includes("https://xhslink.cn/*"));
assert.ok(manifest.host_permissions.includes("https://*.xhslink.cn/*"));
assert.ok(manifest.host_permissions.includes("https://xhslink.com/*"));
assert.ok(manifest.host_permissions.includes("https://*.xhslink.com/*"));
assert.ok(manifest.permissions.includes("webRequest"));
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
assert.equal(packageJson.version, manifest.version, "manifest.json 与 package.json 版本号要同步");

// —— 0.13.1 仓库骨架：AGENTS/.memory 入库、交付说明不再放根目录、打包白名单 ——
const repoRoot = path.join(__dirname, "..");
assert.ok(fs.existsSync(path.join(repoRoot, "AGENTS.md")), "缺少 AGENTS.md");
assert.ok(fs.existsSync(path.join(repoRoot, ".memory", "context.md")), "缺少 .memory/context.md");
assert.ok(fs.existsSync(path.join(repoRoot, ".memory", "tasks", "2026-10-28-v0.13.1-fixes.md")), "缺少 0.13.1 任务记录");
assert.ok(!fs.existsSync(path.join(repoRoot, "DELIVERY.md")), "根目录不应再有 DELIVERY.md");
const gitignoreText = fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf8");
assert.match(gitignoreText, /^\.worktrees\/\r?$/m);
const packageScript = fs.readFileSync(path.join(repoRoot, "scripts", "package.ps1"), "utf8");
for (const name of ["manifest.json", "panel.html", "panel.js", "options.html", "service-worker.js", "icons", "_locales"]) {
  assert.ok(packageScript.includes(name), `打包白名单缺少 ${name}`);
}
assert.doesNotMatch(packageScript, /README\.md|PRIVACY_POLICY\.md|tests\//);

// 面板行为对象产生自 vm realm，跨 realm 比较原型会失败，逐字段断言
assert.equal(panelBehaviors.length, 1);
assert.equal(panelBehaviors[0].openPanelOnActionClick, true);

const payload = {
  exportedAt: "2026-08-16T00:00:00.000Z",
  source: {
    platform: "xiaohongshu",
    noteId: "6a76029300000000250070c1",
    url: "https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=test-token&xsec_source=pc_feed"
  },
  note: {
    title: "测试/帖文",
    author: "测试用户",
    publishedDisplay: "08-08",
    location: "浙江",
    content: "正文"
  },
  interactions: {
    likes: { raw: "12", value: 12 },
    collects: { raw: "3", value: 3 },
    comments: { raw: "100", value: 100 }
  },
  commentExport: {
    extractedTopLevelCount: 1,
    comments: [
      {
        kind: "top_level",
        id: "comment-1",
        parentCommentId: null,
        author: "甲",
        userId: "user-1",
        content: "包含,逗号与\"引号\"",
        publishedDisplay: "1天前",
        location: "上海",
        likes: { raw: "2", value: 2 },
        displayedReplyCount: 1,
        isAuthor: false,
        isPinned: false,
        visibleReplies: [
          {
            kind: "visible_reply",
            id: "reply-1",
            parentCommentId: "comment-1",
            author: "乙",
            userId: "user-2",
            content: "回复内容",
            publishedDisplay: "1天前",
            location: "江苏",
            likes: { raw: "赞", value: null },
            displayedReplyCount: 0,
            isAuthor: false,
            isPinned: false
          }
        ]
      }
    ]
  },
  media: {
    images: [
      {
        url: "https://sns-webpic-qc.xhscdn.com/example.webp",
        width: 1080,
        height: 1440
      }
    ]
  }
};

(async () => {
  assert.match(context.XhsPrompts.visionSystem, /summary_value/);
  assert.match(context.XhsPrompts.textSystem, /event_summary/);
  assert.match(context.XhsPrompts.textSystem, /video\.transcript/);
  // v0.15.0 写作提示词：发帖人写法带中文引号；补充说明与转述标准收紧
  assert.match(context.XhsPrompts.textSystem, /用中文引号括起的 @昵称/);
  assert.match(context.XhsPrompts.mergeSystem, /用中文引号括起的 @昵称/);
  // v0.24.12：单帖正文开头必须点名发帖人，转发通知类帖文也不例外
  assert.match(context.XhsPrompts.textSystem, /event_summary 开头必须点名发帖人，任何类型的帖文都不例外，不能只写“发帖人称”“发帖称”/);
  assert.match(context.XhsPrompts.textSystem, /点名发帖人后直接客观转述材料内容/);
  assert.match(context.XhsPrompts.textSystem, /event_summary：[^\n]*开头点名发帖人（写法同上/);
  assert.doesNotMatch(context.XhsPrompts.textSystem, /以平台用户“@用户名”引出/);
  assert.doesNotMatch(context.XhsPrompts.textSystem, /叙事中相应写作/);
  assert.doesNotMatch(context.XhsPrompts.mergeSystem, /及其“@用户名”/);
  assert.match(context.XhsPrompts.textSystem, /提炼要点后用规范书面语转述/);
  assert.match(context.XhsPrompts.mergeSystem, /提炼要点后用规范书面语转述/);
  // v0.16.6：发帖人评论区回复只在带来新事实时写入，没有就不提；其他网民评论不进单帖正文
  assert.match(context.XhsPrompts.textSystem, /发帖人在评论区的回复只在带来正文没有的新事实、事件进展、处理结果或更正时写入，没有就不提/);
  assert.match(context.XhsPrompts.textSystem, /其他网民的评论和提问不写进正文/);
  // v0.21.6 图片文字与标题意思相同时不再单独复述（「所附文字同样在问……」），只并入多出来的信息
  assert.match(context.XhsPrompts.textSystem, /图片证据和标题、正文同属这一条帖文，不是另一个信息源/);
  assert.match(context.XhsPrompts.textSystem, /与标题、正文意思相同的部分不再复述/);
  assert.doesNotMatch(context.XhsPrompts.textSystem, /图片证据是正文的补充/);
  assert.match(context.XhsPrompts.mergeSystem, /发帖人的补充说明只在带来新事实/);
  // 补充委托：合并正文点名发帖人，评论只进观点区，观点条要求与单帖对齐
  // v0.24.11：每位发帖人都要点名，没有新信息的也不能省略
  assert.match(context.XhsPrompts.mergeSystem, /每条帖文的发帖人都要在 event_summary 中点名，没有新信息的也不能省略/);
  assert.match(context.XhsPrompts.mergeSystem, /以发帖人引出，并点名全部发帖人（写法同上）/);
  assert.match(context.XhsPrompts.mergeSystem, /共同内容只写这几位发帖人都说过的/);
  assert.match(context.XhsPrompts.mergeSystem, /author 为空的帖文写作“另一名小红书平台用户”/);
  assert.doesNotMatch(context.XhsPrompts.mergeSystem, /没有增量的帖文不必逐一交代/);
  assert.match(context.XhsPrompts.mergeSystem, /评论区内容全部归纳到 opinion_points，不在正文里写“评论中……”/);
  assert.match(context.XhsPrompts.mergeSystem, /一句话写完，不超过50字/);
  assert.match(context.XhsPrompts.mergeSystem, /不照搬口语化表达/);

  const structured = {
    headline: "高校教师称被移出工作群",
    eventSummary: "8月17日，小红书用户发帖反映其被移出学院工作群",
    opinionPoints: ["部分网民质疑相关管理方式", "部分网民猜测事件与职称评定有关"]
  };
  const rendered = context.XhsAi.renderSummary(structured, payload);
  assert.match(rendered, /^★ 高校教师称被移出工作群\n/);
  assert.match(rendered, /\n8月8日，小红书用户发帖反映其被移出学院工作群。/);
  assert.match(rendered, /12次点赞、100条评论/);
  assert.match(rendered, /部分网民质疑相关管理方式；部分网民猜测事件与职称评定有关。/);
  assert.match(rendered, /（小红书 https:\/\/www\.xiaohongshu\.com\/explore\/6a76029300000000250070c1\?xsec_token=test-token&xsec_source=pc_feed）$/);
  // 抽出后缀函数后，渲染输出必须逐字保持不变
  assert.equal(
    context.XhsAi.renderSourceSuffix(payload),
    "（小红书 https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=test-token&xsec_source=pc_feed）"
  );
  assert.equal(
    rendered,
    "★ 高校教师称被移出工作群\n" +
    "8月8日，小红书用户发帖反映其被移出学院工作群。截至目前，该帖文获12次点赞、100条评论。" +
    "部分网民质疑相关管理方式；部分网民猜测事件与职称评定有关。" +
    context.XhsAi.renderSourceSuffix(payload)
  );
  // 链接概括流：来源链接优先用用户提供的链接（短链）
  const givenRendered = context.XhsAi.renderSummary(structured, {
    ...payload,
    source: { ...payload.source, givenUrl: "https://xhslink.cn/o/given-test" }
  });
  assert.match(givenRendered, /（小红书 https:\/\/xhslink\.cn\/o\/given-test）$/);
  // 模型证据里落地页长链被回显时，正文剔除两种链接
  const echoRendered = context.XhsAi.renderSummary({
    ...structured,
    eventSummary: "小红书用户发帖反映 https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=test-token&xsec_source=pc_feed 某事件"
  }, {
    ...payload,
    source: { ...payload.source, givenUrl: "https://xhslink.cn/o/given-test" }
  });
  assert.match(echoRendered, /\n8月8日，小红书用户发帖反映 {1,2}某事件。/);
  assert.doesNotMatch(echoRendered, /xsec_token/);

  // 分享短链的落地路径 /discovery/item/ 与 /explore/ 同为小红书帖文页
  assert.equal(
    context.postPagePlatform("https://www.xiaohongshu.com/discovery/item/6ab3c400000000000200d10e?xsec_token=tok&xsec_source=app_share"),
    "xiaohongshu"
  );
  assert.equal(context.postPagePlatform("https://www.xiaohongshu.com/explore/6ab3c400000000000200d10e"), "xiaohongshu");
  assert.equal(context.postPagePlatform("https://xhslink.cn/o/8Edwk521FBf"), null);

  const relativePayload = {
    ...payload,
    exportedAt: "2026-08-19T04:00:00.000Z",
    note: { ...payload.note, publishedDisplay: "一天前", location: "北京" }
  };
  const relativeDate = context.XhsAi.resolvePublishedDate(relativePayload);
  assert.equal(relativeDate.iso, "2026-08-18");
  assert.equal(relativeDate.display, "8月18日");
  const relativeRendered = context.XhsAi.renderSummary({
    ...structured,
    eventSummary: "一天前，小红书用户发帖反映测试事件"
  }, relativePayload);
  assert.match(relativeRendered, /\n8月18日，小红书用户发帖反映测试事件。/);
  assert.doesNotMatch(relativeRendered, /一天前/);

  const ignoredImage = context.XhsAi.normalizeVisionItem({
    image_index: 1,
    has_text: false,
    factual_description: "一张普通人物自拍",
    summary_value: "none"
  }, 1);
  const usefulImage = context.XhsAi.normalizeVisionItem({
    image_index: 2,
    has_text: true,
    visible_text: "工作群通知",
    factual_description: "聊天记录截图",
    summary_value: "essential"
  }, 2);
  assert.equal(ignoredImage.factual_description, "");
  assert.equal(
    context.XhsAi.selectVisionEvidence([ignoredImage, usefulImage]).map((item) => item.image_index).join(","),
    "2"
  );

  // —— v0.21.5 图片里有字就交给文字模型：复述标题的文字卡片常被图片模型判成 none，
  // 卡片里多出的学校简称（「北理」）随之丢掉，概括认不出涉事学校 ——
  {
    const titleCard = context.XhsAi.normalizeVisionItem({
      image_index: 3,
      has_text: true,
      visible_text: "北理补发的国补和校补啥时候到账银行卡呢",
      factual_description: "浅粉色背景的文字卡片",
      summary_value: "none",
      organizations: ["北理"]
    }, 3);
    const blankText = context.XhsAi.normalizeVisionItem({
      image_index: 4,
      has_text: true,
      visible_text: "   ",
      summary_value: "none"
    }, 4);
    assert.equal(titleCard.summary_value, "none");
    assert.equal(titleCard.factual_description, "", "none 的画面描述仍然清空，只保留 OCR 文字");
    assert.equal(
      context.XhsAi.selectVisionEvidence([ignoredImage, usefulImage, titleCard, blankText])
        .map((item) => item.image_index).join(","),
      "2,3",
      "有文字的 none 图要保留，无字或只有空白的 none 图仍然筛掉"
    );
    const cardEvidence = context.XhsAi.buildEvidence({
      source: { platform: "xiaohongshu", noteId: "card", url: "https://www.xiaohongshu.com/explore/card" },
      note: { title: "10月每月绑卡没收到，11月会补发吧？" },
      media: { images: [{ url: "https://sns-webpic-qc.xhscdn.com/a" }] }
    }, [titleCard], null);
    assert.deepEqual(
      cardEvidence.imageEvidence.map((item) => item.visible_text),
      ["北理补发的国补和校补啥时候到账银行卡呢"]
    );
  }

  // —— v0.21.3 图片识别取图前先注册微博图床补 Referer 的规则，否则微博配图识别会 403 ——
  {
    const order = [];
    const imageContext = {
      chrome: {},
      console,
      Promise,
      URL,
      Uint8Array,
      TextEncoder,
      btoa: (value) => Buffer.from(value, "binary").toString("base64"),
      setTimeout,
      clearTimeout,
      fetch: async (url) => {
        order.push(`fetch:${url}`);
        return {
          ok: true,
          headers: { get: () => "image/jpeg" },
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
        };
      }
    };
    imageContext.XhsMediaAccess = {
      // 故意异步完成：imageToDataUrl 若漏掉 await，fetch 会先于 rule 记录
      async ensureWeiboMediaReferer() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push("rule");
        return true;
      }
    };
    vm.createContext(imageContext);
    for (const filename of ["prompts.js", "ai-pipeline.js"]) {
      vm.runInContext(fs.readFileSync(path.join(__dirname, "..", filename), "utf8"), imageContext, { filename });
    }
    const dataUrl = await imageContext.XhsAi.imageToDataUrl({ url: "https://wx3.sinaimg.cn/large/abc.jpg" });
    assert.equal(dataUrl, "data:image/jpeg;base64,AQID");
    assert.deepEqual(order, ["rule", "fetch:https://wx3.sinaimg.cn/large/abc.jpg"], "必须先注册补 Referer 的规则再取图");
    // 视频截帧本来就是 dataUrl，不走网络也不依赖规则
    order.length = 0;
    assert.equal(
      await imageContext.XhsAi.imageToDataUrl({ dataUrl: "data:image/jpeg;base64,AAAA" }),
      "data:image/jpeg;base64,AAAA"
    );
    assert.deepEqual(order, []);
  }

  // —— 网页帖证据逐字锁定：配图文字规则只属于截图帖，网页帖证据结构不得漂移 ——
  const webVision = [
    context.XhsAi.normalizeVisionItem({
      image_index: 1,
      has_text: true,
      visible_text: "工作群通知",
      factual_description: "聊天记录截图",
      summary_value: "essential"
    }, 1)
  ];
  // buildEvidence 对象产自 vm realm，跨 realm 原型不同，先 JSON 往返再逐字比较
  assert.deepEqual(JSON.parse(JSON.stringify(context.XhsAi.buildEvidence(payload, webVision, null))), {
    source: {
      platform: "小红书",
      url: "https://www.xiaohongshu.com/explore/6a76029300000000250070c1?xsec_token=test-token&xsec_source=pc_feed",
      noteId: "6a76029300000000250070c1",
      origin: "live_page"
    },
    note: {
      title: "测试/帖文",
      author: "测试用户",
      noteType: "normal",
      publishedDate: "8月8日",
      publishedDateIso: "2026-08-08",
      content: "正文",
      uncertainties: []
    },
    video: null,
    commentsUsage: context.XhsPrompts.commentsUsage,
    comments: [
      {
        content: "包含,逗号与\"引号\"",
        likes: 2,
        isAuthor: false,
        isPinned: false,
        visibleReplies: [{ content: "回复内容", likes: "赞", isAuthor: false }]
      }
    ],
    imageEvidence: [
      {
        image_index: 1,
        has_text: true,
        visible_text: "工作群通知",
        factual_description: "聊天记录截图",
        summary_value: "essential",
        include_reason: "",
        people: [],
        organizations: [],
        dates: [],
        claims: [],
        uncertainties: []
      }
    ]
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(context.XhsAi.parseJsonResponse("```json\n{\"ok\":true}\n```"))),
    { ok: true }
  );

  const customConfig = context.XhsAi.normalizeConfig({
    text: { baseUrl: "https://models.example.com/v1/", model: "custom-text" },
    vision: { baseUrl: "https://vision.example.com/openai/v1/", model: "custom-vision" }
  });
  assert.equal(customConfig.text.baseUrl, "https://models.example.com/v1");
  assert.equal(customConfig.text.model, "custom-text");
  assert.equal(customConfig.vision.baseUrl, "https://vision.example.com/openai/v1");
  assert.equal(customConfig.vision.model, "custom-vision");
  assert.equal("enabled" in customConfig.feishu, false);
  assert.equal(customConfig.feishu.mode, "webhook");

  // —— v0.17.0 模型共用 / 分开：旧配置迁移、生效配置与 Key 沿用规则 ——
  // 旧配置没有 modelMode：地址、模型都相同按共用，否则保持分开
  assert.equal(customConfig.modelMode, "split");
  assert.equal(context.XhsAi.normalizeConfig({}).modelMode, "shared");
  assert.equal(context.XhsAi.normalizeConfig({
    text: { baseUrl: "https://api.deepseek.com/", model: "deepseek-flash" },
    vision: { baseUrl: "https://api.deepseek.com", model: "deepseek-flash" }
  }).modelMode, "shared");
  assert.equal(context.XhsAi.normalizeConfig({ ...customConfig, modelMode: "shared" }).modelMode, "shared");

  // 共用：图片用文字那组设置与 Key，保存的 vision 设置与 Key 保留但不生效
  const sharedResolved = context.XhsAi.resolveModels(
    { ...customConfig, modelMode: "shared" },
    { textApiKey: "text-key", visionApiKey: "stale-vision-key" }
  );
  assert.equal(sharedResolved.config.vision.baseUrl, "https://models.example.com/v1");
  assert.equal(sharedResolved.config.vision.model, "custom-text");
  assert.equal(sharedResolved.secrets.visionApiKey, "text-key");
  assert.equal(context.XhsAi.normalizeConfig({ ...customConfig, modelMode: "shared" }).vision.model, "custom-vision");
  // 共用模式下隐藏的图片地址无效也不挡保存
  assert.doesNotThrow(() => context.XhsAi.validateConfig(context.XhsAi.normalizeConfig({
    modelMode: "shared",
    vision: { baseUrl: "http://insecure.example.com", model: "x" }
  })));
  assert.throws(() => context.XhsAi.validateConfig(context.XhsAi.normalizeConfig({
    modelMode: "split",
    vision: { baseUrl: "http://insecure.example.com", model: "x" }
  })), /图片模型 API 地址必须使用 HTTPS/);

  // 分开：图片 Key 留空时只在同域名下沿用文字 Key，跨域名绝不沿用
  const splitSameHost = context.XhsAi.resolveModels({
    modelMode: "split",
    text: { baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
    vision: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-flash" }
  }, { textApiKey: "text-key", visionApiKey: "" });
  assert.equal(splitSameHost.config.vision.model, "deepseek-flash");
  assert.equal(splitSameHost.secrets.visionApiKey, "text-key");
  const splitOtherHost = context.XhsAi.resolveModels(customConfig, { textApiKey: "text-key", visionApiKey: "" });
  assert.equal(splitOtherHost.secrets.visionApiKey, "");
  const splitOwnKey = context.XhsAi.resolveModels(customConfig, { textApiKey: "text-key", visionApiKey: "vision-key" });
  assert.equal(splitOwnKey.secrets.visionApiKey, "vision-key");

  // 报错文案：共用模式不区分文字 / 图片
  await assert.rejects(
    context.XhsAi.summarize({ source: {}, media: { images: [] } }, {}, { textApiKey: "" }),
    /尚未配置模型 API Key/
  );
  await assert.rejects(
    context.XhsAi.summarize({ source: {}, media: { images: [] } }, customConfig, { textApiKey: "" }),
    /尚未配置文字模型 API Key/
  );

  // 内置的图片测试图必须能真解码：v0.17.0 起内嵌过一个结构损坏的 PNG（chunk 断裂、IDAT 解压失败），
  // DeepSeek 直接回「invalid image … corrupted」，能看图的模型也被判成不支持（v0.21.4 修）。
  // 这里按 PNG 规范逐块校验 CRC、解压像素，不能只检查 data URL 前缀。
  function decodePngDataUrl(url) {
    const prefix = "data:image/png;base64,";
    assert.ok(url.startsWith(prefix), "内置测试图必须是 PNG data URL");
    const bytes = Buffer.from(url.slice(prefix.length), "base64");
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(bytes.subarray(0, 8).equals(signature), "内置测试图缺少 PNG 签名");
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc32 = (buffer) => {
      let c = 0xffffffff;
      for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    let header = null;
    const idatChunks = [];
    let offset = 8;
    let sawEnd = false;
    while (offset < bytes.length) {
      assert.ok(offset + 12 <= bytes.length, "内置测试图 PNG chunk 被截断");
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      const dataEnd = offset + 8 + length;
      assert.ok(dataEnd + 4 <= bytes.length, `内置测试图 PNG chunk ${type} 被截断`);
      const data = bytes.subarray(offset + 8, dataEnd);
      const expectedCrc = crc32(Buffer.concat([Buffer.from(type, "ascii"), data]));
      assert.equal(bytes.readUInt32BE(dataEnd), expectedCrc, `内置测试图 PNG chunk ${type} 的 CRC 不对`);
      if (type === "IHDR") header = data;
      else if (type === "IDAT") idatChunks.push(data);
      else if (type === "IEND") { sawEnd = true; break; }
      else assert.fail(`内置测试图 PNG 出现意外 chunk：${type}`);
      offset = dataEnd + 4;
    }
    assert.ok(header, "内置测试图 PNG 缺少 IHDR");
    assert.ok(sawEnd, "内置测试图 PNG 缺少 IEND");
    assert.ok(idatChunks.length > 0, "内置测试图 PNG 缺少 IDAT");
    const width = header.readUInt32BE(0);
    const height = header.readUInt32BE(4);
    assert.equal(header[8], 8, "内置测试图应使用 8 位色深");
    assert.equal(header[9], 2, "内置测试图应为无透明通道的 RGB PNG");
    assert.equal(header[12], 0, "内置测试图不应使用隔行扫描");
    const channels = 3;
    const stride = width * channels;
    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    assert.equal(raw.length, (stride + 1) * height, "内置测试图 PNG 解码后的像素数据长度不对");
    const paeth = (a, b, c) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    const pixels = Buffer.alloc(stride * height);
    for (let row = 0; row < height; row++) {
      const filter = raw[row * (stride + 1)];
      const src = row * (stride + 1) + 1;
      const dst = row * stride;
      for (let i = 0; i < stride; i++) {
        const left = i >= channels ? pixels[dst + i - channels] : 0;
        const up = row > 0 ? pixels[dst - stride + i] : 0;
        const upLeft = row > 0 && i >= channels ? pixels[dst - stride + i - channels] : 0;
        const predictors = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upLeft)];
        assert.ok(filter < predictors.length, `内置测试图 PNG 使用了未知过滤器 ${filter}`);
        pixels[dst + i] = (raw[src + i] + predictors[filter]) & 0xff;
      }
    }
    const rgb = [];
    for (let i = 0; i < pixels.length; i += channels) rgb.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
    return { width, height, pixels: rgb };
  }

  // 连接测试：shared 先测文字再发红色测试图；图片失败只标在 vision 上，不算整体失败
  const providerRequests = [];
  const savedFetch = context.fetch;
  const chatReply = (content) => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) });
  context.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    providerRequests.push({ url, auth: options.headers.Authorization, body });
    return chatReply(Array.isArray(body.messages[0].content) ? "红色" : "OK");
  };
  const sharedTest = await context.XhsAi.testProvider("shared", {}, { textApiKey: "text-key", visionApiKey: "" });
  assert.equal(sharedTest.ok, true);
  assert.equal(sharedTest.vision.ok, true);
  assert.equal(providerRequests.length, 2);
  assert.equal(typeof providerRequests[0].body.messages[0].content, "string");
  const imageParts = providerRequests[1].body.messages[0].content;
  const visionTestImage = decodePngDataUrl(imageParts[0].image_url.url);
  assert.deepEqual([visionTestImage.width, visionTestImage.height], [32, 32]);
  visionTestImage.pixels.forEach(([r, g, b], index) => {
    assert.ok(r === 255 && g === 0 && b === 0, `内置测试图第 ${index} 个像素不是纯红：${r},${g},${b}`);
  });
  assert.equal(providerRequests[1].auth, "Bearer text-key");

  context.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (Array.isArray(body.messages[0].content)) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: "image input is not supported" } }) };
    }
    return chatReply("OK");
  };
  const sharedNoVision = await context.XhsAi.testProvider("shared", {}, { textApiKey: "text-key" });
  assert.equal(sharedNoVision.ok, true);
  assert.equal(sharedNoVision.vision.ok, false);
  assert.match(sharedNoVision.vision.error, /image input is not supported/);

  // 接口静默丢图照常作答时，答不出红色也判为不支持
  context.fetch = async () => chatReply("OK");
  await assert.rejects(
    context.XhsAi.testProvider("vision", customConfig, { textApiKey: "text-key", visionApiKey: "vision-key" }),
    /没有认出测试图片（回答：OK），可能不支持图片输入/
  );
  await assert.rejects(context.XhsAi.testProvider("shared", {}, { textApiKey: "" }), /请先填写模型 API Key/);
  context.fetch = savedFetch;

  await context.saveAiSettings(
    { ...customConfig, rememberApiKeys: true },
    { textApiKey: "persistent-text", visionApiKey: "persistent-vision" }
  );
  assert.equal(storageState.local.xhsAiPersistentSecrets.textApiKey, "persistent-text");
  assert.equal(storageState.session.xhsAiSecrets, undefined);
  assert.equal((await context.getStoredSecrets()).visionApiKey, "persistent-vision");
  assert.deepEqual(accessLevels, [{ name: "local", accessLevel: "TRUSTED_CONTEXTS" }]);

  await context.saveAiSettings(
    { ...customConfig, rememberApiKeys: false },
    { textApiKey: "session-text", visionApiKey: "session-vision" }
  );
  assert.equal(storageState.local.xhsAiPersistentSecrets, undefined);
  assert.equal(storageState.session.xhsAiSecrets.textApiKey, "session-text");
  assert.equal((await context.getStoredSecrets()).visionApiKey, "session-vision");

  await context.clearStoredSecrets();
  assert.equal(storageState.local.xhsAiPersistentSecrets, undefined);
  assert.equal(storageState.session.xhsAiSecrets, undefined);

  const webhookConfig = context.XhsAi.normalizeConfig({
    ...customConfig,
    feishu: { enabled: false, mode: "webhook" }
  });
  assert.equal("enabled" in webhookConfig.feishu, false);
  assert.equal(context.hasFeishuSettings(webhookConfig, {}), false);
  assert.equal(await context.pushFeishuNotification("测试概括", webhookConfig, {}), null);
  let webhookRequest = null;
  context.fetch = async (url, options) => {
    webhookRequest = { url, options, body: JSON.parse(options.body) };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ code: 0, msg: "success" })
    };
  };
  const webhookTest = await context.testFeishuSettings(webhookConfig, {
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook",
    feishuWebhookSecret: "test-signing-secret"
  });
  assert.equal(webhookTest.ok, true);
  assert.equal(webhookRequest.url, "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook");
  assert.equal(webhookRequest.body.msg_type, "text");
  assert.match(webhookRequest.body.content.text, /飞书推送测试成功/);
  assert.match(webhookRequest.body.timestamp, /^\d+$/);
  assert.ok(webhookRequest.body.sign);

  const appConfig = context.XhsAi.normalizeConfig({
    ...customConfig,
    feishu: {
      mode: "app",
      appId: "cli_test",
      recipientId: "user@example.com"
    }
  });
  const appRequests = [];
  context.fetch = async (url, options) => {
    appRequests.push({ url, options, body: JSON.parse(options.body) });
    const data = url.includes("tenant_access_token")
      ? { code: 0, tenant_access_token: "tenant-token" }
      : { code: 0, data: { message_id: "om_test" } };
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
  };
  const appTest = await context.testFeishuSettings(appConfig, { feishuAppSecret: "app-secret" });
  assert.equal(appTest.ok, true);
  assert.equal(appRequests.length, 2);
  assert.equal(appRequests[0].body.app_id, "cli_test");
  assert.match(appRequests[1].url, /receive_id_type=email/);
  assert.equal(appRequests[1].options.headers.Authorization, "Bearer tenant-token");
  assert.equal(appRequests[1].body.receive_id, "user@example.com");
  assert.equal(context.feishuRecipientType("ou_test"), "open_id");
  assert.throws(() => context.feishuRecipientType("not-an-id"), /企业邮箱|Open ID/);

  context.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ code: 19001, msg: "invalid webhook" })
  });
  const failedNotification = await context.pushFeishuNotification("测试概括", webhookConfig, {
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook"
  });
  assert.equal(failedNotification.status, "failed");
  assert.match(failedNotification.error, /invalid webhook/);

  let visionModelCalls = 0;
  context.fetch = async (url, options) => {
    if (url.includes("xhscdn.com")) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => "image/webp" },
        arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
      };
    }
    visionModelCalls += 1;
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    // 默认共用模式：图片识别用文字那一份 Key，存着的 visionApiKey 不生效
    assert.equal(options.headers.Authorization, "Bearer test-deepseek-key");
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify([{
              image_index: 1,
              has_text: true,
              visible_text: "图片关键信息",
              factual_description: "图片补充了关键事实",
              summary_value: "essential"
            }])
          }
        }]
      })
    };
  };
  storageState.local.xhsAiConfig = context.XhsAi.DEFAULT_CONFIG;
  storageState.local.xhsAiPersistentSecrets = {
    textApiKey: "test-deepseek-key",
    visionApiKey: "test-vision-key"
  };
  const visionSender = { tab: { id: 42 }, url: payload.source.url };
  const visionPreparation = await context.prepareVisionPayload({
    payload: {
      source: { ...payload.source, pageSessionId: "page-session-1" },
      media: payload.media
    },
    pageSessionId: "page-session-1"
  }, visionSender);
  assert.equal(visionPreparation.ok, true);
  assert.equal(visionPreparation.preparedVision.status, "analyzed");
  assert.equal(visionPreparation.preparedVision.items.length, 1);
  assert.equal(visionModelCalls, 1);

  let textCalls = 0;
  let lastTextRequest = null;
  context.fetch = async (url, options) => {
    textCalls += 1;
    lastTextRequest = JSON.parse(options.body);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-deepseek-key");
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              headline: "用户反映测试事件",
              event_summary: "小红书用户发帖反映测试事件",
              opinion_points: [
                "部分网民关注事件进展",
                "部分网民质疑管理方式",
                "部分网民猜测事件原因",
                "部分网民担心后续影响",
                "部分网民呼吁彻查"
              ]
            })
          }
        }]
      })
    };
  };
  const textOnlyPayload = { ...payload, media: { images: [] }, source: { ...payload.source, givenUrl: "https://xhslink.cn/o/live-short" } };
  const cache = {};
  const firstSummary = await context.XhsAi.summarize(
    textOnlyPayload,
    context.XhsAi.DEFAULT_CONFIG,
    { textApiKey: "test-deepseek-key", visionApiKey: "" },
    cache
  );
  assert.match(firstSummary.text, /用户反映测试事件/);
  // v0.15.0 单帖概括与合并对齐：评论观点最多保留 4 条
  assert.equal(firstSummary.structured.opinionPoints.length, 4);
  assert.equal(textCalls, 1);
  const textEvidence = lastTextRequest.messages[1].content;
  assert.match(textEvidence, /"publishedDate":"8月8日"/);
  assert.doesNotMatch(textEvidence, /"location"|浙江/);
  const cachedSummary = await context.XhsAi.summarize(
    textOnlyPayload,
    context.XhsAi.DEFAULT_CONFIG,
    { textApiKey: "test-deepseek-key", visionApiKey: "" },
    cache
  );
  assert.equal(cachedSummary.text, firstSummary.text);
  assert.equal(textCalls, 1);

  const imageSummary = await context.XhsAi.summarize(
    payload,
    context.XhsAi.DEFAULT_CONFIG,
    { textApiKey: "test-deepseek-key", visionApiKey: "test-vision-key" },
    {},
    () => {},
    false,
    visionPreparation.preparedVision
  );
  assert.equal(imageSummary.evidence.imagesAnalyzed, 1);
  assert.equal(textCalls, 2);
  assert.equal(visionModelCalls, 1);

  const pageSender = {
    tab: { id: 42 },
    url: textOnlyPayload.source.url
  };
  await context.recordCaptureProgress({
    pageSessionId: "page-session-1",
    pageUrl: textOnlyPayload.source.url,
    noteId: textOnlyPayload.source.noteId,
    noteTitle: "测试/帖文",
    title: "正在读取评论",
    detail: "已加载 20 条一级评论",
    count: 20
  }, pageSender);
  const runningWorkflow = await context.getWorkflowState(42, "page-session-1", textOnlyPayload.source.url);
  assert.equal(runningWorkflow.status, "working");
  assert.equal(runningWorkflow.progress.percent, 12);
  assert.equal(runningWorkflow.progress.count, 20);
  assert.equal(runningWorkflow.noteTitle, "测试/帖文");
  assert.equal(
    await context.getWorkflowState(42, "page-session-after-refresh", textOnlyPayload.source.url),
    null
  );

  // —— 任务列表数据：LIST_WORKFLOWS 返回全部页签状态；标题显式优先、页签标题兜底、后续进度沿用 ——
  const listedDuringRun = await context.listWorkflowStates();
  assert.equal(listedDuringRun.ok, true);
  assert.ok(listedDuringRun.workflows.some((item) => item.tabId === 42 && item.status === "working"));

  await context.recordCaptureProgress({
    pageSessionId: "page-session-42",
    pageUrl: textOnlyPayload.source.url,
    noteId: "fallback-note",
    title: "正在读取帖文",
    detail: "获取元信息、互动数和媒体资源",
    count: 0
  }, { tab: { id: 44, title: "我的帖文 - 小红书" }, url: textOnlyPayload.source.url });
  const fallbackWorkflow = await context.getWorkflowState(44, "page-session-42", textOnlyPayload.source.url);
  assert.equal(fallbackWorkflow.noteTitle, "我的帖文 - 小红书");
  // 同一页面的后续进度不再带标题时，沿用已有标题而不是被页签标题覆盖
  await context.recordCaptureProgress({
    pageSessionId: "page-session-42",
    pageUrl: textOnlyPayload.source.url,
    noteId: "fallback-note",
    title: "正在读取评论",
    detail: "已加载 5 条一级评论",
    count: 5
  }, { tab: { id: 44 }, url: textOnlyPayload.source.url });
  assert.equal(
    (await context.getWorkflowState(44, "page-session-42", textOnlyPayload.source.url)).noteTitle,
    "我的帖文 - 小红书"
  );

  storageState.local.xhsAiConfig = context.XhsAi.DEFAULT_CONFIG;
  storageState.local.xhsAiPersistentSecrets = { textApiKey: "test-deepseek-key", visionApiKey: "" };
  const pageSummary = await context.summarizePagePayload({
    payload: {
      ...textOnlyPayload,
      source: { ...textOnlyPayload.source, pageSessionId: "page-session-1" }
    },
    force: false,
    pageSessionId: "page-session-1"
  }, pageSender);
  assert.equal(pageSummary.ok, true);
  const completedWorkflow = await context.getWorkflowState(42, "page-session-1", textOnlyPayload.source.url);
  assert.equal(completedWorkflow.status, "done");
  assert.equal(completedWorkflow.result.text, pageSummary.result.text);
  assert.equal(completedWorkflow.capture.source.pageSessionId, "page-session-1");
  assert.equal(completedWorkflow.noteTitle, "测试/帖文");
  assert.ok(runtimeMessages.some((message) => message.type === "XHS_AI_WORKFLOW_STATE"));

  // —— 截图识别与多帖合并 ——
  assert.match(context.XhsPrompts.screenshotSystem, /visible_comments/);
  assert.match(context.XhsPrompts.screenshotSystem, /image_description/);
  assert.match(context.XhsPrompts.mergeSystem, /posts 数组/);
  assert.equal(context.XhsAi.parseEngagementCount("1,255"), 1255);
  assert.equal(context.XhsAi.parseEngagementCount("1.2万"), 12000);
  assert.equal(context.XhsAi.parseEngagementCount("赞"), null);

  const screenshotPayload = context.XhsAi.buildScreenshotPayload({
    author: "难道你就一点猪也没有嘛",
    publishedDisplay: "3天前",
    title: "关于校园墙的一些看法",
    contentText: "针对校园墙上部分言论发表个人意见。",
    hashtags: ["校园墙"],
    likesRaw: "55",
    collectsRaw: "",
    commentsRaw: "998",
    visibleComments: [
      { author: "乙", content: "围观", likesRaw: "2", isAuthor: false },
      { author: "", content: "", likesRaw: "", isAuthor: false }
    ],
    uncertainties: [],
    imageCount: 2
  }, { sourceUrl: "", screenshotId: "shot-test-1" });
  assert.equal(screenshotPayload.source.origin, "user_screenshot");
  assert.equal(screenshotPayload.source.url, null);
  // v0.15.0 相对时间不再清空：保留原文，交由 resolvePublishedDate 以识别时刻（上传当天）换算
  assert.equal(screenshotPayload.note.publishedDisplay, "3天前");
  assert.ok(!screenshotPayload.uncertainties.some((item) => /3天前|无法换算/.test(item)));
  assert.equal(screenshotPayload.interactions.likes.value, 55);
  assert.equal(screenshotPayload.interactions.comments.value, 998);
  assert.equal(screenshotPayload.commentExport.extractedTopLevelCount, 1);
  assert.equal(screenshotPayload.commentExport.comments[0].likes.value, 2);

  // —— 截图相对时间按上传当天换算：exportedAt 即识别时刻 ——
  const fixedNow = new Date("2026-10-29T08:00:00.000Z");
  const relativeShotPayload = context.XhsAi.buildScreenshotPayload({
    author: "073.",
    publishedDisplay: "3天前",
    title: "北中医东院天桥",
    contentText: "正文",
    hashtags: [],
    imageText: "北中医东院天桥 建好了再通人 可以吗？",
    visibleComments: [],
    uncertainties: [],
    imageCount: 1
  }, { exportedAt: fixedNow, screenshotId: "shot-date-1" });
  assert.equal(relativeShotPayload.note.publishedDisplay, "3天前");
  assert.equal(context.XhsAi.resolvePublishedDate(relativeShotPayload).iso, "2026-10-26");
  assert.equal(context.XhsAi.screenshotDateNotice(relativeShotPayload), "发帖日期按上传当天换算为 10月26日");
  const relativeShotRender = context.XhsAi.renderSummary({
    headline: "网民反映某学院天桥摇晃存安全隐患",
    eventSummary: "小红书平台用户“@073.”发帖反映天桥摇晃。",
    opinionPoints: []
  }, relativeShotPayload);
  assert.match(relativeShotRender, /\n10月26日，小红书平台用户“@073\.”发帖反映天桥摇晃。/);

  // 截图上的绝对日期照常使用，不显示换算提示
  const absoluteShotPayload = context.XhsAi.buildScreenshotPayload({
    author: "073.",
    publishedDisplay: "09-26",
    title: "绝对日期帖",
    contentText: "正文",
    hashtags: [],
    visibleComments: [],
    uncertainties: [],
    imageCount: 1
  }, { exportedAt: fixedNow, screenshotId: "shot-date-2" });
  assert.equal(absoluteShotPayload.note.publishedDisplay, "09-26");
  assert.equal(context.XhsAi.resolvePublishedDate(absoluteShotPayload).display, "9月26日");
  assert.equal(context.XhsAi.screenshotDateNotice(absoluteShotPayload), "");

  // 仍无法解析的时间格式保持兜底：不写日期、进 warnings、不给换算提示
  const unparseableShotPayload = context.XhsAi.buildScreenshotPayload({
    author: "073.",
    publishedDisplay: "前些天",
    title: "无法解析时间",
    contentText: "正文",
    hashtags: [],
    visibleComments: [],
    uncertainties: [],
    imageCount: 1
  }, { exportedAt: fixedNow, screenshotId: "shot-date-3" });
  assert.equal(context.XhsAi.resolvePublishedDate(unparseableShotPayload), null);
  assert.ok(unparseableShotPayload.uncertainties.some((item) => /前些天/.test(item)));
  assert.equal(context.XhsAi.screenshotDateNotice(unparseableShotPayload), "");

  // —— 截图配图文字并入 imageEvidence，走与网页帖相同的写作规则；证据里不再有裸 imageText ——
  const shotEvidence = context.XhsAi.buildEvidence(relativeShotPayload, [], null);
  assert.equal(shotEvidence.note.imageText, undefined);
  assert.equal(shotEvidence.imageEvidence.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(shotEvidence.imageEvidence[0])), {
    image_index: 1,
    has_text: true,
    visible_text: "北中医东院天桥 建好了再通人 可以吗？",
    factual_description: "",
    summary_value: "supporting",
    include_reason: "截图中的帖文配图文字",
    people: [],
    organizations: [],
    dates: [],
    claims: [],
    uncertainties: []
  });
  assert.doesNotMatch(JSON.stringify(shotEvidence), /imageText/);
  assert.equal(context.XhsAi.buildEvidence(absoluteShotPayload, [], null).imageEvidence.length, 0);

  // —— 截图里的视频画面描述同样并入 imageEvidence 的 factual_description ——
  const sceneShotPayload = context.XhsAi.buildScreenshotPayload({
    author: "某用户",
    publishedDisplay: "42分钟前",
    title: "某校12号宿舍楼着火了",
    contentText: "",
    hashtags: ["火灾"],
    imageDescription: "视频画面中宿舍楼旁冒出大量白色浓烟。",
    visibleComments: [],
    uncertainties: [],
    imageCount: 1
  }, { exportedAt: fixedNow, screenshotId: "shot-scene" });
  const sceneEvidence = JSON.parse(JSON.stringify(context.XhsAi.buildEvidence(sceneShotPayload, [], null)));
  assert.equal(sceneEvidence.imageEvidence.length, 1);
  assert.equal(sceneEvidence.imageEvidence[0].has_text, false);
  assert.equal(sceneEvidence.imageEvidence[0].visible_text, "");
  assert.equal(sceneEvidence.imageEvidence[0].factual_description, "视频画面中宿舍楼旁冒出大量白色浓烟。");
  assert.equal(sceneEvidence.imageEvidence[0].include_reason, "截图中的帖文配图或视频画面");
  assert.doesNotMatch(JSON.stringify(sceneEvidence), /imageDescription/);

  // —— v0.16.6：话题标签与评论在证据里带用途说明；评论保持原位，紧跟在说明之后 ——
  const tagEvidence = JSON.parse(JSON.stringify(context.XhsAi.buildEvidence({
    source: { platform: "xiaohongshu", noteId: "tag-note" },
    note: { title: "标题", content: "", hashtags: ["#火灾", "bjut", " "] },
    media: { images: [] },
    commentExport: { comments: [{ content: "后面咋处理的呀", likes: { value: 2 } }] }
  }, [], null)));
  assert.equal(tagEvidence.note.hashtags, undefined);
  assert.deepEqual(tagEvidence.note.topicTags, { usage: context.XhsPrompts.topicTagsUsage, tags: ["火灾", "bjut"] });
  assert.match(context.XhsPrompts.topicTagsUsage, /不写进概括/);
  assert.match(context.XhsPrompts.commentsUsage, /只用于归纳 opinion_points，不写进 event_summary/);
  const tagEvidenceKeys = Object.keys(tagEvidence);
  assert.equal(tagEvidenceKeys.indexOf("commentsUsage") + 1, tagEvidenceKeys.indexOf("comments"));
  assert.equal(sceneEvidence.note.topicTags.tags[0], "火灾");
  assert.equal(sceneEvidence.commentsUsage, context.XhsPrompts.noCommentsUsage, "没有评论时说明不要写网民观点");

  // —— v0.24.10：没有评论时写「暂无评论」；按钮文字「赞」「评论」不当成数字；没有评论就没有网民观点 ——
  const metricPayload = (likesRaw, commentsRaw, extra = {}) => ({
    source: { platform: "xiaohongshu", noteId: "metric-note" },
    note: { title: "标题", content: "正文" },
    media: { images: [] },
    interactions: {
      likes: { raw: likesRaw, value: /\d/.test(likesRaw || "") ? Number.parseInt(likesRaw, 10) : null },
      comments: { raw: commentsRaw, value: /\d/.test(commentsRaw || "") ? Number.parseInt(commentsRaw, 10) : null },
      ...extra
    },
    commentExport: { comments: [] }
  });
  const metricStructured = { headline: "标题", eventSummary: "正文", opinionPoints: [] };
  const engagementOf = (item) => context.XhsAi.renderSummary(metricStructured, item).match(/正文。(.*?)（/)[1];
  const mergedEngagementOf = (...items) => context.XhsAi.renderMergedSummary(metricStructured, items).match(/正文。(.*?)（/)[1];
  assert.equal(engagementOf(metricPayload("102", "评论")), "截至目前，该帖文获102次点赞、暂无评论。");
  assert.equal(engagementOf(metricPayload("102", "0")), "截至目前，该帖文获102次点赞、暂无评论。");
  assert.equal(engagementOf(metricPayload("102", null, {
    displayedCommentTotalRaw: "共 0 条评论", displayedCommentTotal: 0
  })), "截至目前，该帖文获102次点赞、暂无评论。");
  assert.equal(engagementOf(metricPayload("赞", "评论")), "截至目前，该帖文暂无评论。");
  assert.equal(engagementOf(metricPayload("赞", "7")), "截至目前，该帖文有7条评论。");
  assert.equal(engagementOf(metricPayload("102", null)), "截至目前，该帖文获102次点赞。", "没读到评论数时不下「暂无」的结论");
  assert.equal(engagementOf(metricPayload("102", null, {
    displayedCommentTotalRaw: "共 67 条评论", displayedCommentTotal: 67
  })), "截至目前，该帖文获102次点赞、67条评论。");
  const staleButton = metricPayload("102", "评论");
  staleButton.commentExport.comments = [{ content: "有评论" }];
  assert.equal(engagementOf(staleButton), "截至目前，该帖文获102次点赞。", "读到了评论就不能写暂无评论");
  assert.equal(mergedEngagementOf(metricPayload("102", "评论")), "截至目前，该帖文获102次点赞、暂无评论。");
  assert.equal(mergedEngagementOf(metricPayload("102", "评论"), metricPayload("3", "评论")), "截至目前，上述帖文共获105次点赞、暂无评论。");
  assert.equal(mergedEngagementOf(metricPayload("102", "评论"), metricPayload("3", "8")), "截至目前，上述帖文共获105次点赞、8条评论。");
  assert.equal(mergedEngagementOf(metricPayload("102", "评论"), metricPayload("3", null)), "截至目前，上述帖文共获105次点赞。");

  const fetchBeforeNoComments = context.fetch;
  context.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      headline: "标题", event_summary: "正文", opinion_points: ["部分网民反映问题"]
    }) } }] })
  });
  const noCommentPayload = metricPayload("102", "评论");
  const withCommentPayload = metricPayload("102", "1");
  withCommentPayload.commentExport.comments = [{ content: "确实有问题" }];
  const summaryArgs = [context.XhsAi.DEFAULT_CONFIG, { textApiKey: "test-key" }];
  const noCommentSummary = await context.XhsAi.summarize(noCommentPayload, ...summaryArgs);
  assert.equal(noCommentSummary.structured.opinionPoints.length, 0);
  assert.doesNotMatch(noCommentSummary.text, /部分网民/);
  assert.match((await context.XhsAi.summarize(withCommentPayload, ...summaryArgs)).text, /1条评论。部分网民反映问题。/);
  assert.doesNotMatch((await context.XhsAi.summarizeMerged([noCommentPayload, noCommentPayload], ...summaryArgs)).text, /部分网民/);
  assert.match((await context.XhsAi.summarizeMerged([noCommentPayload, withCommentPayload], ...summaryArgs)).text, /部分网民反映问题。/);
  context.fetch = fetchBeforeNoComments;

  const mergedRender = context.XhsAi.renderMergedSummary({
    headline: "网传某校学生发表不当言论引争议",
    eventSummary: "账号“@溜溜球”发帖询问某校“闪婚姐”是怎么回事；当日另一账号也就该话题发表意见。",
    opinionPoints: ["部分网民好奇事件全貌", "部分网民分享校园墙截图"]
  }, [textOnlyPayload, screenshotPayload]);
  assert.match(mergedRender, /^★ 网传某校学生发表不当言论引争议\n8月8日，/);
  assert.match(mergedRender, /上述帖文共获67次点赞、1098条评论。/);
  assert.match(mergedRender, /部分网民好奇事件全貌；部分网民分享校园墙截图。（小红书/);
  assert.match(mergedRender, /（小红书 https:\/\/xhslink\.cn\/o\/live-short；另1条原帖已删除）$/);
  assert.equal(
    context.XhsAi.renderMergedSourceSuffix([textOnlyPayload, screenshotPayload]),
    "（小红书 https://xhslink.cn/o/live-short；另1条原帖已删除）"
  );
  assert.equal(
    mergedRender,
    "★ 网传某校学生发表不当言论引争议\n" +
    "8月8日，账号“@溜溜球”发帖询问某校“闪婚姐”是怎么回事；当日另一账号也就该话题发表意见。" +
    "截至目前，上述帖文共获67次点赞、1098条评论。" +
    "部分网民好奇事件全貌；部分网民分享校园墙截图。" +
    context.XhsAi.renderMergedSourceSuffix([textOnlyPayload, screenshotPayload])
  );

  const shotOnlyRender = context.XhsAi.renderMergedSummary({
    headline: "据截图反映某事件",
    eventSummary: "截图显示有账号发帖反映某事件。",
    opinionPoints: []
  }, [screenshotPayload]);
  assert.match(shotOnlyRender, /截至目前，该帖文获55次点赞、998条评论。/);
  assert.match(shotOnlyRender, /（原帖已删除，内容据用户上传截图整理）$/);

  // 分开模式：同一 API 域名、图片单独填 Key 时，截图识别用图片 Key（下方按 Authorization 区分两类请求）
  storageState.local.xhsAiConfig = { ...context.XhsAi.DEFAULT_CONFIG, modelMode: "split" };
  storageState.local.xhsAiPersistentSecrets = {
    textApiKey: "test-deepseek-key",
    visionApiKey: "test-vision-key"
  };
  let mergeTextCalls = 0;
  let lastMergeRequest = null;
  context.fetch = async (url, options) => {
    if (options.headers.Authorization === "Bearer test-vision-key") {
      const body = JSON.parse(options.body);
      assert.equal(options.headers.Authorization, "Bearer test-vision-key");
      assert.match(body.messages[0].content, /帖文截图识别助手/);
      assert.equal(body.messages[1].content[body.messages[1].content.length - 1].text, "以上共 1 张截图，来自同一条帖文。请综合全部截图返回一个 JSON 对象，不要输出 Markdown。");
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                author: "溜溜球",
                published_display: "2026-09-16",
                title: "闪婚姐是怎么回事",
                content_text: "询问某校闪婚姐事件。",
                hashtags: [],
                image_description: "配图为校园墙投稿截图。",
                likes_raw: "1200",
                collects_raw: "10",
                comments_raw: "233",
                visible_comments: [{ author: "丙", content: "求科普", likes_raw: "3", is_author: false }],
                uncertainties: ["右上角互动数字被遮挡"]
              })
            }
          }]
        })
      };
    }
    mergeTextCalls += 1;
    lastMergeRequest = JSON.parse(options.body);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              headline: "网传某校学生婚姻选择言论引争议",
              event_summary: "小红书平台用户“@测试用户”发帖反映测试事件；当日小红书平台用户“@溜溜球”发帖询问某校“闪婚姐”是怎么回事。",
              opinion_points: ["部分网民好奇事件全貌", "部分网民分享校园墙相关截图"]
            })
          }
        }]
      })
    };
  };

  await context.clearMergeBasket();
  const liveAdded = await context.addToMergeBasket(textOnlyPayload);
  assert.equal(liveAdded.ok, true);
  assert.equal(liveAdded.basket.length, 1);
  assert.equal(liveAdded.basket[0].kind, "live_page");
  const replacedAdd = await context.addToMergeBasket(textOnlyPayload);
  assert.equal(replacedAdd.replaced, true);
  assert.equal(replacedAdd.basket.length, 1);

  const invalidLink = await context.addScreenshotToBasket({
    images: ["data:image/png;base64,QUJD"],
    sourceUrl: "https://example.com/not-xhs"
  }).catch((error) => error);
  assert.match(invalidLink.message, /小红书帖文地址/);

  const shotAdded = await context.addScreenshotToBasket({
    images: ["data:image/png;base64,QUJD"],
    sourceUrl: " https://xhslink.cn/o/2CIVt7d2Y6p "
  });
  assert.equal(shotAdded.ok, true);
  assert.equal(shotAdded.basket.length, 2);
  assert.equal(shotAdded.basket[1].kind, "user_screenshot");
  assert.equal(shotAdded.basket[1].hasUrl, true);
  assert.equal(shotAdded.warnings.length, 1);
  assert.equal(shotAdded.warnings[0], "右上角互动数字被遮挡");
  // v0.18.0：截图加入清单的响应带上 payload，侧边栏要用它生成存档
  assert.equal(shotAdded.payload?.source?.origin, "user_screenshot");

  const listed = await context.listMergeBasket();
  assert.equal(listed.basket.length, 2);
  assert.equal(listed.basket[0].id, `note:${textOnlyPayload.source.noteId}`);
  assert.match(listed.basket[1].id, /^shot:/);

  const mergedResponse = await context.summarizeMergeBasket({ force: true });
  assert.equal(mergedResponse.ok, true);
  assert.equal(mergedResponse.result.postCount, 2);
  // v0.18.0：合并结果带各条目的存档键（与 archive.js 的 captureKey 同格式），用于关联存档文件夹
  assert.equal(mergedResponse.result.captureKeys.length, 2);
  assert.equal(
    mergedResponse.result.captureKeys[0],
    `xiaohongshu|${textOnlyPayload.source.noteId}|${textOnlyPayload.exportedAt}`
  );
  assert.match(mergedResponse.result.captureKeys[1], /^xiaohongshu\|shot-[^|]+\|\d{4}-/);
  assert.equal(mergeTextCalls, 1);
  assert.equal(lastMergeRequest.messages[0].content, context.XhsPrompts.mergeSystem);
  const mergedEvidence = lastMergeRequest.messages[1].content;
  assert.match(mergedEvidence, /"task":"merge_multiple_notes"/);
  assert.match(mergedEvidence, /"postCount":2/);
  assert.match(mergedEvidence, /"origin":"live_page"/);
  assert.match(mergedEvidence, /"origin":"user_screenshot"/);
  assert.match(mergedEvidence, /"factual_description":"配图为校园墙投稿截图。"/);
  // 补充委托验收：证据带发帖人，正文以首帖发帖人引出并点名后续发帖人，评论只出现在“部分网民”部分
  assert.match(mergedEvidence, /"author":"测试用户"/);
  assert.match(mergedEvidence, /"author":"溜溜球"/);
  assert.match(
    mergedResponse.result.text,
    /^★ 网传某校学生婚姻选择言论引争议\n8月8日，小红书平台用户“@测试用户”发帖反映测试事件；当日小红书平台用户“@溜溜球”/
  );
  assert.doesNotMatch(mergedResponse.result.text, /评论中/);
  assert.match(mergedResponse.result.text, /上述帖文共获1212次点赞、333条评论。/);
  assert.match(
    mergedResponse.result.text,
    /（小红书 https:\/\/xhslink\.cn\/o\/live-short；https:\/\/xhslink\.cn\/o\/2CIVt7d2Y6p）$/
  );
  assert.equal(mergedResponse.result.evidence.postCount, 2);
  assert.equal(mergedResponse.result.evidence.topLevelComments, 2);
  assert.equal(mergedResponse.result.renderedText, mergedResponse.result.text);
  assert.ok(runtimeMessages.some((message) => message.type === "XHS_AI_MERGE_PROGRESS"));

  const cachedMerge = await context.summarizeMergeBasket({ force: false });
  assert.equal(cachedMerge.ok, true);
  assert.equal(mergeTextCalls, 1);

  // 几批截图可以同时识别完、同时落地：并发加入必须排队写入，不能后写覆盖先写
  const concurrentAdds = await Promise.all([0, 1, 2].map((index) => context.addToMergeBasket({
    ...textOnlyPayload,
    source: { ...textOnlyPayload.source, noteId: `6a7602930000000025007${String(index).padStart(2, "0")}` }
  })));
  assert.deepEqual(
    concurrentAdds.map((added) => added.id),
    [0, 1, 2].map((index) => `note:6a7602930000000025007${String(index).padStart(2, "0")}`),
    "加入合并应返回新条目 ID，供面板补上识别期间贴的链接"
  );
  assert.equal((await context.listMergeBasket()).basket.length, 5);
  const overflow = await context.addToMergeBasket({
    ...textOnlyPayload,
    source: { ...textOnlyPayload.source, noteId: "6a7602930000000025007ff" }
  }).catch((error) => error);
  assert.match(overflow.message, /最多放 5 条/);
  for (let index = 0; index < 3; index += 1) {
    await context.removeFromMergeBasket({ id: `note:6a7602930000000025007${String(index).padStart(2, "0")}` });
  }
  assert.equal((await context.listMergeBasket()).basket.length, 2);

  const mergeDoneSender = { tab: { id: 43 }, url: textOnlyPayload.source.url };
  await context.recordMergeCaptureDone({
    pageSessionId: "page-session-merge",
    pageUrl: textOnlyPayload.source.url,
    noteId: textOnlyPayload.source.noteId,
    detail: "已采集 3 条一级评论和 0 张图片。"
  }, mergeDoneSender);
  const mergeDoneWorkflow = await context.getWorkflowState(43, "page-session-merge", textOnlyPayload.source.url);
  assert.equal(mergeDoneWorkflow.status, "done");
  assert.equal(mergeDoneWorkflow.result, null);
  assert.match(mergeDoneWorkflow.progress.detail, /3 条一级评论/);

  // —— 截图单次上限 20 张（与面板 SCREENSHOT_BATCH_LIMIT 一致），超出时在调用模型前拦下 ——
  const overLimitShots = await context.recognizeScreenshots({
    images: Array.from({ length: 21 }, () => "data:image/png;base64,QUJD")
  }).catch((error) => error);
  assert.match(overLimitShots.message, /单次最多识别 20 张截图/);
  // 截图识别超时随张数放宽：8 张以内 120 秒，每多一张加 10 秒，最多 240 秒
  assert.equal(context.XhsAi.screenshotTimeoutMs(1), 120000);
  assert.equal(context.XhsAi.screenshotTimeoutMs(8), 120000);
  assert.equal(context.XhsAi.screenshotTimeoutMs(14), 180000);
  assert.equal(context.XhsAi.screenshotTimeoutMs(20), 240000);
  assert.equal(context.XhsAi.screenshotTimeoutMs(40), 240000);

  // —— 单条视图：截图识别后直接概括 ——
  await context.clearMergeBasket();
  const recognized = await context.recognizeScreenshots({
    images: ["data:image/png;base64,QUJD"],
    sourceUrl: "https://xhslink.cn/o/recognize-test"
  });
  assert.equal(recognized.ok, true);
  assert.equal(recognized.payload.source.origin, "user_screenshot");
  assert.ok(String(recognized.payload.source.screenshotId).length > 0);
  assert.equal((await context.listMergeBasket()).basket.length, 0);

  const shotSingle = await context.summarizePayload(recognized.payload, false);
  assert.equal(shotSingle.ok, true);
  assert.match(shotSingle.result.text, /截至目前，该帖文获1200次点赞、233条评论。/);
  assert.match(shotSingle.result.text, /（小红书 https:\/\/xhslink\.cn\/o\/recognize-test）$/);
  assert.equal(shotSingle.result.renderedText, shotSingle.result.text);

  const renderedShotSingle = context.XhsAi.renderSummary({
    headline: "据截图反映某事件",
    eventSummary: "截图显示有账号发帖反映某事件。",
    opinionPoints: []
  }, screenshotPayload);
  assert.match(renderedShotSingle, /截至目前，该帖文获55次点赞、998条评论。/);
  assert.match(renderedShotSingle, /（原帖已删除，内容据用户上传截图整理）$/);

  // —— 概括历史：成功即追加，失败/关闭开关不记录 ——
  const historyEntries = storageState.local.xhsAiHistoryV1;
  assert.equal(historyEntries.length, 4);
  assert.equal(historyEntries[0].kind, "single");
  assert.equal(historyEntries[0].platform, "xiaohongshu");
  assert.equal(historyEntries[0].title, "测试/帖文");
  assert.equal(historyEntries[0].author, "测试用户");
  // 帖文 payload 带 givenUrl（链接概括流）时，历史条目 url 优先记录给定链接
  assert.equal(historyEntries[0].url, "https://xhslink.cn/o/live-short");
  assert.match(historyEntries[0].result.text, /用户反映测试事件/);
  assert.equal(historyEntries[1].kind, "merge");
  assert.equal(historyEntries[1].title, "合并 2 条帖文");
  assert.equal(historyEntries[1].url, null);
  assert.equal(historyEntries[2].kind, "merge");
  assert.equal(historyEntries[3].kind, "screenshot");
  assert.equal(historyEntries[3].url, "https://xhslink.cn/o/recognize-test");

  const historyListed = await context.listHistory();
  assert.equal(historyListed.ok, true);
  assert.equal(historyListed.items.length, 4);
  assert.equal(historyListed.items[0].kind, "screenshot");

  await context.removeHistoryEntry({ id: historyEntries[3].id });
  assert.equal((await context.listHistory()).items.length, 3);

  // 链接概括流：历史条目 url 优先记录用户提供的链接
  const givenHistoryEntry = await context.recordHistory(
    { ...payload, source: { ...payload.source, givenUrl: "https://xhslink.cn/o/given-test" } },
    { text: "★ 短链帖文概括", createdAt: 123 }
  );
  assert.equal(givenHistoryEntry.url, "https://xhslink.cn/o/given-test");

  // 固定条数上限：超出后淘汰最旧
  for (let index = 0; index < 105; index += 1) {
    await context.appendHistoryEntry({ id: `hist-fill-${index}`, createdAt: index });
  }
  const filled = storageState.local.xhsAiHistoryV1;
  assert.equal(filled.length, 100);
  assert.equal(filled[0].id, "hist-fill-5");
  assert.equal(filled[99].id, "hist-fill-104");

  await context.clearHistory();
  assert.equal(storageState.local.xhsAiHistoryV1.length, 0);

  // —— 链接解析：长链直接取路径 ID；短链按 路径 → 查询参数 → og:url 顺序解析 ——
  const pathResolved = await context.resolveLink(
    `https://www.xiaohongshu.com/explore/${payload.source.noteId}?xsec_token=test-token`
  );
  assert.equal(pathResolved.ok, true);
  assert.equal(pathResolved.platform, "xiaohongshu");
  assert.equal(pathResolved.noteId, payload.source.noteId);
  const weiboResolved = await context.resolveLink("https://weibo.com/1257000310/RhJDvgyf3");
  assert.equal(weiboResolved.platform, "weibo");
  assert.equal(weiboResolved.noteId, "RhJDvgyf3");
  // 纯数字路径段是 mid，可能不等同于 mblogid：按解析不出 ID 处理
  const weiboNumericMid = await context.resolveLink("https://weibo.com/1257000310/5012345678901234");
  assert.equal(weiboNumericMid.platform, "weibo");
  assert.equal(weiboNumericMid.noteId, null);
  await assert.rejects(context.resolveLink("https://example.com/not-a-post"), /只支持小红书或微博/);

  const shortNoteId = "6ab3c400000000000200d10e";
  let shortFetch = null;
  context.fetch = async (url, options) => {
    shortFetch = { url, options };
    assert.equal(options.redirect, "follow");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal, "短链请求应带超时信号");
    return {
      ok: true,
      url: `https://www.xiaohongshu.com/discovery/item/${shortNoteId}?xsec_token=tok&xsec_source=app_share`,
      text: async () => "<html></html>"
    };
  };
  const shortByPath = await context.resolveLink("https://xhslink.cn/o/path-id");
  assert.equal(shortByPath.noteId, shortNoteId);
  assert.equal(shortFetch.url, "https://xhslink.cn/o/path-id");
  const shortDotCom = await context.resolveLink("https://xhslink.com/o/dotcom-id");
  assert.equal(shortDotCom.noteId, shortNoteId);
  assert.equal(shortFetch.url, "https://xhslink.com/o/dotcom-id");

  const encodedRedirect = encodeURIComponent(
    `https://www.xiaohongshu.com/explore/${shortNoteId}?xsec_token=tok`
  );
  context.fetch = async () => ({
    ok: true,
    url: `https://www.xiaohongshu.com/website-login/captcha?redirectPath=${encodedRedirect}`,
    text: async () => "<html></html>"
  });
  const shortByQuery = await context.resolveLink("https://xhslink.cn/o/query-id");
  assert.equal(shortByQuery.noteId, shortNoteId);

  // 风控/404 页会把 redirectPath 再套一层编码塞进 source 参数，需要解两层
  const nestedRedirect = encodeURIComponent(
    encodeURIComponent(`https://www.xiaohongshu.com/discovery/item/${shortNoteId}?xsec_token=tok`)
  );
  context.fetch = async () => ({
    ok: true,
    url: `https://www.xiaohongshu.com/404?source=${nestedRedirect}&error_code=300031`,
    text: async () => "<html></html>"
  });
  const shortByNestedQuery = await context.resolveLink("https://xhslink.cn/o/nested-query");
  assert.equal(shortByNestedQuery.noteId, shortNoteId);

  context.fetch = async () => ({
    ok: true,
    url: "https://www.xiaohongshu.com/website-login/captcha",
    text: async () => `<html><head><meta property="og:url" content="https://www.xiaohongshu.com/explore/${shortNoteId}?xsec_token=tok"></head></html>`
  });
  const shortByOgUrl = await context.resolveLink("https://xhslink.cn/o/og-id");
  assert.equal(shortByOgUrl.noteId, shortNoteId);

  context.fetch = async () => ({
    ok: true,
    url: "https://www.xiaohongshu.com/website-login/captcha",
    text: async () => "<html><head><title>登录</title></head><body>没有帖子 ID</body></html>"
  });
  const shortUnresolved = await context.resolveLink("https://xhslink.cn/o/unresolved");
  assert.equal(shortUnresolved.ok, true);
  assert.equal(shortUnresolved.noteId, null);
  assert.equal(shortUnresolved.landing, "www.xiaohongshu.com/website-login/captcha");

  // 三层编码塞在参数里：整条地址逐层解码也能找到
  const tripleRedirect = encodeURIComponent(encodeURIComponent(encodeURIComponent(
    `https://www.xiaohongshu.com/discovery/item/${shortNoteId}?xsec_token=tok`
  )));
  context.fetch = async () => ({
    ok: true,
    url: `https://www.xiaohongshu.com/website-login/error?redirectPath=${tripleRedirect}`,
    text: async () => "<html></html>"
  });
  assert.equal((await context.resolveLink("https://xhslink.com/o/triple")).noteId, shortNoteId);

  // 短链域名自己返回 200 落地页、用脚本或 meta refresh 跳转
  context.fetch = async () => ({
    ok: true,
    url: "https://xhslink.com/o/script-jump",
    text: async () => `<html><script>window.location.href="https:\/\/www.xiaohongshu.com\/discovery\/item\/${shortNoteId}?xsec_token=tok"</script></html>`
  });
  assert.equal((await context.resolveLink("https://xhslink.com/o/script-jump")).noteId, shortNoteId);
  context.fetch = async () => ({
    ok: true,
    url: "https://xhslink.com/o/refresh-jump",
    text: async () => `<html><head><meta http-equiv="refresh" content="0;url=https://www.xiaohongshu.com/explore/${shortNoteId}"></head></html>`
  });
  assert.equal((await context.resolveLink("https://xhslink.com/o/refresh-jump")).noteId, shortNoteId);
  context.fetch = async () => ({
    ok: true,
    url: "https://xhslink.com/o/state-id",
    text: async () => `<html><script>window.__INITIAL_STATE__={"note":{"noteId":"${shortNoteId}"}}</script></html>`
  });
  assert.equal((await context.resolveLink("https://xhslink.com/o/state-id")).noteId, shortNoteId);

  // 已落到小红书页面时仍只读 meta，不扫正文里的推荐帖
  context.fetch = async () => ({
    ok: true,
    url: "https://www.xiaohongshu.com/explore",
    text: async () => `<html><body><a href="/explore/${shortNoteId}">推荐</a></body></html>`
  });
  assert.equal((await context.resolveLink("https://xhslink.com/o/feed")).noteId, null);

  // 匿名请求落到 /404、地址里没有 ID：从 webRequest 记录的中间跳转里取
  const redirectListeners = new Set();
  context.chrome.webRequest = {
    onBeforeRedirect: {
      addListener: (listener, filter) => {
        assert.ok(filter.urls.includes("https://xhslink.com/*"));
        redirectListeners.add(listener);
      },
      removeListener: (listener) => redirectListeners.delete(listener)
    }
  };
  context.fetch = async (url) => {
    for (const listener of redirectListeners) {
      listener({ requestId: "other", tabId: 5, url, redirectUrl: `https://www.xiaohongshu.com/explore/${"f".repeat(24)}` });
      listener({ requestId: "r1", tabId: -1, url, redirectUrl: `https://www.xiaohongshu.com/discovery/item/${shortNoteId}?xsec_token=tok&type=normal` });
      listener({ requestId: "r1", tabId: -1, url: `https://www.xiaohongshu.com/discovery/item/${shortNoteId}`, redirectUrl: "https://www.xiaohongshu.com/404?source=%2F404%2Fsec_x&error_code=300031" });
    }
    return {
      ok: true,
      url: "https://www.xiaohongshu.com/404?source=%2F404%2Fsec_x&error_code=300031",
      text: async () => "<html><head><title>404</title></head></html>"
    };
  };
  const via404 = await context.resolveLink("https://xhslink.com/o/97LkVP8c2EJ");
  assert.equal(via404.noteId, shortNoteId);
  assert.equal(redirectListeners.size, 0, "解析结束后应移除跳转监听");
  delete context.chrome.webRequest;
  assert.equal(shortUnresolved.platform, "xiaohongshu");

  context.fetch = async () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  };
  await assert.rejects(context.resolveLink("https://xhslink.cn/o/timeout"), /短链超时|解析短链超时/);

  // —— 换链接：只写 givenUrl、重新渲染、同步历史，不调用模型 ——
  await context.clearHistory();
  const relinkPayload = { ...textOnlyPayload, source: { ...textOnlyPayload.source } };
  const relinkStructured = {
    headline: "换链接测试",
    eventSummary: "用户发帖反映测试事件",
    opinionPoints: ["部分网民关注进展"]
  };
  const relinkResult = {
    text: "旧链接文本",
    structured: relinkStructured,
    historyId: "hist-relink",
    evidence: { textModel: "test-model" },
    notification: null,
    createdAt: 100
  };
  await context.recordHistory(relinkPayload, relinkResult, "hist-relink");
  let relinkModelCalls = 0;
  context.fetch = async () => {
    relinkModelCalls += 1;
    throw new Error("换链接不应发起任何网络请求（短链已在面板解析）");
  };
  const relinked = await context.relinkResult({
    payload: relinkPayload,
    result: relinkResult,
    givenUrl: "https://xhslink.cn/o/relinked",
    verified: true
  });
  assert.equal(relinked.ok, true);
  assert.equal(relinkModelCalls, 0);
  assert.equal(relinked.linkApplied, "rerendered");
  assert.equal(relinked.payload.source.givenUrl, "https://xhslink.cn/o/relinked");
  assert.equal(relinked.payload.source.givenUrlVerified, true);
  assert.equal(relinked.payload.source.url, relinkPayload.source.url);
  assert.match(relinked.result.text, /（小红书 https:\/\/xhslink\.cn\/o\/relinked）$/);
  assert.equal(relinked.result.renderedText, relinked.result.text);
  assert.doesNotMatch(relinked.result.text, /xsec_token/);
  let relinkHistory = (await context.listHistory()).items.find((entry) => entry.id === "hist-relink");
  assert.equal(relinkHistory.url, "https://xhslink.cn/o/relinked");
  assert.match(relinkHistory.result.text, /xhslink\.cn\/o\/relinked/);

  // 清空 givenUrl：结果回到落地页地址，历史同步
  const cleared = await context.relinkResult({
    payload: relinked.payload,
    result: relinked.result,
    givenUrl: "",
    verified: false
  });
  assert.equal(cleared.payload.source.givenUrl, undefined);
  assert.equal(cleared.payload.source.givenUrlVerified, undefined);
  assert.doesNotMatch(cleared.result.text, /xhslink\.cn/);
  assert.match(cleared.result.text, /xsec_token=test-token/);
  relinkHistory = (await context.listHistory()).items.find((entry) => entry.id === "hist-relink");
  assert.equal(relinkHistory.url, cleared.payload.source.url);

  // 带了页签信息时同步工作流快照，面板重开不会显示旧链接
  await context.updateWorkflowState(70, "page-session-relink", {
    pageUrl: textOnlyPayload.source.url,
    noteId: textOnlyPayload.source.noteId,
    noteTitle: "换链接测试",
    status: "done",
    progress: { state: "done", title: "概括完成", detail: "已按固定格式生成。", percent: 100 }
  });
  const relinkedWorkflow = await context.relinkResult({
    payload: relinkPayload,
    result: relinkResult,
    givenUrl: "https://xhslink.cn/o/workflow-link",
    verified: true,
    tabId: 70,
    pageSessionId: "page-session-relink"
  });
  const workflowAfterRelink = await context.getWorkflowState(
    70,
    "page-session-relink",
    textOnlyPayload.source.url
  );
  assert.equal(workflowAfterRelink.capture.source.givenUrl, "https://xhslink.cn/o/workflow-link");
  assert.equal(workflowAfterRelink.result.text, relinkedWorkflow.result.text);
  assert.equal(workflowAfterRelink.progress.title, "链接已更新");

  // 页签任务仍在进行：不覆盖工作流快照，只返回重渲染结果
  await context.recordCaptureProgress({
    pageSessionId: "page-session-busy",
    pageUrl: textOnlyPayload.source.url,
    noteId: textOnlyPayload.source.noteId,
    noteTitle: "任务进行中",
    title: "正在读取评论",
    detail: "已加载 1 条一级评论",
    count: 1
  }, { tab: { id: 71 }, url: textOnlyPayload.source.url });
  const busyRelink = await context.relinkResult({
    payload: relinkPayload,
    result: relinkResult,
    givenUrl: "https://xhslink.cn/o/busy-link",
    verified: true,
    tabId: 71,
    pageSessionId: "page-session-busy"
  });
  assert.match(busyRelink.result.text, /busy-link/);
  const busyWorkflow = await context.getWorkflowState(71, "page-session-busy", textOnlyPayload.source.url);
  assert.equal(busyWorkflow.status, "working");
  assert.equal(busyWorkflow.result, null);
  assert.equal(busyWorkflow.capture, undefined);
  assert.equal(busyWorkflow.progress.title, "正在读取评论");

  // 页面会话不一致：同样不改写工作流
  await context.updateWorkflowState(72, "page-session-old", {
    pageUrl: textOnlyPayload.source.url,
    noteId: textOnlyPayload.source.noteId,
    status: "done",
    progress: { state: "done", title: "概括完成", detail: "已完成。", percent: 100 }
  });
  await context.relinkResult({
    payload: relinkPayload,
    result: relinkResult,
    givenUrl: "https://xhslink.cn/o/other-session",
    verified: true,
    tabId: 72,
    pageSessionId: "page-session-new"
  });
  const crossSessionWorkflow = await context.getWorkflowState(72, "page-session-old", textOnlyPayload.source.url);
  assert.equal(crossSessionWorkflow.status, "done");
  assert.equal(crossSessionWorkflow.capture, undefined);
  assert.equal(crossSessionWorkflow.progress.title, "概括完成");

  // 截图帖文：只写 givenUrl，不设 givenUrlVerified；清空后回到“原帖已删除”
  const screenshotRelinked = await context.relinkResult({
    payload: screenshotPayload,
    result: { text: "旧截图文本", structured: relinkStructured, historyId: null, evidence: {}, notification: null },
    givenUrl: "https://xhslink.cn/o/shot-relink",
    verified: true
  });
  assert.equal(screenshotRelinked.payload.source.givenUrl, "https://xhslink.cn/o/shot-relink");
  assert.equal("givenUrlVerified" in screenshotRelinked.payload.source, false);
  assert.match(screenshotRelinked.result.text, /xhslink\.cn\/o\/shot-relink/);
  const screenshotCleared = await context.relinkResult({
    payload: screenshotRelinked.payload,
    result: screenshotRelinked.result,
    givenUrl: "",
    verified: false
  });
  assert.match(screenshotCleared.result.text, /原帖已删除，内容据用户上传截图整理/);

  // —— 0.14.4：编辑过的结果补链接只换来源后缀或旧链接，不整段覆盖 ——
  await context.clearHistory();
  const editedBasePayload = {
    ...relinkPayload,
    source: { ...relinkPayload.source, givenUrl: "https://xhslink.cn/o/old-edit" }
  };
  const editedRendered = context.XhsAi.renderSummary(relinkStructured, editedBasePayload);
  const editedNote = "补充：这是用户手工加的说明。";
  const editedText = editedRendered.replace("用户发帖反映测试事件。", `用户发帖反映测试事件。${editedNote}`);
  assert.notEqual(editedText, editedRendered);
  const editedResult = {
    text: editedText,
    renderedText: editedRendered,
    structured: relinkStructured,
    historyId: "hist-edited-relink",
    evidence: { textModel: "test-model" },
    notification: null,
    createdAt: 300
  };
  await context.recordHistory(editedBasePayload, editedResult, "hist-edited-relink");
  const editedRelinked = await context.relinkResult({
    payload: editedBasePayload,
    result: editedResult,
    givenUrl: "https://xhslink.cn/o/new-edit",
    verified: true
  });
  assert.equal(editedRelinked.linkApplied, "replaced");
  assert.match(editedRelinked.result.text, /补充：这是用户手工加的说明。/);
  assert.match(editedRelinked.result.text, /（小红书 https:\/\/xhslink\.cn\/o\/new-edit）$/);
  assert.doesNotMatch(editedRelinked.result.text, /old-edit/);
  assert.equal(
    editedRelinked.result.renderedText,
    context.XhsAi.renderSummary(relinkStructured, editedRelinked.payload)
  );
  assert.notEqual(editedRelinked.result.text, editedRelinked.result.renderedText);
  const editedHistory = (await context.listHistory()).items.find((entry) => entry.id === "hist-edited-relink");
  // 历史仍保存干净的重渲染文本，不写入结果框里的手工编辑
  assert.equal(editedHistory.result.text, editedRelinked.result.renderedText);
  assert.doesNotMatch(editedHistory.result.text, /手工加的说明/);

  // 末尾后缀被删掉、但正文里还能找到旧链接：只替换那一处链接
  const linkOnlyText = `★ 换链接测试\n8月8日，用户发帖反映测试事件。${editedNote}原链接 https://xhslink.cn/o/old-edit`;
  const linkOnlyResult = { ...editedResult, text: linkOnlyText, historyId: "hist-link-only" };
  await context.recordHistory(editedBasePayload, linkOnlyResult, "hist-link-only");
  const linkOnlyRelinked = await context.relinkResult({
    payload: editedBasePayload,
    result: linkOnlyResult,
    givenUrl: "https://xhslink.cn/o/new-link-only",
    verified: true
  });
  assert.equal(linkOnlyRelinked.linkApplied, "replaced");
  assert.match(linkOnlyRelinked.result.text, /new-link-only/);
  assert.doesNotMatch(linkOnlyRelinked.result.text, /old-edit/);
  assert.match(linkOnlyRelinked.result.text, /手工加的说明/);

  // 后缀和旧链接都找不到：保持用户文本不变，但链接照样写回 payload 与历史
  const noLinkText = `★ 换链接测试\n8月8日，用户发帖反映测试事件。${editedNote}末尾链接已删除`;
  const noLinkResult = { ...editedResult, text: noLinkText, historyId: "hist-kept" };
  await context.recordHistory(editedBasePayload, noLinkResult, "hist-kept");
  const kept = await context.relinkResult({
    payload: editedBasePayload,
    result: noLinkResult,
    givenUrl: "https://xhslink.cn/o/new-kept",
    verified: true
  });
  assert.equal(kept.linkApplied, "kept");
  assert.equal(kept.result.text, noLinkText);
  assert.equal(kept.payload.source.givenUrl, "https://xhslink.cn/o/new-kept");
  assert.match(kept.result.renderedText, /new-kept/);
  const keptHistory = (await context.listHistory()).items.find((entry) => entry.id === "hist-kept");
  assert.equal(keptHistory.result.text, kept.result.renderedText);
  assert.doesNotMatch(keptHistory.result.text, /末尾链接已删除/);
  assert.equal(relinkModelCalls, 0);

  // 截图结果编辑过：补链接与清空链接时，来源后缀在两种形态间切换，正文编辑保留
  const shotRendered = context.XhsAi.renderSummary(relinkStructured, screenshotPayload);
  const shotEditedResult = {
    ...editedResult,
    text: shotRendered.replace("用户发帖反映测试事件。", `用户发帖反映测试事件。${editedNote}`),
    renderedText: shotRendered,
    historyId: "hist-shot-edited"
  };
  await context.recordHistory(screenshotPayload, shotEditedResult, "hist-shot-edited");
  const shotLinked = await context.relinkResult({
    payload: screenshotPayload,
    result: shotEditedResult,
    givenUrl: "https://xhslink.cn/o/shot-edited",
    verified: true
  });
  assert.equal(shotLinked.linkApplied, "replaced");
  assert.match(shotLinked.result.text, /手工加的说明/);
  assert.match(shotLinked.result.text, /（小红书 https:\/\/xhslink\.cn\/o\/shot-edited）$/);
  assert.doesNotMatch(shotLinked.result.text, /原帖已删除/);
  const shotClearedEdited = await context.relinkResult({
    payload: shotLinked.payload,
    result: shotLinked.result,
    givenUrl: "",
    verified: false
  });
  assert.equal(shotClearedEdited.linkApplied, "replaced");
  assert.match(shotClearedEdited.result.text, /手工加的说明/);
  assert.match(shotClearedEdited.result.text, /（原帖已删除，内容据用户上传截图整理）$/);

  // —— 清单条目补链接：网页条目写 givenUrl，截图条目沿用 URL 合法性校验 ——
  await context.clearMergeBasket();
  await context.addToMergeBasket(textOnlyPayload);
  await context.addToMergeBasket(screenshotPayload);
  const linkedBasket = await context.setMergeItemLink({
    id: `note:${textOnlyPayload.source.noteId}`,
    givenUrl: "https://xhslink.cn/o/basket-note",
    verified: false
  });
  assert.equal(linkedBasket.ok, true);
  assert.equal(linkedBasket.basket[0].link, "https://xhslink.cn/o/basket-note");
  assert.equal(linkedBasket.basket[0].linkVerified, false);
  const linkedShotBasket = await context.setMergeItemLink({
    id: "shot:shot-test-1",
    givenUrl: "https://xhslink.cn/o/basket-shot",
    verified: true
  });
  assert.equal(linkedShotBasket.basket[1].link, "https://xhslink.cn/o/basket-shot");
  assert.equal(linkedShotBasket.basket[1].linkVerified, null);
  const storedShotPayload = (await context.getMergeBasket()).find((item) => item.id === "shot:shot-test-1").payload;
  assert.equal(storedShotPayload.source.givenUrl, "https://xhslink.cn/o/basket-shot");
  assert.equal("givenUrlVerified" in storedShotPayload.source, false);
  await assert.rejects(
    context.setMergeItemLink({ id: "shot:shot-test-1", givenUrl: "https://example.com/not-xhs", verified: false }),
    /小红书帖文地址/
  );
  await context.setMergeItemLink({ id: "shot:shot-test-1", givenUrl: "", verified: false });
  assert.equal((await context.getMergeBasket()).find((item) => item.id === "shot:shot-test-1").payload.source.givenUrl, undefined);

  // —— 合并结果原地重渲染：条目集合未变才更新，且不调用模型 ——
  const mergeHistoryId = "hist-merge-rerender";
  const mergeResult = {
    text: "旧合并文本",
    structured: {
      headline: "网传某校学生婚姻选择言论引争议",
      eventSummary: "账号“@溜溜球”发帖询问某校“闪婚姐”是怎么回事。",
      opinionPoints: ["部分网民好奇事件全貌"]
    },
    itemIds: [`note:${textOnlyPayload.source.noteId}`, "shot:shot-test-1"],
    historyId: mergeHistoryId,
    postCount: 2,
    evidence: { postCount: 2, textModel: "test-model" },
    notification: null,
    createdAt: 200
  };
  await context.recordMergedHistory([textOnlyPayload, screenshotPayload], mergeResult, mergeHistoryId);
  let rerenderModelCalls = 0;
  context.fetch = async () => {
    rerenderModelCalls += 1;
    throw new Error("合并结果重渲染不应调用模型");
  };
  const rerendered = await context.rerenderMergeResult({ result: mergeResult });
  assert.equal(rerendered.ok, true);
  assert.equal(rerenderModelCalls, 0);
  assert.match(rerendered.result.text, /basket-note/);
  assert.doesNotMatch(rerendered.result.text, /basket-shot/);
  const rerenderHistory = (await context.listHistory()).items.find((entry) => entry.id === mergeHistoryId);
  assert.equal(rerenderHistory.result.text, rerendered.result.text);

  const unchangedMerge = await context.rerenderMergeResult({
    result: { ...mergeResult, itemIds: [`note:${textOnlyPayload.source.noteId}`] }
  });
  assert.equal(unchangedMerge.ok, true);
  assert.equal(unchangedMerge.unchanged, true);
  assert.equal(unchangedMerge.result, undefined);

  // —— 0.14.4：编辑过的合并结果改清单链接，只替换来源后缀，正文编辑保留 ——
  const editedMergeBasket = await context.getMergeBasket();
  const editedMergePayloads = editedMergeBasket.map((item) => item.payload);
  const editedMergeRendered = context.XhsAi.renderMergedSummary(
    mergeResult.structured,
    context.XhsAi.sortPayloadsChronologically(editedMergePayloads)
  );
  const mergeEditedNote = "补充：合并结果被手工编辑。";
  const mergeEditedText = editedMergeRendered.replace(
    "账号“@溜溜球”发帖询问某校“闪婚姐”是怎么回事。",
    `账号“@溜溜球”发帖询问某校“闪婚姐”是怎么回事。${mergeEditedNote}`
  );
  assert.notEqual(mergeEditedText, editedMergeRendered);
  const editedMergeHistoryId = "hist-merge-edited";
  const editedMergeResult = {
    ...mergeResult,
    text: mergeEditedText,
    renderedText: editedMergeRendered,
    historyId: editedMergeHistoryId
  };
  await context.recordMergedHistory(editedMergePayloads, editedMergeResult, editedMergeHistoryId);
  const mergeLinkChange = await context.setMergeItemLink({
    id: `note:${textOnlyPayload.source.noteId}`,
    givenUrl: "https://xhslink.cn/o/merge-edited-new",
    verified: true
  });
  assert.ok(mergeLinkChange.linkChange);
  assert.match(mergeLinkChange.linkChange.previousSuffix, /basket-note/);
  assert.match(mergeLinkChange.linkChange.nextSuffix, /merge-edited-new/);
  const editedMergeRerendered = await context.rerenderMergeResult({
    result: editedMergeResult,
    linkChange: mergeLinkChange.linkChange
  });
  assert.equal(editedMergeRerendered.linkApplied, "replaced");
  assert.match(editedMergeRerendered.result.text, /合并结果被手工编辑/);
  assert.match(editedMergeRerendered.result.text, /merge-edited-new/);
  assert.doesNotMatch(editedMergeRerendered.result.text, /basket-note/);
  const freshMergeOrdered = context.XhsAi.sortPayloadsChronologically(
    (await context.getMergeBasket()).map((item) => item.payload)
  );
  assert.equal(
    editedMergeRerendered.result.renderedText,
    context.XhsAi.renderMergedSummary(mergeResult.structured, freshMergeOrdered)
  );
  assert.notEqual(editedMergeRerendered.result.text, editedMergeRerendered.result.renderedText);
  const editedMergeHistory = (await context.listHistory()).items.find((entry) => entry.id === editedMergeHistoryId);
  assert.equal(editedMergeHistory.result.text, editedMergeRerendered.result.renderedText);
  assert.doesNotMatch(editedMergeHistory.result.text, /合并结果被手工编辑/);

  // 合并正文里的来源后缀被整个删掉：保持用户文本，提示面板手动改
  const keptMergeText = editedMergeRerendered.result.renderedText.replace(/（小红书[^）]*）$/, "");
  assert.doesNotMatch(keptMergeText, /merge-edited-new/);
  const keptMergeResult = {
    ...editedMergeRerendered.result,
    text: keptMergeText,
    historyId: "hist-merge-kept"
  };
  await context.recordMergedHistory(editedMergePayloads, keptMergeResult, "hist-merge-kept");
  const secondMergeChange = await context.setMergeItemLink({
    id: `note:${textOnlyPayload.source.noteId}`,
    givenUrl: "https://xhslink.cn/o/merge-kept-new",
    verified: false
  });
  const keptMergeRerender = await context.rerenderMergeResult({
    result: keptMergeResult,
    linkChange: secondMergeChange.linkChange
  });
  assert.equal(keptMergeRerender.linkApplied, "kept");
  assert.equal(keptMergeRerender.result.text, keptMergeText);
  assert.match(keptMergeRerender.result.renderedText, /merge-kept-new/);
  assert.equal(rerenderModelCalls, 0);

  // —— 手动发送到飞书：配置状态与保留换行的发送 ——
  const manualConfig = { ...context.XhsAi.DEFAULT_CONFIG, rememberApiKeys: true, feishu: { mode: "webhook", appId: "", recipientId: "" } };
  await context.saveAiSettings(manualConfig, { textApiKey: "test-deepseek-key", visionApiKey: "", feishuWebhookUrl: "" });
  const unconfiguredFeishu = await context.getFeishuStatus();
  assert.equal(unconfiguredFeishu.configured, false);
  await assert.rejects(context.sendManualFeishu({ text: "测试" }), /尚未配置飞书/);

  await context.saveAiSettings(manualConfig, {
    textApiKey: "test-deepseek-key",
    visionApiKey: "",
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/manual-test"
  });
  const configuredFeishu = await context.getFeishuStatus();
  assert.equal(configuredFeishu.configured, true);

  let manualFeishuBody = null;
  context.fetch = async (url, options) => {
    manualFeishuBody = { url, body: JSON.parse(options.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, msg: "success" }) };
  };
  const editedSummary = "用户编辑后的概括\n第二行内容（含换行）";
  const manualSent = await context.sendManualFeishu({ text: editedSummary });
  assert.equal(manualSent.ok, true);
  assert.equal(manualSent.channel, "webhook");
  assert.equal(manualFeishuBody.url, "https://open.feishu.cn/open-apis/bot/v2/hook/manual-test");
  assert.equal(manualFeishuBody.body.msg_type, "text");
  assert.equal(manualFeishuBody.body.content.text, editedSummary);
  await assert.rejects(context.sendManualFeishu({ text: "   " }), /没有可发送的内容/);

  // —— 0.16.0：生成期间补入链接时延迟推送，链接归位后用最终文本只发一条 ——
  const notifyConfig = { ...context.XhsAi.DEFAULT_CONFIG, rememberApiKeys: true, feishu: { mode: "webhook", appId: "", recipientId: "" } };
  await context.saveAiSettings(notifyConfig, {
    textApiKey: "test-deepseek-key",
    visionApiKey: "",
    feishuWebhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/notify-test"
  });
  const feishuRequests = [];
  context.fetch = async (url, options) => {
    if (url.startsWith("https://open.feishu.cn/")) {
      feishuRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, msg: "success" }) };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              headline: "延迟推送测试",
              event_summary: "小红书用户发帖反映延迟推送测试事件。",
              opinion_points: ["部分网民关注事件进展"]
            })
          }
        }]
      })
    };
  };
  const queriesSeen = () => runtimeMessages.filter((message) => message.type === "XHS_AI_QUERY_PENDING_LINK").length;

  panelPendingLinkReply = { pending: true };
  const queriesBeforeDefer = queriesSeen();
  const deferPayload = {
    ...textOnlyPayload,
    source: { ...textOnlyPayload.source, pageSessionId: "page-session-defer", givenUrl: "https://xhslink.cn/o/old-long" }
  };
  const pageDeferred = await context.summarizePagePayload({
    payload: deferPayload,
    force: true,
    pageSessionId: "page-session-defer"
  }, { tab: { id: 60 }, url: textOnlyPayload.source.url });
  assert.equal(pageDeferred.result.notification.status, "deferred");
  assert.equal(feishuRequests.length, 0, "deferred 时不应请求飞书");
  assert.equal(queriesSeen(), queriesBeforeDefer + 1, "带飞书配置时应查询一次面板待补链接");
  const deferQuery = runtimeMessages.filter((message) => message.type === "XHS_AI_QUERY_PENDING_LINK")[queriesBeforeDefer];
  assert.equal(deferQuery.kind, "page");
  assert.equal(deferQuery.tabId, 60);
  assert.equal(deferQuery.pageSessionId, "page-session-defer");
  assert.equal(deferQuery.givenUrl, "https://xhslink.cn/o/old-long");
  const deferredWorkflow = await context.getWorkflowState(60, "page-session-defer", textOnlyPayload.source.url);
  assert.equal(deferredWorkflow.status, "done");
  assert.equal(deferredWorkflow.result.notification.status, "deferred");
  assert.match(deferredWorkflow.progress.detail, /链接更新后会自动推送到飞书/);
  const deferredHistory = (await context.listHistory()).items.find((entry) => entry.id === pageDeferred.result.historyId);
  assert.equal(deferredHistory.result.notification.status, "deferred");

  // v0.22.0 自动化入口：agent-api 标记为「本次不推送」的页签，概括照常、不查询面板、不请求飞书
  assert.equal(typeof context.SHUYE_AGENT_API?.captureTab, "function", "后台应暴露自动化入口");
  const realAgentApi = context.SHUYE_AGENT_API;
  context.SHUYE_AGENT_API = { isQuiet: (tabId) => tabId === 61 };
  const queriesBeforeQuiet = queriesSeen();
  const quietResult = await context.summarizePagePayload({
    payload: deferPayload,
    force: true,
    pageSessionId: "page-session-quiet"
  }, { tab: { id: 61 }, url: textOnlyPayload.source.url });
  assert.equal(quietResult.ok, true);
  assert.equal(quietResult.result.notification, null, "自动化静默采集不应推送飞书");
  assert.equal(feishuRequests.length, 0, "自动化静默采集不应请求飞书");
  assert.equal(queriesSeen(), queriesBeforeQuiet, "跳过推送时不必查询面板待补链接");
  context.SHUYE_AGENT_API = realAgentApi;

  // 补链接本身仍不推送：结果保持 deferred，只是文本换成短链
  const relinkedDeferred = await context.relinkResult({
    payload: deferPayload,
    result: pageDeferred.result,
    givenUrl: "https://xhslink.cn/o/deferred-short",
    verified: true,
    tabId: 60,
    pageSessionId: "page-session-defer"
  });
  assert.equal(relinkedDeferred.result.notification.status, "deferred");
  assert.match(relinkedDeferred.result.text, /deferred-short/);
  assert.equal(feishuRequests.length, 0, "补链接不应触发飞书请求");

  // 面板用最终文本调 XHS_AI_NOTIFY_FEISHU_RESULT：发送一次，历史与工作流都记录 sentText
  const finalText = relinkedDeferred.result.text;
  const broadcastsBeforeNotify = runtimeMessages.filter((message) => message.type === "XHS_AI_WORKFLOW_STATE").length;
  const notified = await context.notifyFeishuResult({
    text: ` ${finalText} `,
    historyId: pageDeferred.result.historyId,
    tabId: 60,
    pageSessionId: "page-session-defer",
    kind: "single"
  });
  assert.equal(notified.ok, true);
  assert.equal(notified.notification.status, "sent");
  assert.equal(notified.notification.channel, "webhook");
  assert.equal(notified.notification.sentText, finalText.trim());
  assert.equal(feishuRequests.length, 1);
  assert.equal(feishuRequests[0].body.content.text, finalText.trim());
  assert.equal(
    runtimeMessages.filter((message) => message.type === "XHS_AI_WORKFLOW_STATE").length,
    broadcastsBeforeNotify,
    "延迟推送更新工作流快照时不应广播，避免覆盖面板编辑"
  );
  const notifiedWorkflow = await context.getWorkflowState(60, "page-session-defer", textOnlyPayload.source.url);
  assert.equal(notifiedWorkflow.result.notification.status, "sent");
  assert.equal(notifiedWorkflow.result.notification.sentText, finalText.trim());
  assert.equal(notifiedWorkflow.result.text, finalText);
  const notifiedHistory = (await context.listHistory()).items.find((entry) => entry.id === pageDeferred.result.historyId);
  assert.equal(notifiedHistory.result.notification.status, "sent");
  assert.equal(notifiedHistory.result.notification.sentText, finalText.trim());

  // 没有待补链接：照旧立即推送，sentText 就是实际发送文本
  panelPendingLinkReply = { pending: false };
  const immediatePayload = {
    ...textOnlyPayload,
    source: { ...textOnlyPayload.source, givenUrl: "https://xhslink.cn/o/immediate-short" }
  };
  const immediate = await context.summarizePayload(immediatePayload, true, () => {}, null, {
    shouldDeferNotify: () => context.panelHasPendingLink({
      kind: "page",
      tabId: 61,
      pageSessionId: "page-session-immediate",
      givenUrl: immediatePayload.source.givenUrl
    })
  });
  assert.equal(immediate.result.notification.status, "sent");
  assert.equal(immediate.result.notification.sentText, immediate.result.text.trim());
  assert.equal(feishuRequests.length, 2);
  assert.equal(feishuRequests[1].body.content.text, immediate.result.text);

  // 面板没响应（没打开）：按没有待补链接处理，照旧立即推送
  panelPendingLinkReply = null;
  const noPanel = await context.summarizePayload(
    { ...textOnlyPayload, source: { ...textOnlyPayload.source, givenUrl: "https://xhslink.cn/o/no-panel" } },
    true,
    () => {},
    null,
    { shouldDeferNotify: () => context.panelHasPendingLink({ kind: "page", tabId: 62, pageSessionId: "page-session-none" }) }
  );
  assert.equal(noPanel.result.notification.status, "sent");
  assert.equal(feishuRequests.length, 3);

  // 截图单条（XHS_AI_SUMMARIZE）不查询、立即推送
  panelPendingLinkReply = { pending: true };
  const queriesBeforeShot = queriesSeen();
  const shotImmediate = await context.summarizePayload(
    { ...screenshotPayload, source: { ...screenshotPayload.source, screenshotId: "shot-notify" } },
    true
  );
  assert.equal(shotImmediate.result.notification.status, "sent");
  assert.equal(queriesSeen(), queriesBeforeShot, "截图单条不应查询面板待补链接");
  assert.equal(feishuRequests.length, 4);

  // 截图帖文即使走页签管线（重新生成截图结果）也不延迟推送
  const queriesBeforeShotPage = queriesSeen();
  const feishuBeforeShotPage = feishuRequests.length;
  const shotViaPage = await context.summarizePagePayload({
    payload: context.XhsAi.buildScreenshotPayload({
      author: "截图作者",
      publishedDisplay: "3天前",
      title: "截图帖",
      contentText: "正文",
      hashtags: [],
      visibleComments: [],
      uncertainties: [],
      imageCount: 1
    }, { sourceUrl: textOnlyPayload.source.url, screenshotId: "shot-page" }),
    force: true,
    pageSessionId: "page-session-shot"
  }, { tab: { id: 63 }, url: textOnlyPayload.source.url });
  assert.equal(shotViaPage.result.notification.status, "sent");
  assert.equal(queriesSeen(), queriesBeforeShotPage, "截图帖文不应查询待补链接");
  assert.equal(feishuRequests.length, feishuBeforeShotPage + 1);

  // 延迟推送失败：返回 failed，不抛成任务失败，历史也记录失败状态
  context.fetch = async (url) => {
    if (url.startsWith("https://open.feishu.cn/")) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ code: 19001, msg: "invalid webhook" }) };
    }
    throw new Error("unexpected fetch");
  };
  const failedNotify = await context.notifyFeishuResult({
    text: "失败推送测试",
    historyId: pageDeferred.result.historyId,
    tabId: 60,
    pageSessionId: "page-session-defer"
  });
  assert.equal(failedNotify.ok, true);
  assert.equal(failedNotify.notification.status, "failed");
  assert.match(failedNotify.notification.error, /invalid webhook/);
  const failedHistory = (await context.listHistory()).items.find((entry) => entry.id === pageDeferred.result.historyId);
  assert.equal(failedHistory.result.notification.status, "failed");
  await assert.rejects(context.notifyFeishuResult({ text: "   " }), /没有可推送的概括内容/);
  await assert.rejects(context.notifyFeishuResult({ text: "x".repeat(20001) }), /20000/);

  // —— 合并：运行中改条目链接 → 查询到 pending，deferred；notify 后一条消息、历史更新 ——
  context.fetch = async (url, options) => {
    if (url.startsWith("https://open.feishu.cn/")) {
      feishuRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, msg: "success" }) };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              headline: "合并延迟推送测试",
              event_summary: "两条帖文合并后延迟推送。",
              opinion_points: []
            })
          }
        }]
      })
    };
  };
  panelPendingLinkReply = { pending: true };
  const queriesBeforeMerge = queriesSeen();
  const feishuBeforeMerge = feishuRequests.length;
  const mergedDeferred = await context.summarizeMergeBasket({ force: true });
  assert.equal(mergedDeferred.result.notification.status, "deferred");
  assert.equal(feishuRequests.length, feishuBeforeMerge, "合并 deferred 时不应请求飞书");
  assert.equal(queriesSeen(), queriesBeforeMerge + 1);
  const mergeQuery = runtimeMessages.filter((message) => message.type === "XHS_AI_QUERY_PENDING_LINK")[queriesBeforeMerge];
  assert.equal(mergeQuery.kind, "merge");
  const mergeNotified = await context.notifyFeishuResult({
    text: mergedDeferred.result.text,
    historyId: mergedDeferred.result.historyId,
    kind: "merge"
  });
  assert.equal(mergeNotified.notification.status, "sent");
  assert.equal(mergeNotified.notification.sentText, mergedDeferred.result.text);
  assert.equal(feishuRequests.length, feishuBeforeMerge + 1);
  const mergedHistory = (await context.listHistory()).items.find((entry) => entry.id === mergedDeferred.result.historyId);
  assert.equal(mergedHistory.result.notification.status, "sent");
  assert.equal(mergedHistory.result.notification.sentText, mergedDeferred.result.text);

  // —— 手动发送带 historyId：发送成功后写回历史 notification.sentText ——
  context.fetch = async (url, options) => {
    if (url.startsWith("https://open.feishu.cn/")) {
      feishuRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, msg: "success" }) };
    }
    throw new Error("unexpected fetch");
  };
  const manualCtxText = "★ 手动发送测试\n第二行内容";
  const manualCtxResult = {
    text: manualCtxText,
    renderedText: manualCtxText,
    structured: relinkStructured,
    historyId: "hist-manual-ctx",
    notification: null,
    createdAt: 500
  };
  await context.recordHistory(
    { ...textOnlyPayload, source: { ...textOnlyPayload.source, givenUrl: "https://xhslink.cn/o/manual-ctx" } },
    manualCtxResult,
    "hist-manual-ctx"
  );
  const manualCtxSent = await context.sendManualFeishu({
    text: manualCtxText,
    historyId: "hist-manual-ctx",
    kind: "single"
  });
  assert.equal(manualCtxSent.ok, true);
  assert.equal(manualCtxSent.notification.status, "sent");
  assert.equal(manualCtxSent.notification.sentText, manualCtxText);
  const manualCtxHistory = (await context.listHistory()).items.find((entry) => entry.id === "hist-manual-ctx");
  assert.equal(manualCtxHistory.result.notification.sentText, manualCtxText);

  // —— v0.24.0 停止任务：任务条点停止后中断正在进行的模型请求，不写历史、不推送 ——
  const fetchBeforeCancel = context.fetch;
  let markCancelFetchStarted;
  const cancelFetchStarted = new Promise((resolve) => { markCancelFetchStarted = resolve; });
  const cancelFetchUrls = [];
  context.fetch = (url, options) => new Promise((resolve, reject) => {
    cancelFetchUrls.push(String(url));
    markCancelFetchStarted();
    options?.signal?.addEventListener("abort", () => {
      const error = new Error("The operation was aborted.");
      error.name = "AbortError";
      reject(error);
    });
  });
  const historyCountBeforeCancel = (await context.listHistory()).items.length;
  const cancelling = context.withCancellable(
    "shot:single",
    (signal) => context.summarizePayload(textOnlyPayload, true, () => {}, null, { signal })
  ).catch((error) => error);
  await cancelFetchStarted;
  assert.equal(context.cancelTask({ key: "shot:other" }).cancelled, 0, "别的任务键不受影响");
  assert.equal(context.cancelTask({ key: "shot:single" }).cancelled, 1);
  const cancelError = await cancelling;
  assert.ok(cancelError instanceof Error || cancelError?.message);
  assert.equal(cancelError.cancelled, true);
  assert.equal(cancelError.message, "任务已停止。");
  assert.equal((await context.listHistory()).items.length, historyCountBeforeCancel, "停止的任务不应写历史");
  assert.equal(cancelFetchUrls.length, 1, "停止后不应再发模型请求或推送飞书");
  assert.equal(context.cancelTask({ key: "shot:single" }).cancelled, 0, "收尾后任务键应已注销");
  // 已经停止的信号：不再发请求
  const preAborted = new AbortController();
  preAborted.abort();
  const preAbortedError = await context.summarizePayload(textOnlyPayload, true, () => {}, null, { signal: preAborted.signal })
    .catch((error) => error);
  assert.equal(preAbortedError.cancelled, true);
  assert.equal(cancelFetchUrls.length, 1);
  context.fetch = fetchBeforeCancel;

  // 内容脚本上报的停止记为 cancelled，不记成失败
  const cancelledWorkflow = await context.recordWorkflowFailure({
    pageSessionId: "session-cancelled",
    pageUrl: "https://www.xiaohongshu.com/explore/6a76029300000000250070c1",
    error: "任务已停止。",
    cancelled: true
  }, { tab: { id: 913, title: "停止测试" }, url: "https://www.xiaohongshu.com/explore/6a76029300000000250070c1" });
  assert.equal(cancelledWorkflow.status, "cancelled");
  assert.equal(cancelledWorkflow.progress.title, "已停止");
  assert.equal(cancelledWorkflow.result, null);

  process.stdout.write("service-worker and AI pipeline smoke tests passed\n");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
