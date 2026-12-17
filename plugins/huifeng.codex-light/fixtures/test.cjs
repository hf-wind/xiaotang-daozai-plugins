const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sdk = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8"), sdk);

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "plugin.json"), "utf8"));

const BLUE = "#4C8DF6";
const YELLOW = "#F5B942";
const GREEN = "#34C76F";
const RED = "#EF5B5B";

const NOW = 1797506000000;
const NOW_SEC = Math.floor(NOW / 1000);
const TZ = { name: "Asia/Shanghai", offset_minutes: 480 };

const run = input => JSON.parse(JSON.stringify(sdk.refresh(input)));
const body = (overrides = {}) => JSON.stringify({
    ok: true,
    protocolVersion: 1,
    appVersion: "0.3.0",
    state: "idle",
    event: "app-start",
    updated_at: NOW_SEC - 5,
    error_code: null,
    server_time: NOW_SEC,
    ...overrides
});
const ready = (overrides = {}) => ({ status: "ready", text: body(overrides) });
const lampIds = out => out.canvas.nodes.filter(n => typeof n.id === "string" && n.id.indexOf("lamp") === 0);
const litColor = out => {
    const lamps = lampIds(out);
    return lamps.length ? lamps[0].fill : "";
};

test("清单字段符合独立状态页 + 回环 5 秒要求", () => {
    assert.equal(manifest.id, "huifeng.codex-light");
    assert.equal(manifest.owner, "status");
    assert.equal(manifest.api, 1);
    assert.equal(manifest.runtime, "js");
    assert.equal(manifest.entry, "main.js");
    assert.equal(manifest.cover, "cover.png");
    assert.deepEqual(manifest.permissions, { "source.read": "loopback" });
    assert.equal(manifest.loopbackDefaultUrl, "http://127.0.0.1:17368/v1/status");
    assert.equal(manifest.refreshSeconds, 5);
    for (const cap of ["status.page", "status.canvas", "island.pinned", "notice", "timer", "storage", "settings"]) {
        assert.ok(manifest.capabilities.includes(cap), "缺少能力 " + cap);
    }
    assert.equal(manifest.settings.length, 5);
    assert.equal(manifest.statusLayout.components[0].type, "canvas");
});

test("未授权：提示授权地址，不亮灯，不显示常驻位", () => {
    const out = run({ now: NOW, tz: TZ, source: { status: "unconfigured" } });
    assert.equal(out.status.state, "offline");
    assert.equal(out.status.label, "未授权状态地址");
    assert.equal(out.pinned, null);
    assert.equal(out.notice, undefined);
    assert.equal(lampIds(out).length, 0);
});

test("应用未运行：红灯 + 未运行常驻词", () => {
    const out = run({ now: NOW, tz: TZ, source: { status: "offline" } });
    assert.equal(out.status.state, "offline");
    assert.equal(out.status.label, "应用未运行");
    assert.equal(litColor(out), RED);
    const pin = out.pinned.canvas.nodes.find(n => n.text);
    assert.equal(pin.text, "未运行");
});

test("等你确认是蓝灯（不是红灯），状态为 paused", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "waiting", event: "PermissionRequest" }) });
    assert.equal(out.status.state, "paused");
    assert.equal(out.status.label, "等你确认");
    assert.equal(litColor(out), BLUE);
    assert.equal(out.notice, undefined, "第一次读到只建立基线");
});

test("正在干活是黄灯", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "working", event: "desktop-task-active" }) });
    assert.equal(out.status.state, "running");
    assert.equal(out.status.label, "正在干活");
    assert.equal(litColor(out), YELLOW);
    assert.equal(out.status.summary, "任务进行中");
});

test("可以验收是绿灯，并从上一状态发一次提醒", () => {
    const first = run({ now: NOW - 10000, tz: TZ, source: ready({ state: "waiting", event: "PermissionRequest", updated_at: NOW_SEC - 20 }) });
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "done", event: "Stop", updated_at: NOW_SEC - 2 }),
        storage: first.storage
    });
    assert.equal(out.status.state, "succeeded");
    assert.equal(out.status.label, "可以验收");
    assert.equal(litColor(out), GREEN);
    assert.ok(out.notice, "从等待变成完成应提醒");
    assert.equal(out.notice.title, "Codex 可以验收");
    assert.equal(out.notice.id, "codex-light:done:" + (NOW_SEC - 2));

    const again = run({ now: NOW + 5000, tz: TZ, source: ready({ state: "done", event: "Stop", updated_at: NOW_SEC - 2 }), storage: out.storage });
    assert.equal(again.notice, undefined, "同一份状态不重复提醒");
});

test("任务出错（额度）：红灯 + 说明 + 错误提醒", () => {
    const first = run({ now: NOW - 10000, tz: TZ, source: ready({ state: "working", event: "desktop-task-active", updated_at: NOW_SEC - 30 }) });
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "done", event: "desktop-task-error", error_code: "usage_limit_exceeded", updated_at: NOW_SEC - 3 }),
        storage: first.storage
    });
    assert.equal(out.status.state, "error");
    assert.equal(out.status.label, "任务出错");
    assert.match(out.status.summary, /额度已用完/);
    assert.equal(litColor(out), RED);
    assert.equal(out.notice.title, "Codex 任务出错");
});

test("任务出错（502）显示服务暂时不可用", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "done", event: "desktop-task-error", error_code: "http_5xx" }) });
    assert.equal(out.status.label, "任务出错");
    assert.match(out.status.summary, /服务暂时不可用/);
    assert.equal(litColor(out), RED);
});

test("任务中断：红灯，但不主动提醒", () => {
    const first = run({ now: NOW - 10000, tz: TZ, source: ready({ state: "working", event: "desktop-task-active", updated_at: NOW_SEC - 30 }) });
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "idle", event: "desktop-turn-aborted", updated_at: NOW_SEC - 2 }),
        storage: first.storage
    });
    assert.equal(out.status.state, "error");
    assert.equal(out.status.label, "任务已中断");
    assert.equal(litColor(out), RED);
    assert.equal(out.notice, undefined);
});

test("应用已退出：红灯", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "quit", event: "manual" }) });
    assert.equal(out.status.state, "offline");
    assert.equal(out.status.label, "应用已退出");
    assert.equal(litColor(out), RED);
});

test("空闲：全暗，常驻位显示空闲", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "idle", event: "app-start" }) });
    assert.equal(out.status.state, "idle");
    assert.equal(out.status.label, "空闲");
    assert.equal(lampIds(out).length, 0);
    const pin = out.pinned.canvas.nodes.find(n => n.text);
    assert.equal(pin.text, "空闲");
});

test("坏 JSON / 非法 state / 超前时间都是无效数据，不显示常驻位", () => {
    const cases = [
        { status: "ready", text: "{" },
        ready({ state: "zzz" }),
        ready({ updated_at: NOW_SEC + 600 })
    ];
    for (const source of cases) {
        const out = run({ now: NOW, tz: TZ, source });
        assert.equal(out.status.state, "error");
        assert.equal(out.status.label, "状态数据无效");
        assert.equal(out.pinned, null);
        assert.equal(lampIds(out).length, 0);
    }
});

test("绿灯超过 10 分钟未更新：按空闲展示并提示应用可能未运行", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "done", event: "Stop", updated_at: NOW_SEC - 700 }) });
    assert.equal(out.status.state, "idle");
    assert.match(out.status.summary, /应用可能未运行/);
});

test("工作态超过 1 小时：保持黄灯并标注可能已过期", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "working", event: "PreToolUse", updated_at: NOW_SEC - 7200 }) });
    assert.equal(out.status.state, "running");
    assert.equal(litColor(out), YELLOW);
    assert.match(out.status.summary, /可能已过期/);
});

test("单灯样式只画一盏灯，常驻位更短", () => {
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "working", event: "PreToolUse" }),
        settings: { light_style: "single" }
    });
    assert.equal(lampIds(out).length, 1);
    assert.equal(litColor(out), YELLOW);
    const circles = out.canvas.nodes.filter(n => n.circle);
    assert.equal(circles.length, 2, "一个灯槽 + 一个亮灯");

    const multi = run({ now: NOW, tz: TZ, source: ready({ state: "working", event: "PreToolUse" }) });
    assert.ok(out.pinned.canvas.width < multi.pinned.canvas.width, "单灯常驻位应更短");
    assert.equal(lampIds(multi).length, 1, "四灯样式也只亮一盏");
    assert.equal(multi.canvas.nodes.filter(n => n.circle).length, 5, "四个灯槽 + 一个亮灯");
});

test("关闭提醒开关后不发对应提醒", () => {
    const first = run({ now: NOW - 10000, tz: TZ, source: ready({ state: "waiting", event: "PermissionRequest", updated_at: NOW_SEC - 30 }) });
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "done", event: "Stop", updated_at: NOW_SEC - 2 }),
        storage: first.storage,
        settings: { notify_done: "false" }
    });
    assert.equal(out.notice, undefined);
});

test("关闭状态说明后画布与摘要不显示事件", () => {
    const out = run({
        now: NOW, tz: TZ,
        source: ready({ state: "working", event: "PreToolUse" }),
        settings: { show_event: "false" }
    });
    assert.equal(out.status.summary, undefined);
    const texts = out.canvas.nodes.filter(n => n.text).map(n => n.text);
    assert.ok(!texts.includes("正在执行工具"));
});

test("常驻位与画布的尺寸在上限内", () => {
    const out = run({ now: NOW, tz: TZ, source: ready({ state: "waiting", event: "PermissionRequest" }) });
    assert.ok(out.canvas.height >= 40 && out.canvas.height <= 360);
    assert.ok(out.pinned.canvas.width >= 1 && out.pinned.canvas.width <= 156);
    assert.ok(out.pinned.canvas.nodes.length <= 60);
    assert.ok(Buffer.byteLength(JSON.stringify(out)) < 16 * 1024);
});