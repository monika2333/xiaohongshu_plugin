(() => {
  const DISPLAY_TIME_ZONE = "Asia/Shanghai";
  const MAX_IMAGE_COUNT = 18;
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  const VISION_BATCH_SIZE = 3;
  // 与内容脚本的采集上限一致：进入模型证据的评论条数兜底上限。
  const COMMENT_LIMIT = 50;
  // 截图识别一次请求要抄录整批截图，张数多时输出长、耗时长：8 张以内沿用 120 秒，每多一张加 10 秒，
  // 最多 240 秒（MV3 后台处理单条消息约 5 分钟会被终止，留出余量）。
  const SCREENSHOT_TIMEOUT_BASE_MS = 120000;
  const SCREENSHOT_TIMEOUT_PER_EXTRA_IMAGE_MS = 10000;
  const SCREENSHOT_TIMEOUT_MAX_MS = 240000;

  // 模型连接测试用的 32×32 纯红色 PNG：用来确认模型能否看图（只回答颜色）。
  // 测试会真解码这串 base64 并校验像素（tests/service-worker.test.cjs），不要再手工改：
  // v0.17.0 起这里曾内嵌一个结构损坏的 PNG，DeepSeek 直接回「invalid image…corrupted」。
  const VISION_TEST_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR42u3NQQ0AAAgEoNP+nTWFDzcoQE1udQQCgUAgEAgEAsGTYAGjxAE/G/Q2tQAAAABJRU5ErkJggg==";

  const DEFAULT_CONFIG = Object.freeze({
    // shared：文字概括与图片识别共用 text 这一组设置；split：两组各自生效。
    modelMode: "shared",
    text: {
      provider: "openai_compatible",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash"
    },
    vision: {
      provider: "openai_compatible",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash"
    },
    feishu: {
      mode: "webhook",
      appId: "",
      recipientId: ""
    },
    rememberApiKeys: true
  });

  function cleanText(value, limit = Infinity) {
    return String(value ?? "")
      .replace(/\u0000/g, "")
      .replace(/\r/g, "")
      .trim()
      .slice(0, limit);
  }

  function zonedDateParts(date) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: DISPLAY_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return {
      year: Number(values.year),
      month: Number(values.month),
      day: Number(values.day)
    };
  }

  function shiftedCalendarDate(parts, days) {
    const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate()
    };
  }

  function parseCountToken(value) {
    if (/^\d+$/.test(value)) return Number(value);
    const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (value === "十") return 10;
    if (value.includes("十")) {
      const [tens, ones] = value.split("十");
      return (tens ? digits[tens] : 1) * 10 + (ones ? digits[ones] : 0);
    }
    return digits[value] ?? Number.NaN;
  }

  // 用于解析截图 OCR 抄录的互动数字原文（如 "1,255"、"1.2万"）。
  function parseEngagementCount(raw) {
    const value = cleanText(raw).replace(/,/g, "");
    if (!value) return null;
    const match = value.match(/([\d.]+)\s*(万|千)?/);
    if (!match) return null;
    const number = Number.parseFloat(match[1]);
    if (!Number.isFinite(number)) return null;
    if (match[2] === "万") return Math.round(number * 10000);
    if (match[2] === "千") return Math.round(number * 1000);
    return Math.round(number);
  }

  function resolvedDate(parts, referenceParts, original, source) {
    const year = String(parts.year).padStart(4, "0");
    const month = String(parts.month).padStart(2, "0");
    const day = String(parts.day).padStart(2, "0");
    return {
      iso: `${year}-${month}-${day}`,
      display: parts.year === referenceParts.year
        ? `${parts.month}月${parts.day}日`
        : `${parts.year}年${parts.month}月${parts.day}日`,
      original,
      source
    };
  }

  function resolvePublishedDate(payload) {
    const original = cleanText(payload?.note?.publishedDisplay, 100);
    if (!original) return null;

    const parsedReference = new Date(payload?.exportedAt || Date.now());
    const reference = Number.isNaN(parsedReference.getTime()) ? new Date() : parsedReference;
    const referenceParts = zonedDateParts(reference);
    const normalized = original.replace(/^(?:编辑于|发布于)\s*/, "").trim();
    let target = null;
    let source = "";

    if (/^(?:刚刚|今天)/.test(normalized)) {
      target = referenceParts;
      source = "relative_today";
    } else if (/^昨天/.test(normalized)) {
      target = shiftedCalendarDate(referenceParts, -1);
      source = "relative_days";
    } else if (/^前天/.test(normalized)) {
      target = shiftedCalendarDate(referenceParts, -2);
      source = "relative_days";
    } else {
      const countPattern = "([零一二三四五六七八九十两\\d]+)";
      const daysAgo = normalized.match(new RegExp(`^${countPattern}\\s*(?:天|日)前`));
      const hoursAgo = normalized.match(new RegExp(`^${countPattern}\\s*小时前`));
      const minutesAgo = normalized.match(new RegExp(`^${countPattern}\\s*分钟前`));
      const fullDate = normalized.match(/^(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})日?/);
      const monthDay = normalized.match(/^(\d{1,2})[月\-/.](\d{1,2})日?/);

      if (daysAgo) {
        target = shiftedCalendarDate(referenceParts, -parseCountToken(daysAgo[1]));
        source = "relative_days";
      } else if (hoursAgo || minutesAgo) {
        const elapsedMs = hoursAgo
          ? parseCountToken(hoursAgo[1]) * 60 * 60 * 1000
          : parseCountToken(minutesAgo[1]) * 60 * 1000;
        target = zonedDateParts(new Date(reference.getTime() - elapsedMs));
        source = hoursAgo ? "relative_hours" : "relative_minutes";
      } else if (fullDate) {
        target = { year: Number(fullDate[1]), month: Number(fullDate[2]), day: Number(fullDate[3]) };
        source = "absolute_date";
      } else if (monthDay) {
        target = { year: referenceParts.year, month: Number(monthDay[1]), day: Number(monthDay[2]) };
        const targetNumber = Date.UTC(target.year, target.month - 1, target.day);
        const referenceNumber = Date.UTC(referenceParts.year, referenceParts.month - 1, referenceParts.day);
        if (targetNumber > referenceNumber + 24 * 60 * 60 * 1000) target.year -= 1;
        source = "month_day";
      }
    }

    if (!target) return null;
    const validation = new Date(Date.UTC(target.year, target.month - 1, target.day));
    if (
      validation.getUTCFullYear() !== target.year ||
      validation.getUTCMonth() + 1 !== target.month ||
      validation.getUTCDate() !== target.day
    ) return null;
    return resolvedDate(target, referenceParts, original, source);
  }

  function normalizeBaseUrl(value) {
    return cleanText(value).replace(/\/+$/, "");
  }

  function platformLabel(source) {
    const platform = cleanText(source?.platform, 40).toLowerCase();
    if (platform === "weibo") return "微博";
    if (platform === "xiaohongshu" || !platform) return "小红书";
    return platform;
  }

  // 来源链接：链接概括流里用户提供的链接（如 xhslink.cn 短链）优先于落地页长链
  function sourceLink(source) {
    return cleanText(source?.givenUrl) || cleanText(source?.url);
  }

  function stripUrls(text, urls) {
    let result = cleanText(text);
    for (const url of urls) result = result.split(url).join("");
    return result;
  }

  // 用户可覆盖的 system 提示词。留空或非法的条目一律回落到 prompts.js 的内置默认。
  const PROMPT_OVERRIDE_KEYS = ["textSystem", "mergeSystem", "visionSystem", "screenshotSystem"];
  const PROMPT_OVERRIDE_MAX = 8000;

  function normalizePromptOverrides(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const overrides = {};
    for (const key of PROMPT_OVERRIDE_KEYS) {
      const value = typeof source[key] === "string" ? source[key].replace(/\u0000/g, "").trim() : "";
      if (value) overrides[key] = value.slice(0, PROMPT_OVERRIDE_MAX);
    }
    return overrides;
  }

  function resolvePrompts(config) {
    const overrides = config?.promptOverrides || {};
    return {
      textSystem: overrides.textSystem || XhsPrompts.textSystem,
      mergeSystem: overrides.mergeSystem || XhsPrompts.mergeSystem,
      visionSystem: overrides.visionSystem || XhsPrompts.visionSystem,
      screenshotSystem: overrides.screenshotSystem || XhsPrompts.screenshotSystem
    };
  }

  // 缓存键中的提示词标识：生效文本一变（含内置默认升级）哈希即变，旧缓存自动失效。
  function promptCacheTag(config, key) {
    return hashText(resolvePrompts(config)[key]);
  }

  function normalizeConfig(raw = {}) {
    const text = {
      provider: "openai_compatible",
      baseUrl: normalizeBaseUrl(raw.text?.baseUrl || DEFAULT_CONFIG.text.baseUrl),
      model: cleanText(raw.text?.model || DEFAULT_CONFIG.text.model, 120)
    };
    const vision = {
      provider: "openai_compatible",
      baseUrl: normalizeBaseUrl(raw.vision?.baseUrl || DEFAULT_CONFIG.vision.baseUrl),
      model: cleanText(raw.vision?.model || DEFAULT_CONFIG.vision.model, 120)
    };
    return {
      modelMode: normalizeModelMode(raw.modelMode, text, vision),
      text,
      vision,
      feishu: {
        mode: raw.feishu?.mode === "app" ? "app" : "webhook",
        appId: cleanText(raw.feishu?.appId, 160),
        recipientId: cleanText(raw.feishu?.recipientId, 160)
      },
      rememberApiKeys: raw.rememberApiKeys !== false,
      promptOverrides: normalizePromptOverrides(raw.promptOverrides)
    };
  }

  // v0.17.0 之前的配置没有 modelMode：文字与图片的地址、模型都相同就按共用处理，否则保持分开。
  function normalizeModelMode(value, text, vision) {
    if (value === "shared" || value === "split") return value;
    return text.baseUrl === vision.baseUrl && text.model === vision.model ? "shared" : "split";
  }

  function sameApiOrigin(left, right) {
    try {
      return new URL(left).origin === new URL(right).origin;
    } catch {
      return false;
    }
  }

  // 生效配置：共用模式下图片识别直接用文字那一组设置；保存的 vision 保留不动，切回分开时还在。
  function effectiveConfig(config) {
    if (config.modelMode !== "shared") return config;
    return { ...config, vision: { ...config.text } };
  }

  // 生效密钥：共用模式图片 Key 就是文字 Key；分开模式图片 Key 留空时，只在两边 API 同域名时沿用文字 Key，
  // 不同域名绝不沿用，避免把一家厂商的 Key 发给另一家。
  function effectiveSecrets(config, secrets) {
    const textApiKey = cleanText(secrets?.textApiKey);
    let visionApiKey = textApiKey;
    if (config.modelMode !== "shared") {
      visionApiKey = cleanText(secrets?.visionApiKey) ||
        (sameApiOrigin(config.text.baseUrl, config.vision.baseUrl) ? textApiKey : "");
    }
    return { ...(secrets || {}), textApiKey, visionApiKey };
  }

  // 所有调用模型的入口都经这里取配置与密钥，保证共用 / 分开的换算只有一处。
  // rawConfig.signal（AbortSignal）是任务的停止信号，不属于配置本身：原样挂到生效配置上，
  // 由各个 callChat 调用带进请求，用户在任务条上点停止时中断正在进行的模型请求。
  function resolveModels(rawConfig, secrets) {
    const config = normalizeConfig(rawConfig);
    const resolved = validateConfig(effectiveConfig(config));
    if (rawConfig?.signal) resolved.signal = rawConfig.signal;
    return {
      config: resolved,
      secrets: effectiveSecrets(config, secrets)
    };
  }

  const CANCELLED_MESSAGE = "任务已停止。";

  function cancelledError() {
    const error = new Error(CANCELLED_MESSAGE);
    error.cancelled = true;
    return error;
  }

  function throwIfCancelled(signal) {
    if (signal?.aborted) throw cancelledError();
  }

  function modelLabel(config, role) {
    if (config.modelMode === "shared") return "模型";
    return role === "vision" ? "图片模型" : "文字模型";
  }

  function validateHttpsUrl(value, label) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`${label}不是有效网址。`);
    }
    if (parsed.protocol !== "https:") throw new Error(`${label}必须使用 HTTPS。`);
  }

  function validateConfig(config) {
    const textLabel = modelLabel(config, "text");
    validateHttpsUrl(config.text.baseUrl, `${textLabel} API 地址`);
    if (!config.text.model) throw new Error(`请填写${textLabel}名称。`);
    // 共用模式下保存的 vision 不生效，也不校验，免得隐藏的旧值挡住保存。
    if (config.modelMode !== "shared") {
      validateHttpsUrl(config.vision.baseUrl, "图片模型 API 地址");
      if (!config.vision.model) throw new Error("请填写图片模型名称。");
    }
    return config;
  }

  function endpointFor(baseUrl) {
    return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
  }

  function hashText(value) {
    let hash = 2166136261;
    const input = String(value);
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function stableImageUrl(url) {
    try {
      const parsed = new URL(url);
      return `${parsed.hostname}${parsed.pathname}`;
    } catch {
      return String(url || "");
    }
  }

  function extractMessageText(data) {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((item) => item?.text || item?.content || "").join("\n");
    }
    throw new Error("模型响应中没有可读取的内容。");
  }

  async function callChat({ baseUrl, apiKey, model, messages, temperature = 0.1, timeoutMs = 120000, signal = null }) {
    throwIfCancelled(signal);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const onCancel = () => controller.abort();
    signal?.addEventListener?.("abort", onCancel, { once: true });
    try {
      const response = await fetch(endpointFor(baseUrl), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model, messages, temperature }),
        signal: controller.signal
      });
      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
      if (!response.ok) {
        const detail = data?.error?.message || data?.message || cleanText(text, 280) || `HTTP ${response.status}`;
        throw new Error(`模型请求失败：${detail}`);
      }
      return extractMessageText(data);
    } catch (error) {
      if (signal?.aborted) throw cancelledError();
      if (error?.name === "AbortError") throw new Error("模型响应超时，请稍后重试。");
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener?.("abort", onCancel);
    }
  }

  function parseJsonResponse(text) {
    const cleaned = cleanText(text)
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    try {
      return JSON.parse(cleaned);
    } catch {
      const objectStart = cleaned.indexOf("{");
      const arrayStart = cleaned.indexOf("[");
      const starts = [objectStart, arrayStart].filter((value) => value >= 0);
      if (!starts.length) throw new Error("模型没有返回约定的 JSON 格式。");
      const start = Math.min(...starts);
      const end = cleaned[start] === "{" ? cleaned.lastIndexOf("}") : cleaned.lastIndexOf("]");
      if (end <= start) throw new Error("模型返回的 JSON 不完整。");
      return JSON.parse(cleaned.slice(start, end + 1));
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  async function imageToDataUrl(image) {
    // 视频截帧已经是 dataUrl，无需再抓取
    if (typeof image?.dataUrl === "string" && image.dataUrl.startsWith("data:image/")) {
      return image.dataUrl;
    }
    // 微博图床对没有 Referer 的请求返回 403：先确保 media-access.js 已注册补 Referer 的规则。
    await globalThis.XhsMediaAccess?.ensureWeiboMediaReferer?.();
    const response = await fetch(image.url, { credentials: "omit" });
    if (!response.ok) throw new Error(`图片读取失败（HTTP ${response.status}）`);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) throw new Error("图片超过 12 MB，已跳过");
    const contentType = response.headers.get("content-type")?.split(";")[0] || "image/webp";
    return `data:${contentType};base64,${arrayBufferToBase64(buffer)}`;
  }

  function stringArray(value, itemLimit = 20, textLimit = 300) {
    return (Array.isArray(value) ? value : [])
      .slice(0, itemLimit)
      .map((item) => cleanText(item, textLimit))
      .filter(Boolean);
  }

  function normalizeVisionItem(item, fallbackIndex) {
    const visibleText = cleanText(item?.visible_text, 12000);
    const factualDescription = cleanText(item?.factual_description ?? item?.visual_summary, 2000);
    const allowedValues = new Set(["essential", "supporting", "none"]);
    const requestedValue = cleanText(item?.summary_value).toLowerCase();
    const requestedIndex = Number(item?.image_index);
    const summaryValue = allowedValues.has(requestedValue)
      ? requestedValue
      : (visibleText || factualDescription ? "supporting" : "none");
    return {
      image_index: Number.isInteger(requestedIndex) && requestedIndex > 0 ? requestedIndex : fallbackIndex,
      has_text: typeof item?.has_text === "boolean" ? item.has_text : Boolean(visibleText),
      visible_text: visibleText,
      factual_description: summaryValue === "none" ? "" : factualDescription,
      summary_value: summaryValue,
      include_reason: cleanText(item?.include_reason, 500),
      people: stringArray(item?.people),
      organizations: stringArray(item?.organizations),
      dates: stringArray(item?.dates),
      claims: stringArray(item?.claims),
      uncertainties: stringArray(item?.uncertainties)
    };
  }

  // 图片模型的 summary_value 只用来筛掉无字的自拍、风景等配图；图里有字就一律交给文字模型，
  // 是否写进概括由文字模型判断。只把标题再写一遍的文字卡片常被判成「装饰封面」（none），
  // 卡片里多出来的学校简称、事项名称会随之丢掉（v0.21.5 北理国补帖）。
  function selectVisionEvidence(vision) {
    return (vision || []).filter((item) => (
      ["essential", "supporting"].includes(item?.summary_value) || Boolean(cleanText(item?.visible_text))
    ));
  }

  async function analyzeVisionBatch(images, startIndex, config, apiKey) {
    const prompts = resolvePrompts(config);
    const content = [];
    for (let offset = 0; offset < images.length; offset += 1) {
      throwIfCancelled(config.signal);
      const dataUrl = await imageToDataUrl(images[offset]);
      content.push({
        type: "text",
        text: XhsPrompts.imageLabel(
          startIndex + offset + 1,
          images[offset]?.source === "video_frame" ? images[offset] : null
        )
      });
      content.push({ type: "image_url", image_url: { url: dataUrl } });
    }
    content.push({
      type: "text",
      text: XhsPrompts.visionBatchInstruction(startIndex + 1, startIndex + images.length)
    });
    const raw = await callChat({
      signal: config.signal,
      baseUrl: config.vision.baseUrl,
      apiKey,
      model: config.vision.model,
      messages: [
        { role: "system", content: prompts.visionSystem },
        { role: "user", content }
      ],
      temperature: 0
    });
    const parsed = parseJsonResponse(raw);
    if (!Array.isArray(parsed)) throw new Error("图片模型返回结果不是 JSON 数组。");
    return parsed.map((item, offset) => normalizeVisionItem(item, startIndex + offset + 1));
  }

  function normalizeScreenshotExtraction(item, imageCount) {
    const source = Array.isArray(item) ? item[0] : item;
    const visibleComments = (Array.isArray(source?.visible_comments) ? source.visible_comments : [])
      .slice(0, 50)
      .map((comment) => ({
        author: cleanText(comment?.author, 200),
        content: cleanText(comment?.content, 700),
        likesRaw: cleanText(comment?.likes_raw ?? comment?.likesRaw, 40),
        isAuthor: Boolean(comment?.is_author)
      }))
      .filter((comment) => comment.author || comment.content);
    return {
      author: cleanText(source?.author, 200),
      publishedDisplay: cleanText(source?.published_display ?? source?.publishedDisplay, 100),
      title: cleanText(source?.title, 500),
      contentText: cleanText(source?.content_text ?? source?.contentText, 10000),
      hashtags: stringArray(source?.hashtags),
      imageText: cleanText(source?.image_text ?? source?.imageText, 4000),
      imageDescription: cleanText(source?.image_description ?? source?.imageDescription, 1000),
      likesRaw: cleanText(source?.likes_raw ?? source?.likesRaw, 40),
      collectsRaw: cleanText(source?.collects_raw ?? source?.collectsRaw, 40),
      commentsRaw: cleanText(source?.comments_raw ?? source?.commentsRaw, 40),
      visibleComments,
      uncertainties: stringArray(source?.uncertainties),
      imageCount: Number(imageCount) || 1
    };
  }

  // 把截图识别结果组装成与网页采集同 schema 的合成 payload，后续合并概括管线零改动复用。
  function buildScreenshotPayload(extraction, context = {}) {
    if (!extraction?.author && !extraction?.title && !extraction?.contentText && !extraction?.visibleComments?.length) {
      throw new Error("截图未能识别出帖文内容，请确认截图清晰完整后重试。");
    }

    const uncertainties = [...(extraction.uncertainties || [])];
    const exportedAt = context.exportedAt instanceof Date ? context.exportedAt : new Date();
    // 截图上的相对时间（“3天前”等）不再丢弃：payload.exportedAt 就是识别时刻（上传当天），
    // 直接复用网页帖的 resolvePublishedDate 换算；换算失败的格式保持 uncertainties 兜底。
    const publishedDisplay = extraction.publishedDisplay;
    if (publishedDisplay && !resolvePublishedDate({ exportedAt: exportedAt.toISOString(), note: { publishedDisplay } })) {
      uncertainties.push(`发帖时间为相对表述（原文“${publishedDisplay}”），无法换算为日期。`);
    }

    const likes = { raw: extraction.likesRaw || null, value: parseEngagementCount(extraction.likesRaw) };
    const collects = { raw: extraction.collectsRaw || null, value: parseEngagementCount(extraction.collectsRaw) };
    const commentsCount = parseEngagementCount(extraction.commentsRaw);
    const interactions = {
      likes,
      collects,
      comments: { raw: extraction.commentsRaw || null, value: commentsCount },
      displayedCommentTotalRaw: extraction.commentsRaw || null,
      displayedCommentTotal: commentsCount
    };
    const visibleComments = (extraction.visibleComments || [])
      .filter((comment) => comment.author || comment.content);

    return {
      schemaVersion: 1,
      exportedAt: exportedAt.toISOString(),
      source: {
        platform: "xiaohongshu",
        url: cleanText(context.sourceUrl) || null,
        noteId: null,
        origin: "user_screenshot",
        screenshotId: cleanText(context.screenshotId) || "unknown",
        screenshotCount: extraction.imageCount
      },
      note: {
        title: extraction.title || null,
        author: extraction.author || null,
        authorProfileUrl: null,
        content: extraction.contentText || null,
        hashtags: extraction.hashtags,
        imageText: extraction.imageText || null,
        imageDescription: extraction.imageDescription || null,
        publishedDisplay: publishedDisplay || null,
        location: null,
        publishedAtInferred: null,
        publishedAtInferredSource: null
      },
      interactions,
      commentExport: {
        scope: "user_screenshot_visible_comments",
        extractedTopLevelCount: visibleComments.length,
        includesOnlyAlreadyVisibleReplies: false,
        visibleReplyCount: 0,
        isCompleteCommentExport: false,
        stopReason: "screenshot",
        comments: visibleComments.map((comment) => ({
          id: null,
          parentCommentId: null,
          kind: "top_level",
          author: comment.author || null,
          userId: null,
          content: comment.content || null,
          publishedDisplay: null,
          location: null,
          likes: { raw: comment.likesRaw || null, value: parseEngagementCount(comment.likesRaw) },
          displayedReplyCount: 0,
          isAuthor: comment.isAuthor,
          isPinned: false,
          visibleReplies: []
        }))
      },
      media: {
        images: [],
        note: "内容来自用户上传的帖文截图，图片二进制不保存。"
      },
      uncertainties
    };
  }

  // 截图相对时间换算成功时给状态区的提示；绝对日期（month_day/absolute_date）与换算失败时不提示，
  // 失败已由 buildScreenshotPayload 写入 uncertainties 兜底。
  function screenshotDateNotice(payload) {
    if (!cleanText(payload?.note?.publishedDisplay, 100)) return "";
    const resolved = resolvePublishedDate(payload);
    if (!resolved || ["absolute_date", "month_day"].includes(resolved.source)) return "";
    return `发帖日期按上传当天换算为 ${resolved.display}`;
  }

  function screenshotTimeoutMs(imageCount) {
    const extra = Math.max(0, (Number(imageCount) || 0) - 8);
    return Math.min(SCREENSHOT_TIMEOUT_MAX_MS, SCREENSHOT_TIMEOUT_BASE_MS + extra * SCREENSHOT_TIMEOUT_PER_EXTRA_IMAGE_MS);
  }

  async function analyzeScreenshots(dataUrls, config, apiKey) {
    if (!Array.isArray(dataUrls) || !dataUrls.length) throw new Error("没有可识别的截图。");
    const prompts = resolvePrompts(config);
    const content = [];
    dataUrls.forEach((dataUrl, index) => {
      content.push({ type: "text", text: XhsPrompts.imageLabel(index + 1) });
      content.push({ type: "image_url", image_url: { url: dataUrl } });
    });
    content.push({ type: "text", text: XhsPrompts.screenshotInstruction(dataUrls.length) });
    const raw = await callChat({
      signal: config.signal,
      baseUrl: config.vision.baseUrl,
      apiKey,
      model: config.vision.model,
      messages: [
        { role: "system", content: prompts.screenshotSystem },
        { role: "user", content }
      ],
      temperature: 0,
      timeoutMs: screenshotTimeoutMs(dataUrls.length)
    });
    return normalizeScreenshotExtraction(parseJsonResponse(raw), dataUrls.length);
  }

  function compactComment(comment) {
    return {
      content: cleanText(comment.content, 700),
      likes: comment.likes?.value ?? comment.likes?.raw ?? null,
      isAuthor: Boolean(comment.isAuthor),
      isPinned: Boolean(comment.isPinned),
      visibleReplies: (comment.visibleReplies || []).slice(0, 10).map((reply) => ({
        content: cleanText(reply.content, 400),
        likes: reply.likes?.value ?? reply.likes?.raw ?? null,
        isAuthor: Boolean(reply.isAuthor)
      }))
    };
  }

  function buildEvidence(payload, vision, config) {
    const publishedDate = resolvePublishedDate(payload);
    const video = payload?.media?.video || null;
    const isVideoNote = Boolean(video) || payload?.note?.type === "video";
    // 截图帖文的配图文字与画面描述并入 imageEvidence：写作提示词里的图片规则只作用于 imageEvidence，
    // 放在 imageText 会被裸原文照搬。合成条目只在证据内部出现，不写进图片识别缓存。
    // 画面描述对齐网页帖图片模型的 factual_description：只有标题的视频帖没有它时，文字模型会拿
    // 「正文未说明……」「带有话题标签」凑正文。
    const imageEvidence = selectVisionEvidence(vision);
    const shotImageText = payload?.source?.origin === "user_screenshot" ? cleanText(payload.note?.imageText) : "";
    const shotImageDescription = payload?.source?.origin === "user_screenshot" ? cleanText(payload.note?.imageDescription) : "";
    if (shotImageText || shotImageDescription) {
      imageEvidence.push(normalizeVisionItem({
        image_index: 1,
        has_text: Boolean(shotImageText),
        visible_text: shotImageText,
        factual_description: shotImageDescription,
        summary_value: "supporting",
        include_reason: shotImageDescription ? "截图中的帖文配图或视频画面" : "截图中的帖文配图文字"
      }, 1));
    }
    return {
      source: {
        platform: platformLabel(payload?.source),
        url: cleanText(payload?.source?.url) || null,
        noteId: payload.source?.noteId || null,
        origin: payload.source?.origin === "user_screenshot" ? "user_screenshot" : "live_page"
      },
      note: {
        title: cleanText(payload.note?.title, 500),
        author: cleanText(payload.note?.author, 200),
        noteType: isVideoNote ? "video" : "normal",
        publishedDate: publishedDate?.display || null,
        publishedDateIso: publishedDate?.iso || null,
        content: cleanText(payload.note?.content, 10000),
        ...topicTagsEvidence(payload.note?.hashtags),
        uncertainties: stringArray(payload?.uncertainties || [])
      },
      video: video ? {
        durationSec: Number(video.durationSec) || null,
        transcript: cleanText(video.transcript, 6000) || null,
        transcriptSource: cleanText(video.transcriptSource, 60) || null
      } : null,
      ...commentsEvidence(payload.commentExport?.comments),
      imageEvidence
    };
  }

  // 话题标签与评论在证据里都带用途说明：帖文只有一句标题时，文字模型会拿单独的 hashtags 字段
  // 和评论区提问凑 event_summary，提示词里的禁令压不住；用途写在数据旁边才稳定。
  // 评论保持原位（挪到证据末尾会让模型把线索认定误写成“发帖人确认”）。
  function topicTagsEvidence(hashtags) {
    const tags = (hashtags || []).slice(0, 30).map((item) => cleanText(item, 100).replace(/^#/, "")).filter(Boolean);
    return tags.length ? { topicTags: { usage: XhsPrompts.topicTagsUsage, tags } } : {};
  }

  function commentsEvidence(comments) {
    const compacted = (comments || []).slice(0, COMMENT_LIMIT).map((comment) => compactComment(comment));
    return compacted.length
      ? { commentsUsage: XhsPrompts.commentsUsage, comments: compacted }
      : { commentsUsage: XhsPrompts.noCommentsUsage, comments: [] };
  }

  // 网民观点只能来自评论：一条评论都没有时，模型仍可能把正文改写成「部分网民反映……」，一律丢弃。
  function parseOpinionPoints(parsed, hasComments) {
    if (!hasComments || !Array.isArray(parsed.opinion_points)) return [];
    return parsed.opinion_points
      .slice(0, 4)
      .map((item) => cleanText(item, 500))
      .filter(Boolean);
  }

  async function createTextSummary(payload, vision, config, apiKey) {
    const evidence = buildEvidence(payload, vision, config);
    const prompts = resolvePrompts(config);
    const raw = await callChat({
      signal: config.signal,
      baseUrl: config.text.baseUrl,
      apiKey,
      model: config.text.model,
      messages: [
        { role: "system", content: prompts.textSystem },
        {
          role: "user",
          content: XhsPrompts.textEvidence(evidence)
        }
      ],
      temperature: 0.2
    });
    const parsed = parseJsonResponse(raw);
    if (!parsed || Array.isArray(parsed) || !cleanText(parsed.headline) || !cleanText(parsed.event_summary)) {
      throw new Error("文字模型返回结果缺少标题或事件概括。");
    }
    return {
      headline: cleanText(parsed.headline, 160).replace(/^★\s*/, ""),
      eventSummary: cleanText(parsed.event_summary, 1800),
      opinionPoints: parseOpinionPoints(parsed, evidence.comments.length > 0)
    };
  }

  function withoutTrailingPunctuation(value) {
    return cleanText(value).replace(/[。！？；;,.，\s]+$/g, "");
  }

  function sentence(value) {
    const text = withoutTrailingPunctuation(value);
    return text ? `${text}。` : "";
  }

  function withoutLeadingPublishDate(value) {
    return cleanText(value)
      .replace(/^(?:\d{4}年)?\d{1,2}月\d{1,2}日[，,、：:\s]*/, "")
      .replace(/^\d{4}[\-/.]\d{1,2}[\-/.]\d{1,2}[，,、：:\s]*/, "")
      .replace(/^(?:刚刚|今天|昨天|前天|[零一二三四五六七八九十两\d]+\s*(?:分钟|小时|天|日)前)[，,、：:\s]*/, "");
  }

  // 计数为 0 时，小红书按钮上显示的是「赞」「评论」等文字而不是数字，不能当成数字写进结果。
  const ZERO_COMMENT_LABEL = /^(?:评论|抢首评|暂无评论)$/;

  // 返回 { text, value }；读不到数字时返回 null。text 保留页面上的写法（如「1.2万」）。
  function readMetric(raw, value) {
    const text = cleanText(raw);
    const count = Number.isFinite(value) ? value : parseEngagementCount(text);
    if (!Number.isFinite(count)) return null;
    return { text: /^[\d.,]+\s*[万千wk]?\+?$/i.test(text) ? text : String(count), value: count };
  }

  // 评论数：value 为 0 表示确认没有评论，null 表示没读到。实际读到了评论时不认 0。
  function readCommentMetric(payload) {
    const interactions = payload?.interactions || {};
    const metrics = [
      readMetric(interactions.comments?.raw, interactions.comments?.value),
      readMetric(interactions.displayedCommentTotalRaw, interactions.displayedCommentTotal)
    ];
    const positive = metrics.find((metric) => metric?.value > 0);
    if (positive) return positive;
    if (payload?.commentExport?.comments?.length) return null;
    const saysZero = metrics.some((metric) => metric?.value === 0) ||
      [interactions.comments?.raw, interactions.displayedCommentTotalRaw]
        .some((raw) => ZERO_COMMENT_LABEL.test(cleanText(raw)));
    return saysZero ? { text: "0", value: 0 } : null;
  }

  // likes、comments 为空表示没有或没读到，不写；noComments 表示确认没有评论。
  function renderEngagement({ plural = false, likes = "", comments = "", noComments = false }) {
    const subject = plural ? "截至目前，上述帖文" : "截至目前，该帖文";
    const total = plural ? "共" : "";
    if (likes) {
      const tail = comments ? `、${comments}条评论` : noComments ? "、暂无评论" : "";
      return `${subject}${total}获${likes}次点赞${tail}。`;
    }
    if (comments) return `${subject}${total}有${comments}条评论。`;
    return noComments ? `${subject}暂无评论。` : "";
  }

  // 结果末尾程序写入的来源后缀；补链接时单独复用它做局部替换。
  function renderSourceSuffix(payload) {
    const sourceUrl = sourceLink(payload?.source);
    return sourceUrl
      ? `（${platformLabel(payload?.source)} ${sourceUrl}）`
      : "（原帖已删除，内容据用户上传截图整理）";
  }

  function renderSummary(structured, payload) {
    const likes = readMetric(payload.interactions?.likes?.raw, payload.interactions?.likes?.value);
    const comments = readCommentMetric(payload);
    const engagement = renderEngagement({
      likes: likes?.value > 0 ? likes.text : "",
      comments: comments?.value > 0 ? comments.text : "",
      noComments: comments?.value === 0
    });

    const sourceUrl = sourceLink(payload?.source);
    const evidenceUrls = [...new Set([sourceUrl, cleanText(payload?.source?.url)].filter(Boolean))];
    const publishedDate = resolvePublishedDate(payload);
    let eventBody = stripUrls(structured.eventSummary, evidenceUrls);
    eventBody = withoutLeadingPublishDate(eventBody);
    const eventSummary = publishedDate?.display ? `${publishedDate.display}，${eventBody}` : eventBody;
    const opinionPoints = (structured.opinionPoints || [])
      .map((item) => withoutTrailingPunctuation(stripUrls(item, evidenceUrls)))
      .filter(Boolean);
    const opinions = opinionPoints.length ? `${opinionPoints.join("；")}。` : "";
    const sourceSuffix = renderSourceSuffix(payload);
    const paragraph = `${sentence(eventSummary)}${engagement}${opinions}${sourceSuffix}`;
    return `★ ${withoutTrailingPunctuation(structured.headline)}\n${paragraph}`;
  }

  function visionCacheKey(payload, config) {
    const urls = (payload.media?.images || []).slice(0, MAX_IMAGE_COUNT).map((item) => (
      item?.dataUrl ? `frame:${hashText(item.dataUrl)}` : stableImageUrl(item.url)
    ));
    return `vision:${platformLabel(payload?.source)}:${payload.source?.noteId}:${hashText(config.vision.baseUrl)}:${config.vision.model}:${promptCacheTag(config, "visionSystem")}:${hashText(JSON.stringify(urls))}`;
  }

  async function resolveVision(payload, config, visionApiKey, cache, emitProgress) {
    const images = (payload.media?.images || []).slice(0, MAX_IMAGE_COUNT);
    const key = visionCacheKey(payload, config);
    let items = [];
    let status = "no_images";

    if (images.length) {
      if (!cleanText(visionApiKey)) {
        status = "missing_key";
        emitProgress({ stage: "vision", percent: 62, detail: "未配置图片模型，已跳过图片识别" });
      } else if (cache[key]) {
        items = cache[key];
        status = "cached";
        emitProgress({ stage: "vision", percent: 62, detail: `已复用 ${images.length} 张图片的识别缓存` });
      } else {
        emitProgress({ stage: "vision", percent: 34, detail: `准备识别 ${images.length} 张图片` });
        try {
          for (let offset = 0; offset < images.length; offset += VISION_BATCH_SIZE) {
            const batch = images.slice(offset, offset + VISION_BATCH_SIZE);
            const batchItems = await analyzeVisionBatch(batch, offset, config, visionApiKey);
            items.push(...batchItems);
            emitProgress({
              stage: "vision",
              percent: 34 + Math.round(((offset + batch.length) / images.length) * 28),
              detail: `已识别 ${Math.min(offset + batch.length, images.length)} / ${images.length} 张图片`
            });
          }
          cache[key] = items;
          status = "analyzed";
        } catch {
          items = [];
          status = "failed";
          emitProgress({ stage: "vision", percent: 62, detail: "图片识别未完成，继续概括文字内容" });
        }
      }
    } else {
      emitProgress({ stage: "vision", percent: 62, detail: "当前帖文没有可识别的图片" });
    }

    return { key, items, status };
  }

  function emitPreparedVisionProgress(prepared, imageCount, emitProgress) {
    if (prepared.status === "missing_key") {
      emitProgress({ stage: "vision", percent: 62, detail: "未配置图片模型，已跳过图片识别" });
    } else if (prepared.status === "failed") {
      emitProgress({ stage: "vision", percent: 62, detail: "图片识别未完成，继续概括文字内容" });
    } else if (prepared.status === "no_images") {
      emitProgress({ stage: "vision", percent: 62, detail: "当前帖文没有可识别的图片" });
    } else if (prepared.status === "cached") {
      emitProgress({ stage: "vision", percent: 62, detail: `已复用 ${imageCount} 张图片的识别缓存` });
    } else {
      emitProgress({ stage: "vision", percent: 62, detail: `已在读取评论期间识别 ${imageCount} 张图片` });
    }
  }

  async function prepareVision(payload, rawConfig, rawSecrets, cache = {}, emitProgress = () => {}) {
    const { config, secrets } = resolveModels(rawConfig, rawSecrets);
    const visionApiKey = secrets.visionApiKey;
    const prepared = await resolveVision(payload, config, visionApiKey, cache, emitProgress);
    return { ...prepared, cache };
  }

  function textCacheKey(payload, config, vision) {
    const evidence = buildEvidence(payload, vision, config);
    return `text:${platformLabel(payload?.source)}:${payload.source?.noteId}:${hashText(config.text.baseUrl)}:${config.text.model}:${promptCacheTag(config, "textSystem")}:${hashText(JSON.stringify(evidence))}`;
  }

  async function summarize(
    payload,
    rawConfig,
    rawSecrets,
    cache = {},
    emitProgress = () => {},
    force = false,
    preparedVision = null
  ) {
    const { config, secrets } = resolveModels(rawConfig, rawSecrets);
    const textApiKey = secrets.textApiKey;
    const visionApiKey = secrets.visionApiKey;
    if (!textApiKey) throw new Error(`尚未配置${modelLabel(config, "text")} API Key，请先打开模型设置。`);

    const images = (payload.media?.images || []).slice(0, MAX_IMAGE_COUNT);
    const vKey = visionCacheKey(payload, config);
    let vision;

    if (preparedVision?.key === vKey && Array.isArray(preparedVision.items)) {
      vision = preparedVision.items.map((item, offset) => normalizeVisionItem(item, offset + 1));
      if (["analyzed", "cached"].includes(preparedVision.status)) cache[vKey] = vision;
      emitPreparedVisionProgress(preparedVision, images.length, emitProgress);
    } else {
      vision = (await resolveVision(payload, config, visionApiKey, cache, emitProgress)).items;
    }

    const tKey = textCacheKey(payload, config, vision);
    let structured = !force ? cache[tKey] : null;
    if (structured) {
      emitProgress({ stage: "text", percent: 88, detail: "已复用文字概括缓存" });
    } else {
      emitProgress({ stage: "text", percent: 68, detail: "文字模型正在整合正文、图片与评论" });
      structured = await createTextSummary(payload, vision, config, textApiKey);
      cache[tKey] = structured;
    }

    emitProgress({ stage: "done", percent: 94, detail: "概括已经生成" });
    return {
      text: renderSummary(structured, payload),
      structured,
      evidence: {
        topLevelComments: payload.commentExport?.extractedTopLevelCount || 0,
        visibleReplies: payload.commentExport?.visibleReplyCount || 0,
        imagesFound: payload.media?.images?.length || 0,
        imagesAnalyzed: vision.length,
        imagesSelected: selectVisionEvidence(vision).length,
        visionModel: vision.length ? config.vision.model : null,
        textModel: config.text.model
      },
      cache
    };
  }

  function sortPayloadsChronologically(payloads) {
    return payloads
      .map((payload, index) => ({ payload, index, date: resolvePublishedDate(payload) }))
      .sort((left, right) => {
        if (left.date?.iso && right.date?.iso) return left.date.iso.localeCompare(right.date.iso);
        if (left.date?.iso) return -1;
        if (right.date?.iso) return 1;
        return left.index - right.index;
      })
      .map((entry) => entry.payload);
  }

  function buildMergedEvidence(payloads, visions, config) {
    return {
      task: "merge_multiple_notes",
      postCount: payloads.length,
      posts: payloads.map((payload, index) => buildEvidence(payload, visions[index], config))
    };
  }

  async function createMergedSummary(payloads, visions, config, apiKey) {
    const evidence = buildMergedEvidence(payloads, visions, config);
    const prompts = resolvePrompts(config);
    const raw = await callChat({
      signal: config.signal,
      baseUrl: config.text.baseUrl,
      apiKey,
      model: config.text.model,
      messages: [
        { role: "system", content: prompts.mergeSystem },
        { role: "user", content: XhsPrompts.mergeEvidence(evidence) }
      ],
      temperature: 0.2
    });
    const parsed = parseJsonResponse(raw);
    if (!parsed || Array.isArray(parsed) || !cleanText(parsed.headline) || !cleanText(parsed.event_summary)) {
      throw new Error("文字模型返回结果缺少标题或事件概括。");
    }
    return {
      headline: cleanText(parsed.headline, 160).replace(/^★\s*/, ""),
      eventSummary: cleanText(parsed.event_summary, 2400),
      opinionPoints: parseOpinionPoints(parsed, evidence.posts.some((post) => post.comments.length > 0))
    };
  }

  // 合并结果的来源后缀：同一平台合并成一组链接，跨平台逐条标注平台。
  function renderMergedSourceSuffix(payloads) {
    const list = Array.isArray(payloads) ? payloads : [];
    const sources = [];
    let missingLinkCount = 0;
    for (const payload of list) {
      const url = sourceLink(payload?.source);
      if (url) sources.push({ platform: platformLabel(payload?.source), url });
      else missingLinkCount += 1;
    }
    const platformLabels = [...new Set(sources.map((source) => source.platform))];
    const sourcePrefix = platformLabels.length === 1 ? `${platformLabels[0]} ` : "";
    const sourceEntries = sources.map((source) => (
      platformLabels.length === 1 ? source.url : `${source.platform} ${source.url}`
    ));
    if (!sources.length) {
      return list.length > 1
        ? "（原帖均已删除，内容据用户上传截图整理）"
        : "（原帖已删除，内容据用户上传截图整理）";
    }
    if (missingLinkCount > 0) {
      return `（${sourcePrefix}${[...sourceEntries, `另${missingLinkCount}条原帖已删除`].join("；")}）`;
    }
    return `（${sourcePrefix}${sourceEntries.join("；")}）`;
  }

  function renderMergedSummary(structured, payloads) {
    // 模型拿到的证据仍是落地页长链，正文里两种链接都要剔掉
    const stripList = new Set();
    let likesTotal = 0;
    let likesKnown = 0;
    let commentsTotal = 0;
    let commentsKnown = 0;
    let commentsZero = 0;
    let earliest = null;

    for (const payload of payloads) {
      const url = sourceLink(payload?.source);
      for (const candidate of [url, cleanText(payload?.source?.url)]) {
        if (candidate) stripList.add(candidate);
      }
      const likes = payload.interactions?.likes?.value;
      if (Number.isFinite(likes) && likes > 0) {
        likesTotal += likes;
        likesKnown += 1;
      }
      const comments = readCommentMetric(payload);
      if (comments?.value > 0) {
        commentsTotal += comments.value;
        commentsKnown += 1;
      } else if (comments) {
        commentsZero += 1;
      }
      const date = resolvePublishedDate(payload);
      if (date?.iso && (!earliest || date.iso < earliest.iso)) earliest = date;
    }

    const engagement = renderEngagement({
      plural: payloads.length > 1,
      likes: likesKnown ? String(likesTotal) : "",
      comments: commentsKnown ? String(commentsTotal) : "",
      // 每条都确认没有评论才写「暂无评论」，有一条没读到就不下结论
      noComments: commentsZero > 0 && commentsZero === payloads.length
    });

    let eventBody = stripUrls(structured.eventSummary, stripList);
    eventBody = withoutLeadingPublishDate(eventBody);
    const eventSummary = earliest?.display ? `${earliest.display}，${eventBody}` : eventBody;
    const opinionPoints = (structured.opinionPoints || [])
      .map((item) => withoutTrailingPunctuation(cleanText(item)))
      .filter(Boolean);
    const opinions = opinionPoints.length ? `${opinionPoints.join("；")}。` : "";

    // 同一平台时沿用“（小红书 链接1；链接2）”的形式；跨平台混排时逐条标注来源平台。
    const sourceSuffix = renderMergedSourceSuffix(payloads);

    return `★ ${withoutTrailingPunctuation(structured.headline)}\n${sentence(eventSummary)}${engagement}${opinions}${sourceSuffix}`;
  }

  function mergedTextCacheKey(payloads, config, visions) {
    const evidence = buildMergedEvidence(payloads, visions, config);
    const ids = payloads
      .map((payload) => `${platformLabel(payload?.source)}:${payload.source?.noteId || payload.source?.screenshotId || "unknown"}`)
      .join(",");
    return `merge:${ids}:${hashText(config.text.baseUrl)}:${config.text.model}:${promptCacheTag(config, "mergeSystem")}:${hashText(JSON.stringify(evidence))}`;
  }

  async function summarizeMerged(
    payloads,
    rawConfig,
    rawSecrets,
    cache = {},
    emitProgress = () => {},
    force = false
  ) {
    if (!Array.isArray(payloads) || !payloads.length) {
      throw new Error("合并概括里还没有帖文，请先加入帖文或上传截图。");
    }
    const { config, secrets } = resolveModels(rawConfig, rawSecrets);
    const textApiKey = secrets.textApiKey;
    const visionApiKey = secrets.visionApiKey;
    if (!textApiKey) throw new Error(`尚未配置${modelLabel(config, "text")} API Key，请先打开模型设置。`);

    const ordered = sortPayloadsChronologically(payloads);
    const visions = [];
    let imagesFound = 0;
    let imagesAnalyzed = 0;
    let imagesSelected = 0;
    let visionModelUsed = false;

    for (let index = 0; index < ordered.length; index += 1) {
      const payload = ordered[index];
      imagesFound += payload.media?.images?.length || 0;
      if (payload.source?.origin === "user_screenshot") {
        visions.push([]);
        continue;
      }
      const percentBase = 30 + Math.round(((index + 0.5) / ordered.length) * 30);
      const resolved = await resolveVision(payload, config, visionApiKey, cache, (progress) => {
        emitProgress({
          stage: "vision",
          percent: percentBase,
          detail: `帖文 ${index + 1}/${ordered.length}：${progress.detail || "正在识别图片"}`
        });
      });
      visions.push(resolved.items);
      imagesAnalyzed += resolved.items.length;
      imagesSelected += selectVisionEvidence(resolved.items).length;
      if (resolved.items.length) visionModelUsed = true;
    }

    const tKey = mergedTextCacheKey(ordered, config, visions);
    let structured = !force ? cache[tKey] : null;
    if (structured) {
      emitProgress({ stage: "text", percent: 88, detail: "已复用合并概括缓存" });
    } else {
      emitProgress({
        stage: "text",
        percent: 68,
        detail: `文字模型正在整合 ${ordered.length} 条帖文的正文、图片与评论`
      });
      structured = await createMergedSummary(ordered, visions, config, textApiKey);
      cache[tKey] = structured;
    }

    emitProgress({ stage: "done", percent: 94, detail: "合并概括已经生成" });
    const totalTopLevel = ordered.reduce(
      (sum, payload) => sum + (payload.commentExport?.extractedTopLevelCount || 0), 0
    );
    const totalReplies = ordered.reduce(
      (sum, payload) => sum + (payload.commentExport?.visibleReplyCount || 0), 0
    );
    return {
      text: renderMergedSummary(structured, ordered),
      structured,
      evidence: {
        postCount: ordered.length,
        posts: ordered.map((payload) => ({
          noteId: payload.source?.noteId || null,
          origin: payload.source?.origin === "user_screenshot" ? "user_screenshot" : "live_page"
        })),
        topLevelComments: totalTopLevel,
        visibleReplies: totalReplies,
        imagesFound,
        imagesAnalyzed,
        imagesSelected,
        visionModel: visionModelUsed ? config.vision.model : null,
        textModel: config.text.model
      },
      cache
    };
  }

  async function testTextTarget(target, apiKey) {
    const answer = await callChat({
      baseUrl: target.baseUrl,
      apiKey,
      model: target.model,
      messages: [{ role: "user", content: XhsPrompts.connectionTest }],
      temperature: 0,
      timeoutMs: 45000
    });
    return cleanText(answer, 80) || "连接成功";
  }

  // 发一张纯红色小图，要求只回答颜色：答出红色才算能看图。不支持图片的模型通常直接报错，
  // 也有接口静默丢掉图片照常作答，所以还要核对答案。
  async function testVisionTarget(target, apiKey) {
    const answer = cleanText(await callChat({
      baseUrl: target.baseUrl,
      apiKey,
      model: target.model,
      messages: [{
        role: "user",
        content: [
          { type: "image_url", image_url: { url: VISION_TEST_IMAGE } },
          { type: "text", text: XhsPrompts.visionConnectionTest }
        ]
      }],
      temperature: 0,
      timeoutMs: 45000
    }), 80);
    if (!/红|red/i.test(answer)) {
      throw new Error(`模型没有认出测试图片${answer ? `（回答：${answer}）` : ""}，可能不支持图片输入。`);
    }
    return answer;
  }

  // provider：text / vision 测单项（分开模式）；shared 先测文字再测图片，图片失败不算整体失败，
  // 由设置页提示改为分开配置。
  async function testProvider(provider, rawConfig, rawSecrets) {
    const { config, secrets } = resolveModels(rawConfig, rawSecrets);
    if (provider === "shared") {
      if (!secrets.textApiKey) throw new Error("请先填写模型 API Key。");
      const textDetail = await testTextTarget(config.text, secrets.textApiKey);
      try {
        const visionDetail = await testVisionTarget(config.vision, secrets.visionApiKey);
        return { ok: true, detail: textDetail, vision: { ok: true, detail: visionDetail } };
      } catch (error) {
        return { ok: true, detail: textDetail, vision: { ok: false, error: error?.message || "图片识别测试失败。" } };
      }
    }
    const isVision = provider === "vision";
    const apiKey = isVision ? secrets.visionApiKey : secrets.textApiKey;
    if (!apiKey) throw new Error(`请先填写${isVision ? "图片" : "文字"}模型 API Key。`);
    const detail = isVision
      ? await testVisionTarget(config.vision, apiKey)
      : await testTextTarget(config.text, apiKey);
    return { ok: true, detail };
  }

  globalThis.XhsAi = {
    DEFAULT_CONFIG,
    normalizeConfig,
    effectiveConfig,
    effectiveSecrets,
    resolveModels,
    modelLabel,
    normalizePromptOverrides,
    resolvePrompts,
    promptCacheTag,
    validateConfig,
    parseJsonResponse,
    imageToDataUrl,
    platformLabel,
    resolvePublishedDate,
    normalizeVisionItem,
    selectVisionEvidence,
    renderSummary,
    renderSourceSuffix,
    prepareVision,
    summarize,
    testProvider,
    parseEngagementCount,
    buildScreenshotPayload,
    screenshotDateNotice,
    analyzeScreenshots,
    screenshotTimeoutMs,
    visionCacheKey,
    textCacheKey,
    mergedTextCacheKey,
    sortPayloadsChronologically,
    buildEvidence,
    renderMergedSummary,
    renderMergedSourceSuffix,
    summarizeMerged,
    CANCELLED_MESSAGE,
    cancelledError,
    throwIfCancelled
  };
})();
