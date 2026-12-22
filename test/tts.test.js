const test = require('node:test');
const assert = require('node:assert');
const { install, setConfig, DEFAULTS, vscodeStub } = require('./helpers/stub.js');
install();

// mock 两个 TTS 后端，验证调度分支
const edgeTts = require('../out/edge-tts.js');
const openaiTts = require('../out/openai-tts.js');
let calls = { edge: 0, openai: 0 };
let edgeFails = false;
let edgeArgs = [];
let unsupportedVoiceFail = false;
const fakeMp3 = Buffer.from([0xff, 0xfb, 1, 2, 3]);
edgeTts.edgeSpeak = async (text, lang, voice, speed) => {
    calls.edge++;
    edgeArgs.push({ text, lang, voice, speed });
    if (unsupportedVoiceFail && voice) {
        throw new edgeTts.UnsupportedVoiceError(voice);
    }
    if (edgeFails) {
        throw new Error('Edge 语音连接出错');
    }
    return fakeMp3;
};
openaiTts.openaiSpeak = async () => {
    calls.openai++;
    return fakeMp3;
};

const { synthesize } = require('../out/tts.js');

function reset(fails = false) {
    calls = { edge: 0, openai: 0 };
    edgeFails = fails;
    edgeArgs = [];
    unsupportedVoiceFail = false;
}

test('tts 调度：auto 且 Edge 可用 → 走 Edge，不触 OpenAI', async () => {
    reset();
    setConfig({ 'translation.tts.service': 'auto' });
    const uri = await synthesize('你好', 'zh-CN');
    assert.ok(uri.startsWith('data:audio/mpeg;base64,'));
    assert.strictEqual(calls.edge, 1);
    assert.strictEqual(calls.openai, 0);
});

test('tts 调度：强制 openai → 只走 OpenAI', async () => {
    reset();
    setConfig({ 'translation.tts.service': 'openai' });
    const uri = await synthesize('你好', 'zh-CN');
    assert.ok(uri.startsWith('data:audio/mpeg;base64,'));
    assert.strictEqual(calls.openai, 1);
    assert.strictEqual(calls.edge, 0);
    setConfig({ 'translation.tts.service': 'auto' });
});

test('tts 调度：auto 且 Edge 失败 → 回退 OpenAI', async () => {
    reset(true);
    setConfig({ 'translation.tts.service': 'auto', 'translation.openai.apiKey': 'test-key' });
    const uri = await synthesize('你好', 'zh-CN');
    assert.ok(uri.startsWith('data:audio/mpeg;base64,'));
    assert.strictEqual(calls.edge, 1);
    assert.strictEqual(calls.openai, 1);
    setConfig({ 'translation.openai.apiKey': '' });
});

test('tts 调度：强制 edge 且失败 → 直接抛错不回退', async () => {
    reset(true);
    setConfig({ 'translation.tts.service': 'edge' });
    await assert.rejects(() => synthesize('你好', 'zh-CN'), /Edge/);
    assert.strictEqual(calls.openai, 0);
    setConfig({ 'translation.tts.service': 'auto' });
});

test('tts 调度：禁用时抛错', async () => {
    setConfig({ 'translation.tts.enabled': false });
    try {
        await assert.rejects(() => synthesize('你好', 'zh-CN'), /禁用/);
    } finally {
        setConfig({ 'translation.tts.enabled': true });
    }
});

// ---- 对齐参考插件 v3.9.5：Edge TTS 音色 / 语速设置 ----

test('toRateString：非负带 + 号、负数带 - 号，并限制在 [-50, 100]', () => {
    assert.strictEqual(edgeTts.toRateString(0), '+0');
    assert.strictEqual(edgeTts.toRateString(30), '+30');
    assert.strictEqual(edgeTts.toRateString(-20), '-20');
    assert.strictEqual(edgeTts.toRateString(150), '+100');
    assert.strictEqual(edgeTts.toRateString(-80), '-50');
    assert.strictEqual(edgeTts.toRateString(NaN), '+0');
    assert.strictEqual(edgeTts.toRateString(12.6), '+13');
    assert.strictEqual(edgeTts.EDGE_MIN_SPEED, -50);
    assert.strictEqual(edgeTts.EDGE_MAX_SPEED, 100);
});

test('resolveVoice：自定义音色优先，留空按语言取默认音色', () => {
    assert.strictEqual(edgeTts.resolveVoice('zh-CN', 'zh-CN-YunxiNeural'), 'zh-CN-YunxiNeural');
    assert.strictEqual(edgeTts.resolveVoice('zh-CN', '  '), 'zh-CN-XiaoxiaoNeural');
    assert.strictEqual(edgeTts.resolveVoice('zh-CN'), 'zh-CN-XiaoxiaoNeural');
    assert.strictEqual(edgeTts.resolveVoice('en'), 'en-US-AriaNeural');
    assert.strictEqual(edgeTts.resolveVoice('xx-YY'), 'en-US-AriaNeural', '未知语言回退英文默认音色');
});

test('buildSsml：包含音色、语速与转义后的文本', () => {
    const ssml = edgeTts.buildSsml('a < b & c', 'zh-CN-YunxiNeural', 25);
    assert.ok(ssml.includes(`xml:lang='zh-CN'`));
    assert.ok(ssml.includes(`<voice name='zh-CN-YunxiNeural'>`));
    assert.ok(ssml.includes(`rate='+25%'`));
    assert.ok(ssml.includes('a &lt; b &amp; c'));
    assert.ok(ssml.includes(`pitch='+0Hz'`) && ssml.includes(`volume='+0%'`));
    assert.strictEqual(edgeTts.buildSsml('x', 'en-US-GuyNeural', 0).includes(`rate='+0%'`), true);
});

test('synthesize：把音色与语速设置传给 Edge 合成', async () => {
    reset();
    setConfig({ 'translation.tts.service': 'edge', 'translation.tts.edgeVoice': 'zh-CN-YunxiNeural', 'translation.tts.edgeSpeed': 20 });
    await synthesize('你好', 'zh-CN');
    assert.deepStrictEqual(edgeArgs, [{ text: '你好', lang: 'zh-CN', voice: 'zh-CN-YunxiNeural', speed: 20 }]);
    setConfig({ 'translation.tts.service': 'auto', 'translation.tts.edgeVoice': '', 'translation.tts.edgeSpeed': 0 });
});

test('synthesize：语速设置越界时按边界值传入', async () => {
    setConfig({ 'translation.tts.service': 'edge', 'translation.tts.edgeSpeed': 999 });
    reset();
    await synthesize('你好', 'zh-CN');
    assert.strictEqual(edgeArgs[0].speed, 100);
    setConfig({ 'translation.tts.edgeSpeed': -999 });
    reset();
    await synthesize('你好', 'zh-CN');
    assert.strictEqual(edgeArgs[0].speed, -50);
    setConfig({ 'translation.tts.service': 'auto', 'translation.tts.edgeSpeed': 0 });
});

test('synthesize：自定义音色不受支持（1007）→ 清空设置并用默认音色重试', async () => {
    reset();
    unsupportedVoiceFail = true;
    setConfig({ 'translation.tts.service': 'edge', 'translation.tts.edgeVoice': 'zz-ZZ-FakeNeural' });
    const statusMsgs = [];
    const origStatus = vscodeStub.window.setStatusBarMessage;
    const origGet = vscodeStub.workspace.getConfiguration;
    vscodeStub.window.setStatusBarMessage = m => statusMsgs.push(m);
    vscodeStub.workspace.getConfiguration = name => ({
        get: key => DEFAULTS[`${name}.${key}`],
        update: (key, value) => {
            DEFAULTS[`${name}.${key}`] = value;
            return Promise.resolve();
        }
    });
    try {
        const uri = await synthesize('你好', 'zh-CN');
        assert.ok(uri.startsWith('data:audio/mpeg;base64,'), '回退默认音色后应正常返回音频');
        assert.strictEqual(calls.edge, 2, '应先用自定义音色，失败后用默认音色重试');
        assert.strictEqual(edgeArgs[0].voice, 'zz-ZZ-FakeNeural');
        assert.strictEqual(edgeArgs[1].voice, '', '重试应使用默认音色');
        assert.strictEqual(DEFAULTS['translation.tts.edgeVoice'], '', '应清空自定义音色设置');
        assert.ok(statusMsgs.some(m => String(m).includes('不受支持')), '应提示音色已恢复默认');
    } finally {
        vscodeStub.window.setStatusBarMessage = origStatus;
        vscodeStub.workspace.getConfiguration = origGet;
        setConfig({ 'translation.tts.service': 'auto', 'translation.tts.edgeVoice': '' });
    }
});

test('synthesize：自定义音色下的普通失败不清空设置（仅 1007 触发回退）', async () => {
    reset(true);
    setConfig({ 'translation.tts.service': 'edge', 'translation.tts.edgeVoice': 'zh-CN-YunxiNeural' });
    let updates = 0;
    const origGet = vscodeStub.workspace.getConfiguration;
    vscodeStub.workspace.getConfiguration = name => ({
        get: key => DEFAULTS[`${name}.${key}`],
        update: () => {
            updates++;
            return Promise.resolve();
        }
    });
    try {
        await assert.rejects(() => synthesize('你好', 'zh-CN'), /Edge/);
        assert.strictEqual(updates, 0, '普通网络失败不应清空音色设置');
        assert.strictEqual(calls.edge, 1, '不应重试');
    } finally {
        vscodeStub.workspace.getConfiguration = origGet;
        setConfig({ 'translation.tts.service': 'auto', 'translation.tts.edgeVoice': '' });
    }
});
