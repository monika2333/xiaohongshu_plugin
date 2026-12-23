(() => {
  if (globalThis.__XHS_NOTE_EXPORTER_INSTALLED__) return;
  globalThis.__XHS_NOTE_EXPORTER_INSTALLED__ = true;
  const { cleanText, httpsMediaUrl } = globalThis.XhsCaptureCommon;
  const PAGE_SESSION_ID = globalThis.XhsCaptureCommon.ensurePageSessionId("__XHS_NOTE_EXPORTER_PAGE_SESSION_ID__");

  // 消息协议、进度上报与工作流尾部在 capture-common.js，本文件只保留小红书差异逻辑。
  const { sendProgress, startMessageListener } = globalThis.XhsCaptureCommon.createCaptureWorkflow({
    pageSessionId: PAGE_SESSION_ID,
    getNoteId,
    getNoteTitle,
    getDetailReady: () => Boolean(getDetailRoot()),
    runCapture
  });

  const DEFAULT_LIMIT = 50;
  const MAX_SCROLL_ROUNDS = 80;
  const SCROLL_WAIT_MS = 650;

  // 链接概括会在新页签刚落地、详情刚渲染时就开始采集，此时互动条与评论区可能
  // 还没挂载、评论接口还没返回。以下上限控制「等待页面就绪」的容忍度，避免把
  // “还没加载出来”当成“没有”。测试可通过 __XHS_CAPTURE_TIMING__ 缩短。
  function resolveTiming(overrides) {
    const pick = (value, fallback) => {
      const number = Number(value);
      return Number.isFinite(number) && number >= 0 ? number : fallback;
    };
    return {
      readyPollMs: pick(overrides?.readyPollMs, 300),
      interactionReadyWaitMs: pick(overrides?.interactionReadyWaitMs, 6000),
      commentAreaWaitMs: pick(overrides?.commentAreaWaitMs, 10000),
      scrollWaitMs: pick(overrides?.scrollWaitMs, SCROLL_WAIT_MS)
    };
  }
  const TIMING = resolveTiming(globalThis.__XHS_CAPTURE_TIMING__);

  // 视频帖证据：自动字幕 + 按时长比例截帧。截帧位置避开片头片尾，长边压到 720px。
  const STATE_REQUEST_TIMEOUT_MS = 1500;
  const VIDEO_TRANSCRIPT_LIMIT = 6000;
  const VIDEO_FRAME_POSITIONS = [0.08, 0.24, 0.4, 0.56, 0.72, 0.88];
  const VIDEO_FRAME_MAX_EDGE = 720;
  const VIDEO_FRAME_QUALITY = 0.62;
  const VIDEO_LOAD_TIMEOUT_MS = 15000;
  const VIDEO_SEEK_TIMEOUT_MS = 6000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function textOf(root, selector) {
    return cleanText(root?.querySelector(selector)?.innerText || root?.querySelector(selector)?.textContent);
  }

  function normalizeCount(raw) {
    const value = cleanText(raw).replace(/,/g, "");
    if (!value || value === "赞" || value === "回复") return null;

    const match = value.match(/([\d.]+)\s*(万|千)?/);
    if (!match) return null;
    const number = Number.parseFloat(match[1]);
    if (!Number.isFinite(number)) return null;
    if (match[2] === "万") return Math.round(number * 10000);
    if (match[2] === "千") return Math.round(number * 1000);
    return Math.round(number);
  }

  function getNoteId() {
    // /explore/ 是桌面端帖文页；/discovery/item/ 是分享短链的落地路径
    return location.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i)?.[1] || null;
  }

  // 采集开始时标题节点已可用；读不到时退回页签标题（小红书帖文页形如“标题 - 小红书”）。
  function getNoteTitle() {
    const node = document.querySelector("#detail-title");
    return cleanText(node?.innerText || node?.textContent) ||
      String(document.title || "").replace(/\s*-\s*小红书\s*$/, "");
  }

  // ---- 视频帖：读取页面主世界的 __INITIAL_STATE__，拿到视频流与自动字幕地址 ----

  function requestNoteDetail(noteId) {
    if (!noteId || typeof window?.addEventListener !== "function") return Promise.resolve(null);
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      let settled = false;
      const finish = (note) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener("XHS_AI_STATE_RESPONSE", onResponse);
        resolve(note || null);
      };
      const timer = setTimeout(() => finish(null), STATE_REQUEST_TIMEOUT_MS);
      const onResponse = (event) => {
        if (event?.detail?.requestId !== requestId) return;
        finish(event.detail?.note || null);
      };
      window.addEventListener("XHS_AI_STATE_RESPONSE", onResponse);
      try {
        window.dispatchEvent(new CustomEvent("XHS_AI_STATE_REQUEST", { detail: { requestId, noteId } }));
      } catch {
        finish(null);
      }
    });
  }

  // 桥接脚本缺失时（注入失败或旧版浏览器）退回解析 SSR 内联脚本。
  function parseInitialStateFromScript() {
    const scripts = Array.from(document.querySelectorAll("script:not([src])"));
    const marker = "window.__INITIAL_STATE__=";
    for (const script of scripts) {
      const text = script.textContent || "";
      const start = text.indexOf(marker);
      if (start < 0) continue;
      try {
        return JSON.parse(text.slice(start + marker.length));
      } catch {
        return null;
      }
    }
    return null;
  }

  async function requestNoteDetailWithFallback(noteId) {
    const bridged = await requestNoteDetail(noteId);
    if (bridged) return bridged;
    try {
      const state = parseInitialStateFromScript();
      const map = state?.note?.noteDetailMap || {};
      const entry = map[noteId] ||
        Object.values(map).find((item) => item?.note?.noteId === noteId) ||
        null;
      return entry?.note ? JSON.parse(JSON.stringify(entry.note)) : null;
    } catch {
      return null;
    }
  }

  function pickStreamUrl(entry) {
    return httpsMediaUrl(
      entry?.masterUrl || entry?.master_url ||
      (Array.isArray(entry?.backupUrls) ? entry.backupUrls[0] : null) ||
      (Array.isArray(entry?.backup_urls) ? entry.backup_urls[0] : null)
    );
  }

  // 页面状态的数据形态会随登录态或版本变化（stream 的键名在 h264 与 EF4 等
  // 编码名之间切换，字幕可能整体缺失），因此先按已知路径读取，再用受限深扫兜底。
  function scanVideoSubtree(video) {
    const mp4Urls = [];
    const srtUrls = [];
    const visit = (value, path, depth) => {
      if (value == null || depth > 8) return;
      if (typeof value === "object") {
        for (const key of Object.keys(value)) visit(value[key], `${path}.${key}`, depth + 1);
        return;
      }
      if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return;
      if (/\.mp4(\?|$)/i.test(value)) mp4Urls.push({ url: value, path });
      else if (/\.srt(\?|$)/i.test(value)) srtUrls.push({ url: value, path });
    };
    visit(video, "video", 0);
    return { mp4Urls, srtUrls };
  }

  function buildVideoInfo(noteDetail) {
    if (!noteDetail || noteDetail.type !== "video") return null;
    const video = noteDetail.video || {};

    const streamMap = video.media?.stream || {};
    const knownEntries = [];
    for (const value of Object.values(streamMap)) {
      if (Array.isArray(value)) knownEntries.push(...value.filter((item) => item && typeof item === "object"));
    }
    const h264Entries = Array.isArray(streamMap.h264) ? streamMap.h264 : [];
    const preferredKnown =
      h264Entries.find((item) => item?.masterUrl || item?.master_url) ||
      h264Entries[0] ||
      knownEntries.find((item) => item?.masterUrl || item?.master_url) ||
      knownEntries[0] ||
      null;

    const { mp4Urls, srtUrls } = scanVideoSubtree(video);
    const streamUrl = pickStreamUrl(preferredKnown) ||
      httpsMediaUrl(mp4Urls.find((item) => !/backup/i.test(item.path))?.url || mp4Urls[0]?.url);
    const subtitleUrl = httpsMediaUrl(
      srtUrls.find((item) => /zh/i.test(item.path))?.url || srtUrls[0]?.url
    );
    if (!streamUrl && !subtitleUrl) return null;

    const durationSource = preferredKnown || null;
    const streamDurationMs = Number(durationSource?.duration) || null;
    const mediaV2Video = video.mediaV2?.video || {};
    const v2DurationSec = Number(mediaV2Video.duration) || null;
    return {
      streamUrl,
      subtitleUrl,
      // stream.duration 是毫秒，mediaV2.video.duration 是取整后的秒
      durationMs: streamDurationMs || (v2DurationSec ? v2DurationSec * 1000 : null),
      width: Number(durationSource?.width) || Number(mediaV2Video.width) || null,
      height: Number(durationSource?.height) || Number(mediaV2Video.height) || null
    };
  }

  function parseSrtTranscript(text) {
    const cues = [];
    for (const block of String(text || "").replace(/\r/g, "").split(/\n{2,}/)) {
      const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
      const timeIndex = lines.findIndex((line) => line.includes("-->"));
      if (timeIndex < 0) continue;
      const content = lines.slice(timeIndex + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      if (content && cues[cues.length - 1] !== content) cues.push(content);
    }
    return cues;
  }

  async function fetchVideoTranscript(subtitleUrl) {
    if (!subtitleUrl) return null;
    const response = await fetch(subtitleUrl, { credentials: "omit" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const transcript = parseSrtTranscript(await response.text()).join(" ");
    return transcript ? transcript.slice(0, VIDEO_TRANSCRIPT_LIMIT) : null;
  }

  function drawVideoFrame(video) {
    const scale = Math.min(1, VIDEO_FRAME_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL("image/jpeg", VIDEO_FRAME_QUALITY),
      width: canvas.width,
      height: canvas.height
    };
  }

  function captureFrameAt(video, timeSec) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener("seeked", onSeeked);
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), VIDEO_SEEK_TIMEOUT_MS);
      const onSeeked = () => {
        try {
          const frame = drawVideoFrame(video);
          finish({ ...frame, timestampSec: Math.round(timeSec), source: "video_frame" });
        } catch {
          finish(null);
        }
      };
      video.addEventListener("seeked", onSeeked);
      video.currentTime = Math.min(Math.max(timeSec, 0), Math.max(0, (video.duration || timeSec) - 0.1));
    });
  }

  // 用独立的隐藏 video 元素截帧，不干扰用户正在观看的播放器；
  // crossOrigin="anonymous" 保证画布可导出，加载失败时降级为当前播放器画面。
  async function captureVideoFrames(streamUrl, durationMs) {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    video.setAttribute("playsinline", "");
    video.style.position = "fixed";
    video.style.left = "-9999px";
    video.style.top = "0";
    video.style.width = "2px";
    video.style.height = "2px";
    document.body.appendChild(video);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("加载超时")), VIDEO_LOAD_TIMEOUT_MS);
        video.addEventListener("loadedmetadata", () => { clearTimeout(timer); resolve(); }, { once: true });
        video.addEventListener("error", () => { clearTimeout(timer); reject(new Error("视频流无法加载")); }, { once: true });
        video.src = streamUrl;
      });
      const duration = Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : (Number(durationMs) || 0) / 1000;
      if (!duration) return [];
      const frames = [];
      for (const fraction of VIDEO_FRAME_POSITIONS) {
        const frame = await captureFrameAt(video, duration * fraction);
        if (frame) frames.push(frame);
      }
      return frames;
    } finally {
      video.remove();
    }
  }

  function captureLivePlayerFrame(root) {
    const live = root.querySelector("video");
    if (!live || live.readyState < 2 || !live.videoWidth) return null;
    try {
      return {
        ...drawVideoFrame(live),
        timestampSec: Math.round(live.currentTime || 0),
        source: "video_frame"
      };
    } catch {
      return null;
    }
  }

  async function loadVideoEvidence(root, videoInfo, onDetail) {
    const evidence = {
      durationMs: videoInfo.durationMs || null,
      width: videoInfo.width || null,
      height: videoInfo.height || null,
      transcript: null,
      transcriptSource: null,
      frames: [],
      warnings: []
    };

    if (videoInfo.subtitleUrl) {
      evidence.transcriptSource = "auto_subtitle";
      try {
        evidence.transcript = await fetchVideoTranscript(videoInfo.subtitleUrl);
        onDetail?.(evidence.transcript ? "已读取视频自动字幕" : "该视频的自动字幕为空");
      } catch (error) {
        evidence.warnings.push(`视频自动字幕读取失败（${error?.message || "未知错误"}），口播内容缺失。`);
      }
    } else {
      evidence.warnings.push("该视频没有平台自动字幕，口播内容无法读取。");
    }

    if (videoInfo.streamUrl) {
      try {
        evidence.frames = await captureVideoFrames(videoInfo.streamUrl, videoInfo.durationMs);
        onDetail?.(evidence.frames.length ? `已截取 ${evidence.frames.length} 帧视频画面` : "未能截取视频画面");
      } catch (error) {
        evidence.warnings.push(`视频画面截取失败（${error?.message || "未知错误"}）。`);
        const liveFrame = captureLivePlayerFrame(root);
        if (liveFrame) evidence.frames.push(liveFrame);
      }
    }

    return evidence;
  }

  function buildVideoEvidence(root, noteId, onDetail) {
    if (!noteId) return Promise.resolve(null);
    return requestNoteDetailWithFallback(noteId)
      .then((noteDetail) => {
        const videoInfo = buildVideoInfo(noteDetail);
        if (!videoInfo) return null;
        return loadVideoEvidence(root, videoInfo, onDetail);
      })
      .catch(() => null);
  }


  function getDetailRoot() {
    const roots = [
      document.querySelector(".note-detail-mask"),
      document.querySelector(".note-detail"),
      document.querySelector("[class*='note-detail']"),
      document.querySelector("#noteContainer"),
      document.querySelector(".note-container")
    ].filter(Boolean);

    return roots.find((root) => root.querySelector("#detail-title, #detail-desc, .comments-container")) || null;
  }

  function inferPublishedAt(noteId) {
    if (!/^[0-9a-f]{24}$/i.test(noteId || "")) return null;
    const milliseconds = Number.parseInt(noteId.slice(0, 8), 16) * 1000;
    const date = new Date(milliseconds);
    const lowerBound = Date.UTC(2013, 0, 1);
    const upperBound = Date.now() + 24 * 60 * 60 * 1000;
    return milliseconds >= lowerBound && milliseconds <= upperBound ? date.toISOString() : null;
  }

  // 日期行形如「08-17 北京」「编辑于 10小时前 北京」，末尾是 IP 属地；页面不显示属地时
  // 末尾就是日期本身（「编辑于 10-13」「昨天 14:20」），属地不含数字，带数字或相对时间的末段不能拆走。
  function splitPublishedAndLocation(raw) {
    const text = cleanText(raw);
    const match = text.match(/^(.*?)(?:\s+)([^\s]+)$/);
    if (!match || /\d|前$|^(?:刚刚|今天|昨天|前天)$/.test(match[2])) {
      return { publishedDisplay: text || null, location: null };
    }
    return { publishedDisplay: cleanText(match[1]) || null, location: cleanText(match[2]) || null };
  }

  function getInteraction(root, selector) {
    const selectors = selector
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const raw = selectors
      .map((item) => textOf(root, `${item} .count`))
      .find(Boolean) || "";
    return { raw: raw || null, value: normalizeCount(raw) };
  }

  function canonicalMediaKey(url) {
    try {
      const parsed = new URL(url, location.href);
      return `${parsed.hostname}${parsed.pathname}`.replace(/^sns-webpic-[^/]+\//, "sns-webpic/");
    } catch {
      return url;
    }
  }

  function collectMedia(root) {
    const candidates = Array.from(root.querySelectorAll(
      ".img-container img, .note-slider-img img, [class*='slider'] img"
    ));
    const seen = new Set();
    const images = [];

    for (const img of candidates) {
      const url = img.currentSrc || img.src;
      if (!url || !/xhscdn\.com/i.test(url) || /avatar/i.test(url)) continue;
      const key = canonicalMediaKey(url);
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({
        url: url.replace(/^http:/, "https:"),
        width: img.naturalWidth || null,
        height: img.naturalHeight || null,
        source: "detail_media_dom"
      });
    }

    return images;
  }

  // 视频帖没有轮播图，画面证据就是截帧（dataUrl 直接随消息传给后台识别）。
  function collectNoteMedia(root, videoEvidence) {
    if (videoEvidence) {
      return videoEvidence.frames.map((frame) => ({
        url: null,
        dataUrl: frame.dataUrl,
        width: frame.width || null,
        height: frame.height || null,
        timestampSec: frame.timestampSec,
        source: "video_frame"
      }));
    }
    return collectMedia(root);
  }

  function buildVisionSeed(root, videoEvidence) {
    const noteId = getNoteId();
    if (!noteId) throw new Error("无法识别当前帖文 ID。");
    return {
      source: {
        platform: "xiaohongshu",
        url: location.href,
        noteId,
        pageSessionId: PAGE_SESSION_ID
      },
      media: {
        images: collectNoteMedia(root, videoEvidence),
        video: videoEvidence ? {
          durationSec: videoEvidence.durationMs ? Math.round(videoEvidence.durationMs / 1000) : null,
          transcript: videoEvidence.transcript,
          transcriptSource: videoEvidence.transcriptSource
        } : null,
        note: "页面当前可访问的图片版本，不保证为创作者上传的未压缩原文件。"
      }
    };
  }

  function parseCommentItem(item, kind = "top_level", parentCommentId = null) {
    const id = item.id?.replace(/^comment-/, "") || null;
    const authorNode = item.querySelector(":scope > .comment-inner-container .author .name");
    const contentNode = item.querySelector(":scope > .comment-inner-container .content .note-text");
    const dateRoot = item.querySelector(":scope > .comment-inner-container .info .date");
    const locationNode = dateRoot?.querySelector(".location");
    const dateParts = dateRoot
      ? Array.from(dateRoot.children)
          .filter((node) => !node.classList.contains("location"))
          .map((node) => cleanText(node.textContent))
          .filter(Boolean)
      : [];
    const likeRaw = textOf(item, ":scope > .comment-inner-container .info .like .count");
    const replyRaw = textOf(item, ":scope > .comment-inner-container .info .reply .count");

    return {
      id,
      parentCommentId,
      kind,
      author: cleanText(authorNode?.textContent) || null,
      userId: authorNode?.dataset?.userId || null,
      content: cleanText(contentNode?.innerText || contentNode?.textContent) || null,
      publishedDisplay: dateParts.join(" ") || null,
      location: cleanText(locationNode?.textContent) || null,
      likes: { raw: likeRaw || null, value: normalizeCount(likeRaw) },
      displayedReplyCount: normalizeCount(replyRaw) || 0,
      isAuthor: Boolean(item.querySelector(":scope > .comment-inner-container .author .tag")),
      isPinned: Boolean(item.querySelector(":scope > .comment-inner-container .labels .top"))
    };
  }

  function collectTopLevelComments(root, limit) {
    const parents = Array.from(root.querySelectorAll(".parent-comment"));
    return parents.slice(0, limit).map((parent) => {
      const topItem = parent.querySelector(":scope > .comment-item");
      if (!topItem) return null;
      const parsed = parseCommentItem(topItem);
      parsed.visibleReplies = Array.from(parent.querySelectorAll(".reply-container .comment-item-sub"))
        .map((reply) => parseCommentItem(reply, "visible_reply", parsed.id));
      return parsed;
    }).filter(Boolean);
  }

  // 互动计数或评论总数任一出现即视为页面证据就绪：零赞帖文没有点赞数字可等，
  // 评论头部「共 N 条评论」会随评论接口返回而出现。
  function hasInteractionSignal(root) {
    if (getInteraction(root, ".interact-container .like-wrapper, .interactions .like-wrapper").raw) return true;
    if (getInteraction(root, ".interact-container .collect-wrapper, .interactions .collect-wrapper").raw) return true;
    if (getInteraction(root, ".interact-container .chat-wrapper, .interactions .chat-wrapper").raw) return true;
    return Boolean(textOf(root, ".comments-container .total"));
  }

  async function waitForInteractionEvidence(root, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let announced = false;
    while (!hasInteractionSignal(root)) {
      if (Date.now() >= deadline) return false;
      if (!announced) {
        announced = true;
        await sendProgress("正在等待页面就绪", "等待互动数与评论区渲染", 0);
      }
      await sleep(TIMING.readyPollMs);
    }
    return true;
  }

  // 评论区尚未挂载时先等待（有上限），挂载后返回滚动容器
  async function waitForCommentScroller(root, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let announced = false;
    let scroller = root.querySelector(".note-scroller");
    while (!scroller && Date.now() < deadline) {
      if (!announced) {
        announced = true;
        await sendProgress("正在读取评论", "等待评论区加载", 0);
      }
      await sleep(TIMING.readyPollMs);
      scroller = root.querySelector(".note-scroller");
    }
    return scroller;
  }

  // 截图存档开启时，加载评论的同一遍滚动里顺带截图：每滚一步、等过新评论后请侧边栏截一帧，
  // 侧边栏截完才回复，避免截图时页面还在动。侧边栏没回应、截图出错或超时就停止请求，评论照常加载。
  const ARCHIVE_TIMEOUTS = { start: 30000, frame: 15000, end: 90000 };

  function createArchiveFrameHook(rawOptions) {
    if (!rawOptions?.archive) return null;
    let active = false;
    let ended = false;
    async function send(phase) {
      try {
        const response = await Promise.race([
          chrome.runtime.sendMessage({ type: "XHS_ARCHIVE_FRAME", pageSessionId: PAGE_SESSION_ID, phase }),
          sleep(ARCHIVE_TIMEOUTS[phase]).then(() => null)
        ]);
        return Boolean(response?.ok);
      } catch {
        return false;
      }
    }
    return {
      async start() {
        active = await send("start");
      },
      async frame() {
        if (active && !ended) active = await send("frame");
      },
      // 收尾时侧边栏会补截缺口，必须在恢复滚动位置之前完成
      async end() {
        if (ended) return;
        ended = true;
        if (active) await send("end");
      }
    };
  }

  // 真正在滚的区域：宽窗口下是 .note-scroller 自己；窗口变窄、帖文改成上下排列后，.note-scroller 不再滚动，
  // 滚的是外层容器或整个页面——只滚 .note-scroller 会以为「到底了」，评论只加载出第一页。
  // 取自身或祖先中第一个设了滚动、内容超出、且滚它帖文真的会动的；遇到固定定位的弹层就不再往外找
  // （弹层外面是背后的推荐流，滚它只会滚背景）；都没有时，页面滚动能带动帖文才用页面；
  // 再不然退回第一个设了滚动的。直接粘贴链接打开时帖文是盖在推荐流上的弹层，评论还没撑开 .note-scroller，
  // 旧逻辑会选中页面或外层容器去滚背景。与 archive.js 页面函数里的 resolveXhs 保持一致。
  function resolveCommentScroller(note) {
    if (!note || typeof getComputedStyle !== "function") return note;
    const page = document.scrollingElement || document.documentElement;
    const styled = (element) => /(auto|scroll|overlay)/.test(getComputedStyle(element).overflowY);
    const overflowing = (element) => element.scrollHeight > element.clientHeight + 4;
    // 试滚几像素看帖文在屏幕上是否跟着动，随即复原；帖文不动说明滚的是背景
    const movesNote = (element) => {
      if (typeof note.getBoundingClientRect !== "function") return true;
      const original = element.scrollTop;
      const max = Math.max(0, element.scrollHeight - element.clientHeight);
      const before = note.getBoundingClientRect().top;
      element.scrollTop = original < max ? Math.min(max, original + 8) : Math.max(0, original - 8);
      const moved = element.scrollTop !== original && Math.abs(note.getBoundingClientRect().top - before) > 0.5;
      element.scrollTop = original;
      return moved;
    };
    let firstStyled = null;
    let insideFixed = false;
    for (let node = note; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (styled(node)) {
        if (overflowing(node) && (node === note || movesNote(node))) return node;
        firstStyled = firstStyled || node;
      }
      if (getComputedStyle(node).position === "fixed") {
        insideFixed = true;
        break;
      }
    }
    if (!insideFixed && page && overflowing(page) && movesNote(page)) return page;
    return firstStyled || note;
  }

  async function loadTopLevelComments(root, limit, archiveFrames = null) {
    const note = await waitForCommentScroller(root, TIMING.commentAreaWaitMs);
    if (!note) return { loaded: 0, reason: "comment_scroller_missing" };
    let scroller = resolveCommentScroller(note);
    // 评论陆续加载后真正的滚动区域可能才出现，到底时重新判断；换过的容器结束后都要恢复原位
    const originalScrollTops = new Map([[scroller, scroller.scrollTop]]);
    // 一条评论都没出现过时不急着判「到底了」：新开的页签里评论接口可能还没返回
    const zeroCommentDeadline = Date.now() + TIMING.commentAreaWaitMs;
    let stableRounds = 0;
    let lastCount = 0;
    let reason = "limit_reached";

    try {
      for (let round = 0; round < MAX_SCROLL_ROUNDS; round += 1) {
        const count = root.querySelectorAll(".parent-comment").length;
        // 评论总数明确写 0（「共 0 条评论」）时不必再等：接口已答复，确实没有评论
        const totalSaysZero = count === 0 && normalizeCount(textOf(root, ".comments-container .total")) === 0;
        await sendProgress("正在读取评论", totalSaysZero ? "该帖没有评论" : `已加载 ${Math.min(count, limit)} 条一级评论`, Math.min(count, limit));

        if (count >= limit) break;
        if (totalSaysZero) {
          reason = "page_exhausted";
          break;
        }

        stableRounds = count === lastCount ? stableRounds + 1 : 0;
        lastCount = count;

        const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const nextScrollTop = Math.min(maxScrollTop, scroller.scrollTop + Math.max(320, scroller.clientHeight * 0.82));
        scroller.scrollTop = nextScrollTop;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        await sleep(TIMING.scrollWaitMs + (stableRounds > 1 ? 450 : 0));
        if (archiveFrames) await archiveFrames.frame();

        const atBottom = maxScrollTop - scroller.scrollTop < 8;
        if (atBottom) {
          const next = resolveCommentScroller(note);
          if (next !== scroller) {
            if (!originalScrollTops.has(next)) originalScrollTops.set(next, next.scrollTop);
            scroller = next;
            stableRounds = 0;
            continue;
          }
        }
        if (atBottom && stableRounds >= 4) {
          if (lastCount === 0 && Date.now() < zeroCommentDeadline) continue;
          reason = lastCount === 0 ? "comment_load_timeout" : "page_exhausted";
          break;
        }
      }

      const loaded = root.querySelectorAll(".parent-comment").length;
      if (loaded < limit && reason === "limit_reached") reason = "round_limit";
      return { loaded, reason };
    } finally {
      if (archiveFrames) await archiveFrames.end();
      for (const [element, top] of originalScrollTops) {
        element.scrollTop = top;
        element.dispatchEvent(new Event("scroll", { bubbles: true }));
      }
    }
  }

  function extractNote(root, options, loadingResult, videoEvidence = null) {
    const noteId = getNoteId();
    if (!noteId) throw new Error("无法识别当前帖文 ID。");

    const dateLocation = splitPublishedAndLocation(
      textOf(root, ".bottom-container .date") || textOf(root, ".bottom-container")
    );
    const displayedCommentRaw = textOf(root, ".comments-container .total") ||
      textOf(root, ".chat-wrapper .count");
    const comments = collectTopLevelComments(root, options.limit);
    const frameImages = collectNoteMedia(root, videoEvidence);
    const commentInteraction = getInteraction(root, ".interact-container .chat-wrapper, .interactions .chat-wrapper");
    // 「应该有评论但没读到」时如实注明；评论总数确认为 0（page_exhausted），
    // 或评论按钮上没有数字、只显示「评论」（小红书 0 评论时的样子）不算缺失
    const buttonSaysZero = /^(?:评论|抢首评)$/.test(commentInteraction.raw || "");
    const uncertainties = [...(videoEvidence?.warnings || [])];
    if (!comments.length && !buttonSaysZero &&
        ["comment_scroller_missing", "comment_load_timeout"].includes(loadingResult.reason)) {
      uncertainties.push("评论未能读取，评论内容缺失。");
    }

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      source: {
        platform: "xiaohongshu",
        url: location.href,
        noteId,
        pageSessionId: PAGE_SESSION_ID
      },
      note: {
        title: textOf(root, "#detail-title, .title") || document.title.replace(/\s*-\s*小红书\s*$/, ""),
        author: textOf(root, ".author-wrapper .username") || null,
        authorProfileUrl: root.querySelector(".author-wrapper a.name")?.href || null,
        content: textOf(root, "#detail-desc .note-text, #detail-desc, .desc .note-text") || null,
        type: videoEvidence ? "video" : "normal",
        hashtags: Array.from(root.querySelectorAll("#detail-desc a.tag, .desc a.tag"))
          .map((node) => cleanText(node.textContent))
          .filter(Boolean),
        publishedDisplay: dateLocation.publishedDisplay,
        location: dateLocation.location,
        publishedAtInferred: inferPublishedAt(noteId),
        publishedAtInferredSource: "note_id_prefix_heuristic_not_official"
      },
      interactions: {
        likes: getInteraction(root, ".interact-container .like-wrapper, .interactions .like-wrapper"),
        collects: getInteraction(root, ".interact-container .collect-wrapper, .interactions .collect-wrapper"),
        comments: commentInteraction,
        displayedCommentTotalRaw: displayedCommentRaw || null,
        displayedCommentTotal: normalizeCount(displayedCommentRaw)
      },
      commentExport: {
        scope: `first_${options.limit}_top_level_in_current_page_order`,
        requestedTopLevelCount: options.limit,
        extractedTopLevelCount: comments.length,
        includesOnlyAlreadyVisibleReplies: true,
        visibleReplyCount: comments.reduce((sum, item) => sum + item.visibleReplies.length, 0),
        isCompleteCommentExport: false,
        stopReason: loadingResult.reason,
        comments
      },
      media: {
        images: frameImages,
        video: videoEvidence ? {
          durationSec: videoEvidence.durationMs ? Math.round(videoEvidence.durationMs / 1000) : null,
          width: videoEvidence.width,
          height: videoEvidence.height,
          transcript: videoEvidence.transcript,
          transcriptSource: videoEvidence.transcriptSource,
          frameTimestamps: videoEvidence.frames.map((frame) => frame.timestampSec)
        } : null,
        note: "页面当前可访问的图片版本，不保证为创作者上传的未压缩原文件。"
      },
      uncertainties: uncertainties.length ? uncertainties : undefined
    };
  }

  async function runCapture(rawOptions, onVisionSeed = null) {
    const options = {
      limit: Math.max(1, Math.min(50, Number(rawOptions?.limit) || DEFAULT_LIMIT))
    };

    const root = getDetailRoot();
    if (!root) {
      throw new Error("没有找到帖文详情。请确认详情弹窗已经完全打开。");
    }

    await sendProgress("正在读取帖文", "获取元信息、互动数和媒体资源", 0);
    const videoEvidence = await buildVideoEvidence(root, getNoteId(), (detail) => {
      return sendProgress("正在读取视频", detail, 0);
    });
    // 链接概括流会在详情刚渲染时开采集：先等互动条与评论区就绪（有上限），
    // 再分发图片识别与滚动读评论，避免把「还没加载出来」当成「没有」。
    await waitForInteractionEvidence(root, TIMING.interactionReadyWaitMs);
    if (typeof onVisionSeed === "function") onVisionSeed(buildVisionSeed(root, videoEvidence));
    const archiveFrames = createArchiveFrameHook(rawOptions);
    if (archiveFrames) await archiveFrames.start();
    const loadingResult = await loadTopLevelComments(root, options.limit, archiveFrames);
    // 找不到评论区时 loadTopLevelComments 不会走到收尾，这里补一次，让侧边栏结束截图
    if (archiveFrames) await archiveFrames.end();
    await sendProgress("正在整理证据", "汇总正文、互动数据、媒体和评论", Math.min(options.limit, loadingResult.loaded));

    const payload = extractNote(root, options, loadingResult, videoEvidence);
    return {
      ok: true,
      payload,
      topLevelCount: payload.commentExport.extractedTopLevelCount,
      imageCount: payload.media.images.length
    };
  }

  startMessageListener();
})();
