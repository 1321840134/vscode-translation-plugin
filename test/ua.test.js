// 对齐参考插件 v3.9.5 的 UA 策略（Http.getUserAgent）与 Bing 请求 UA（#6509）
const test = require('node:test');
const assert = require('node:assert');
const { install } = require('./helpers/stub.js');
install();

const { getUserAgent, CHROMIUM_FULL_VERSION } = require('../out/ua.js');

test('getUserAgent：默认含 Chrome / Safari / Edge 标识，Chromium 主版本与常量一致', () => {
    const ua = getUserAgent();
    const major = CHROMIUM_FULL_VERSION.split('.')[0];
    assert.ok(ua.startsWith('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)'), ua);
    assert.ok(ua.includes(`Chrome/${major}.0.0.0`), '应含 Chrome 标识');
    assert.ok(ua.includes('Safari/537.36'), '应含 Safari 标识');
    assert.ok(ua.endsWith(`Edg/${major}.0.0.0`), '默认应以 Edge 标识结尾');
    assert.strictEqual(CHROMIUM_FULL_VERSION, '159.0.8154.59', '对齐参考插件 v3.9.5 DEFAULT_CHROMIUM_VERSION');
});

test('getUserAgent：includeEdge=false 时不带 Edge 标识，其余标识保留', () => {
    const ua = getUserAgent({ includeEdge: false });
    assert.ok(!ua.includes('Edg/'), 'Bing 请求 UA 不得带 Edg/（#6509：会触发 Bing 翻译 403）');
    assert.ok(ua.includes('Chrome/'), '应保留 Chrome 标识');
    assert.ok(ua.endsWith('Safari/537.36'), '应保留 Safari 标识');
    assert.ok(getUserAgent({ includeChrome: false }).includes('Edg/'), '可单独去掉 Chrome');
    assert.ok(!getUserAgent({ includeSafari: false }).includes('Safari'), '可单独去掉 Safari');
    assert.strictEqual(
        getUserAgent({ includeChrome: false, includeSafari: false, includeEdge: false }),
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)'
    );
});

test('Bing 请求 UA：翻译页/翻译/词典全部使用不带 Edge 标识的 UA（对齐 BingTranslator.setUserAgent(includeEdge=false)）', () => {
    const { BING_UA } = require('../out/bing.js');
    assert.ok(!BING_UA.includes('Edg/'), 'BING_UA 不得带 Edg/');
    assert.ok(BING_UA.includes('Chrome/159.0.0.0'), 'Chromium 主版本应为 159');
    // 源码层面确认 bing.ts 内所有请求均引用 BING_UA，无硬编码的其他 UA
    const src = require('node:fs').readFileSync(require.resolve('../src/bing.ts'), 'utf8');
    const uaLines = src.split('\n').filter(l => l.includes('User-Agent'));
    assert.ok(uaLines.length >= 2, '翻译页与接口请求都应设置 UA');
    for (const line of uaLines) {
        assert.ok(line.includes('BING_UA'), `UA 应统一使用 BING_UA: ${line.trim()}`);
    }
});

test('Edge TTS：Sec-MS-GEC 版本与 UA 的 Chromium 版本一致，握手 UA 保留 Edge 标识', () => {
    const src = require('node:fs').readFileSync(require.resolve('../src/edge-tts.ts'), 'utf8');
    assert.ok(src.includes('`1-${CHROMIUM_FULL_VERSION}`'), 'Sec-MS-GEC-Version 应派生自共享 Chromium 版本');
    assert.ok(src.includes("getUserAgent()"), 'TTS 握手 UA 使用默认（含 Edge）形态');
});
