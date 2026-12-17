// 岛仔「Codex 红绿灯」状态页插件（owner: status）
// 数据来自「Codex 红绿灯」Windows 版 0.3.0+ 自带的本机只读接口
// GET http://127.0.0.1:17368/v1/status（source.read: loopback）。
// refresh 每次从头运行，跨次记住的内容一律写进返回的 storage。

const W = 387;                      // 画布内容宽度
const H_MULTI = 236;                // 四灯样式高度
const H_SINGLE = 214;               // 单灯样式高度

const BLUE = "#4C8DF6";             // 等你确认
const YELLOW = "#F5B942";           // 正在干活
const GREEN = "#34C76F";            // 可以验收
const RED = "#EF5B5B";              // 任务出错 / 中断 / 应用未运行
const WARN = "#F0A020";

const LIGHT_LABELS = ["等你确认", "正在干活", "可以验收", "异常"];
const LIGHT_COLORS = [BLUE, YELLOW, GREEN, RED];

const DONE_STALE_SECONDS = 660;     // 绿灯 10 分钟自动熄灭，留 60 秒余量
const STALE_STATE_SECONDS = 3600;   // 工作 / 等待态超过 1 小时只提示不过期

const VERDICTS = {
    waiting: { light: 0, title: "等你确认", state: "paused", pin: "等你确认" },
    working: { light: 1, title: "正在干活", state: "running", pin: "干活中" },
    done: { light: 2, title: "可以验收", state: "succeeded", pin: "可验收" },
    error: { light: 3, title: "任务出错", state: "error", pin: "出错了" },
    aborted: { light: 3, title: "任务已中断", state: "error", pin: "已中断" },
    quit: { light: 3, title: "应用已退出", state: "offline", pin: "已退出" },
    offline: { light: 3, title: "应用未运行", state: "offline", pin: "未运行" },
    idle: { light: -1, title: "空闲", state: "idle", pin: "空闲" },
    unconfigured: { light: -1, title: "未授权状态地址", state: "offline", pin: "" },
    invalid: { light: -1, title: "状态数据无效", state: "error", pin: "" }
};

// 只翻译白名单里的事件；未知事件不把原始字符串直接展示出来
const EVENT_TEXT = {
    UserPromptSubmit: "已提交新的提问",
    PreToolUse: "正在执行工具",
    PermissionRequest: "等待权限确认",
    Stop: "本轮已完成",
    SubagentStop: "子任务已完成",
    "desktop-task-started": "新任务已开始",
    "desktop-task-active": "任务进行中",
    "desktop-plan-awaiting-approval": "等待计划确认",
    "desktop-permission-request": "等待权限确认",
    "desktop-user-input-request": "等待你补充输入",
    "desktop-user-input-pending": "等待你补充输入",
    "desktop-task-complete": "任务已完成",
    "desktop-task-error": "任务出错",
    "desktop-turn-aborted": "已停止本轮任务",
    "app-start": "应用已启动",
    "auto-idle": "绿灯超时自动熄灭",
    manual: "手动测试"
};

const ERROR_TEXT = {
    usage_limit_exceeded: "额度已用完",
    rate_limit_exceeded: "请求过于频繁",
    http_5xx: "服务暂时不可用",
    timeout: "请求超时",
    context_length_exceeded: "上下文超出上限",
    task_error: "任务执行出错"
};

const AUTH_HINT = "在「设置 → 插件 → 已安装 → 授权数据源」确认状态地址";

// ---------- 基础 ----------

function num(value) {
    if (typeof value === "number" && isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (isFinite(parsed)) return parsed;
    }
    return null;
}

function flag(value, fallback) {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
        const text = value.trim().toLowerCase();
        if (text === "true" || text === "1" || text === "on" || text === "yes") return true;
        if (text === "false" || text === "0" || text === "off" || text === "no") return false;
    }
    return fallback;
}

function clamp(value, low, high) {
    return value < low ? low : value > high ? high : value;
}

function clean(value, max) {
    return String(value === undefined || value === null ? "" : value)
        .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function short(value, max) {
    const text = clean(value, max + 1);
    if (text.length <= max) return text;
    return text.slice(0, Math.max(1, max - 1)) + "…";
}

function isWide(ch) {
    const code = ch.codePointAt(0);
    return code >= 0x1100 && (
        code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x1f300 && code <= 0x1faff)
    );
}

function textWidth(text, size) {
    const chars = Array.from(String(text === undefined || text === null ? "" : text));
    let width = 0;
    for (let i = 0; i < chars.length; i += 1) {
        width += isWide(chars[i]) ? size : size * 0.56;
    }
    return width;
}

// 按估算宽度裁到 maxWidth，超出用省略号
function fit(text, maxWidth, size) {
    const chars = Array.from(String(text === undefined || text === null ? "" : text));
    let width = 0;
    let out = "";
    for (let i = 0; i < chars.length; i += 1) {
        const step = isWide(chars[i]) ? size : size * 0.56;
        if (width + step > maxWidth && out.length > 0) {
            return (out.length > 2 ? out.slice(0, -1) : out) + "…";
        }
        width += step;
        out += chars[i];
    }
    return out;
}

function pad2(value) {
    return value < 10 ? "0" + value : String(value);
}

// 沙箱里 Date 的本地方法返回 UTC；宿主给了 tz.offset_minutes 就用它。
function tzOffsetMinutes(tz) {
    if (tz && typeof tz === "object") {
        const value = num(tz.offset_minutes);
        if (value !== null) return value;
    }
    const off = -new Date().getTimezoneOffset();
    return isFinite(off) ? off : 480;
}

function clockText(sec, offsetMinutes) {
    let total = Math.floor(sec + offsetMinutes * 60);
    if (total < 0) total = 0;
    total = total % 86400;
    const hh = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    return pad2(hh) + ":" + pad2(mm) + ":" + pad2(ss);
}

function formatAge(nowSec, updatedAt) {
    const diff = nowSec - updatedAt;
    if (diff < 12) return "刚刚";
    if (diff < 60) return diff + " 秒前";
    if (diff < 3600) return Math.floor(diff / 60) + " 分钟前";
    if (diff < 86400) return Math.floor(diff / 3600) + " 小时前";
    return Math.floor(diff / 86400) + " 天前";
}

function errorText(code) {
    return ERROR_TEXT[code] || "任务出错了";
}

// ---------- 读状态 ----------

function staticView(verdict, detail) {
    const meta = VERDICTS[verdict];
    return {
        verdict: verdict,
        light: meta.light,
        title: meta.title,
        statusState: meta.state,
        pin: meta.pin,
        detail: detail,
        updatedAt: null,
        updatedText: "",
        clock: "",
        signature: "",
        noticeKind: ""
    };
}

function readyView(verdict, detail, updatedAt, event, errorCode, noticeKind) {
    const meta = VERDICTS[verdict];
    // 同一份状态（同样的 verdict / 时间 / 错误码）只提醒一次
    const signature = verdict + ":" + updatedAt + (errorCode ? ":" + errorCode : "");
    return {
        verdict: verdict,
        light: meta.light,
        title: meta.title,
        statusState: meta.state,
        pin: meta.pin,
        detail: detail,
        updatedAt: updatedAt,
        event: event,
        errorCode: errorCode,
        updatedText: "",
        clock: "",
        signature: signature,
        noticeKind: noticeKind || ""
    };
}

function parseStatus(source, nowMs, offsetMinutes) {
    const nowSec = Math.floor(nowMs / 1000);
    if (!source || typeof source !== "object") return staticView("unconfigured", AUTH_HINT);

    const sourceState = String(source.status || "").toLowerCase();
    if (sourceState === "unconfigured") return staticView("unconfigured", AUTH_HINT);
    // 地址读不到：授权地址就是红绿灯应用自己的服务，所以按“应用未运行 / 已退出”亮红灯
    if (sourceState !== "ready") {
        return staticView("offline", "请启动 Codex 红绿灯 0.3.0 或更新版本，并核对端口");
    }
    if (typeof source.text !== "string" || source.text.trim() === "") {
        return staticView("invalid", "读到空内容，请确认 Codex 红绿灯版本");
    }

    let raw;
    try {
        raw = JSON.parse(source.text);
    } catch (error) {
        return staticView("invalid", "状态数据不是有效的 JSON，请确认 Codex 红绿灯版本");
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.ok === false) {
        return staticView("invalid", "状态数据格式不符，请确认 Codex 红绿灯版本");
    }

    const state = String(raw.state || "").toLowerCase();
    if (["working", "waiting", "done", "idle", "quit"].indexOf(state) < 0) {
        return staticView("invalid", "状态字段无法识别，请确认 Codex 红绿灯版本");
    }
    const updatedAt = num(raw.updated_at);
    if (updatedAt === null || updatedAt <= 0) {
        return staticView("invalid", "状态数据缺少有效时间，请稍后重试");
    }
    if (updatedAt > nowSec + 60) {
        return staticView("invalid", "状态时间超前于本机时间，请检查系统时钟");
    }

    let errorCode = clean(raw.error_code, 40).toLowerCase();
    if (errorCode && !/^[a-z0-9_]{1,40}$/.test(errorCode)) errorCode = "task_error";
    const event = clean(raw.event, 60);

    let verdict = "idle";
    let detail = "没有正在进行的任务";
    let noticeKind = "";

    if (errorCode) {
        verdict = "error";
        detail = errorText(errorCode) + "（" + errorCode + "）";
        noticeKind = "error";
    } else if (state === "idle" && event === "desktop-turn-aborted") {
        verdict = "aborted";
        detail = "本轮任务已停止";
    } else if (state === "quit") {
        verdict = "quit";
        detail = "Codex 红绿灯已退出，请重新启动";
    } else if (state === "waiting") {
        verdict = "waiting";
        detail = EVENT_TEXT[event] || "等待你的确认";
        noticeKind = "waiting";
    } else if (state === "working") {
        verdict = "working";
        detail = EVENT_TEXT[event] || "任务进行中";
    } else if (state === "done") {
        if (nowSec - updatedAt > DONE_STALE_SECONDS) {
            // 参考应用 10 分钟自动写 idle；超时还没变，说明应用可能没在跑
            verdict = "idle";
            detail = "绿灯已超过 10 分钟，应用可能未运行";
        } else {
            verdict = "done";
            detail = EVENT_TEXT[event] || "任务已完成";
            noticeKind = "done";
        }
    } else {
        verdict = "idle";
        detail = EVENT_TEXT[event] || "没有正在进行的任务";
    }

    if ((verdict === "working" || verdict === "waiting") && nowSec - updatedAt > STALE_STATE_SECONDS) {
        detail = detail + "（超过 1 小时未更新，可能已过期）";
    }

    const view = readyView(verdict, detail, Math.floor(updatedAt), event, errorCode, noticeKind);
    view.clock = clockText(updatedAt, offsetMinutes);
    view.updatedText = formatAge(nowSec, updatedAt);
    return view;
}

// ---------- 状态页 ----------

function hidesDetail(view, settings) {
    if (settings.show_event !== false) return false;
    return view.verdict === "waiting" || view.verdict === "working" ||
        view.verdict === "done" || view.verdict === "idle";
}

function buildStatus(view, settings) {
    const out = { state: view.statusState, label: view.title };
    if (!hidesDetail(view, settings) && view.detail) out.summary = short(view.detail, 120);
    if (view.updatedAt !== null) out.observed_at = view.updatedAt;
    return out;
}

function titleColor(view) {
    if (view.light >= 0) return LIGHT_COLORS[view.light];
    if (view.verdict === "unconfigured" || view.verdict === "invalid") return "$muted";
    return "$text";
}

function buildCanvas(view, settings) {
    const single = settings.light_style === "single";
    const height = single ? H_SINGLE : H_MULTI;
    const lit = view.light;
    const color = lit >= 0 ? LIGHT_COLORS[lit] : "$muted";
    const detail = hidesDetail(view, settings) ? "" : view.detail;
    const footer = view.updatedAt !== null
        ? "更新于 " + view.updatedText + " · " + view.clock
        : "";
    const nodes = [];

    nodes.push({ rect: [0, 0, W, height], r: 18, fill: "$card" });

    // 顶部：标题 + 多久之前更新
    nodes.push({ text: "Codex 状态", at: [18, 27], size: 11, fill: "$muted" });
    if (view.updatedAt !== null) {
        nodes.push({
            text: fit(view.updatedText + "更新", 150, 10),
            at: [W - 18, 27], size: 10, fill: "$dim", align: "right", max_width: 150
        });
    }

    if (single) {
        // 单灯：居中一盏大灯，只亮当前状态
        nodes.push({ circle: [W / 2, 82, 27], fill: "$track" });
        if (lit >= 0) {
            nodes.push({
                id: "lamp", circle: [W / 2, 82, 19], fill: color, glow: true,
                loop: { kind: "pulse", period_ms: 1600 }
            });
        }
        nodes.push({
            text: fit(view.title, 340, 19), at: [W / 2, 142], size: 19, weight: 700,
            fill: titleColor(view), align: "center", max_width: 340
        });
        if (detail) {
            nodes.push({
                text: fit(detail, 340, 11), at: [W / 2, 164], size: 11, fill: "$muted",
                align: "center", max_width: 340
            });
        }
        if (footer) {
            nodes.push({ text: fit(footer, 351, 9.5), at: [18, 198], size: 9.5, fill: "$dim", max_width: 351 });
        }
        return { height: height, nodes: nodes };
    }

    // 四灯：蓝 / 黄 / 绿 / 红 横向一排
    const centers = [62, 149, 237, 324];
    for (let i = 0; i < LIGHT_LABELS.length; i += 1) {
        const cx = centers[i];
        const on = lit === i;
        nodes.push({ circle: [cx, 78, 15], fill: "$track" });
        if (on) {
            nodes.push({
                id: "lamp-" + i, circle: [cx, 78, 10], fill: LIGHT_COLORS[i], glow: true,
                loop: { kind: "pulse", period_ms: 1600 }
            });
        }
        nodes.push({
            text: LIGHT_LABELS[i], at: [cx, 112], size: 10.5, weight: on ? 700 : 400,
            fill: on ? LIGHT_COLORS[i] : "$dim", align: "center", max_width: 82
        });
    }

    nodes.push({
        text: fit(view.title, 351, 21), at: [18, 160], size: 21, weight: 700,
        fill: titleColor(view), max_width: 351
    });
    if (detail) {
        nodes.push({ text: fit(detail, 351, 11), at: [18, 186], size: 11, fill: "$muted", max_width: 351 });
    }
    if (footer) {
        nodes.push({ text: fit(footer, 351, 9.5), at: [18, 222], size: 9.5, fill: "$dim", max_width: 351 });
    }
    return { height: height, nodes: nodes };
}

// ---------- 岛上常驻位 ----------

function buildPinned(view, settings) {
    if (!view.pin) return null;

    const single = settings.light_style === "single";
    const lit = view.light;
    const color = lit >= 0 ? LIGHT_COLORS[lit] : "$muted";
    const nodes = [];
    let textX = 51;

    if (single) {
        nodes.push({ circle: [9, 11, 5], fill: lit >= 0 ? color : "$track" });
        textX = 20;
    } else {
        for (let i = 0; i < 4; i += 1) {
            nodes.push({
                circle: [8 + i * 11, 11, 3.2],
                fill: lit === i ? LIGHT_COLORS[i] : "$track"
            });
        }
        textX = 51;
    }

    const room = 156 - textX - 6;
    const label = fit(view.pin, room, 11.5);
    const width = clamp(Math.ceil(textX + textWidth(label, 11.5) + 6), 30, 156);
    nodes.push({
        text: label, at: [textX, 15.5], size: 11.5, weight: 600, fill: color,
        max_width: Math.max(20, Math.floor(width - textX - 4))
    });

    return { canvas: { width: width, nodes: nodes } };
}

// ---------- 提醒 ----------

function buildNotice(view, settings, storage) {
    const kind = view.noticeKind;
    if (!kind || !view.signature) return null;
    const seen = typeof storage.seen === "string" ? storage.seen : "";
    // 第一次读到状态只建立基线，不补发历史提醒
    if (!seen) return null;
    if (seen === view.signature) return null;
    if (kind === "waiting" && settings.notify_waiting === false) return null;
    if (kind === "done" && settings.notify_done === false) return null;
    if (kind === "error" && settings.notify_error === false) return null;

    const title = kind === "waiting"
        ? "Codex 等你确认"
        : kind === "done" ? "Codex 可以验收" : "Codex 任务出错";
    const body = short(view.detail, 80) + " · " + view.clock;
    return {
        id: "codex-light:" + kind + ":" + view.updatedAt + (kind === "error" ? ":" + view.errorCode : ""),
        title: title,
        body: short(body, 120)
    };
}

// ---------- 入口 ----------

function readSettings(input) {
    const raw = input && input.settings && typeof input.settings === "object" ? input.settings : {};
    return {
        light_style: raw.light_style === "single" ? "single" : "multi",
        notify_waiting: flag(raw.notify_waiting, true),
        notify_done: flag(raw.notify_done, true),
        notify_error: flag(raw.notify_error, true),
        show_event: flag(raw.show_event, true)
    };
}

function refresh(input) {
    const data = input || {};
    const settings = readSettings(data);
    const storage = data.storage && typeof data.storage === "object" ? data.storage : {};
    const nowMs = num(data.now) || Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const offsetMinutes = tzOffsetMinutes(data.tz);

    const view = parseStatus(data.source, nowMs, offsetMinutes);
    const notice = buildNotice(view, settings, storage);

    const seen = typeof storage.seen === "string" ? storage.seen : "";
    const nextSeen = view.signature || seen;

    const result = {
        status: buildStatus(view, settings),
        canvas: buildCanvas(view, settings),
        pinned: buildPinned(view, settings),
        storage: { v: 1, seen: nextSeen }
    };
    if (notice) result.notice = notice;
    return result;
}