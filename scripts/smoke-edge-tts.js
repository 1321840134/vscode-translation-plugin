// 冒烟测试：Edge TTS（api.msedgeservices.com WebSocket + Sec-MS-GEC 签名）
// edge-tts.ts 不依赖 vscode 模块，可直接加载编译产物
const os = require('os');
const path = require('path');
const fs = require('fs');
const { edgeSpeak, UnsupportedVoiceError } = require('../out/edge-tts.js');

function assertMp3(buf, label) {
    if (buf.length < 1000) {
        throw new Error(`${label} 音频过小: ${buf.length}`);
    }
    // mp3 帧头 0xFF Ex 或 ID3
    const headOk = buf[0] === 0xff || buf.subarray(0, 3).toString('ascii') === 'ID3';
    if (!headOk) {
        throw new Error(`${label} 不是合法的 MP3 数据`);
    }
}

async function main() {
    const zh = await edgeSpeak('你好，世界。欢迎使用翻译插件。', 'zh-CN');
    console.log('zh-CN mp3 字节数 =', zh.length, ', 前 8 字节 =', zh.subarray(0, 8).toString('hex'));
    assertMp3(zh, '中文语音');

    const en = await edgeSpeak('Hello world, this is the translation plugin speaking.', 'en');
    console.log('en mp3 字节数 =', en.length);
    assertMp3(en, '英文语音');

    // 自定义音色 + 语速（对齐参考插件 v3.9.5 的 Edge TTS 音色/语速设置）
    const custom = await edgeSpeak('你好，我是云希。', 'zh-CN', 'zh-CN-YunxiNeural', 30);
    console.log('自定义音色 zh-CN-YunxiNeural + 语速 +30 mp3 字节数 =', custom.length);
    assertMp3(custom, '自定义音色语音');

    // 语速生效的旁证：明显慢速的音频应显著长于常速
    const normal = await edgeSpeak('这是一段用于比较语速的测试文本。', 'zh-CN', '', 0);
    const slow = await edgeSpeak('这是一段用于比较语速的测试文本。', 'zh-CN', '', -40);
    assertMp3(slow, '慢速语音');
    console.log('语速对比: 常速', normal.length, 'bytes / -40 慢速', slow.length, 'bytes');
    if (slow.length <= normal.length) {
        throw new Error('慢速音频应长于常速音频（语速设置未生效）');
    }

    // 无效音色：服务端以关闭码 1007 断开 → UnsupportedVoiceError（调度层据此回退默认音色）
    let unsupported = null;
    try {
        await edgeSpeak('你好', 'zh-CN', 'zz-ZZ-FakeNeural', 0);
    } catch (e) {
        unsupported = e;
    }
    if (!(unsupported instanceof UnsupportedVoiceError)) {
        throw new Error('无效音色应抛出 UnsupportedVoiceError，实际: ' + (unsupported ? unsupported.message : '未报错'));
    }
    console.log('无效音色 → UnsupportedVoiceError:', unsupported.message);

    const outFile = path.join(os.tmpdir(), 'edge-tts-test.mp3');
    fs.writeFileSync(outFile, zh);
    console.log('试听文件:', outFile);
    console.log('SMOKE OK: Edge TTS 真实合成通过（默认/自定义音色、语速、无效音色识别）');
}

main().catch(e => {
    console.error('SMOKE FAILED:', e.message);
    process.exit(1);
});
