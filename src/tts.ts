import * as vscode from 'vscode';
import * as config from './config';
import { UnsupportedVoiceError, edgeSpeak } from './edge-tts';
import { openaiSpeak, openaiTtsConfigured } from './openai-tts';
import { request } from './net';

/**
 * 文本转语音调度：
 * - auto（默认）：Edge 神经网络语音优先，失败回退 OpenAI（已配置）/ Google TTS
 * - edge / google / openai：强制指定（openai 需已配置 translation.openai.apiKey）
 */
export async function synthesize(text: string, lang: string): Promise<string> {
    if (!config.ttsEnabled()) {
        throw new Error('语音朗读已在设置中禁用 (translation.tts.enabled)');
    }
    const service = config.ttsService();
    if (service === 'openai') {
        const mp3 = await openaiSpeak(text);
        return 'data:audio/mpeg;base64,' + mp3.toString('base64');
    }
    if (service !== 'google') {
        try {
            const mp3 = await synthesizeEdge(text, lang);
            if (mp3.length > 0) {
                return 'data:audio/mpeg;base64,' + mp3.toString('base64');
            }
            if (service === 'edge') {
                throw new Error('Edge 语音未返回音频');
            }
        } catch (e) {
            if (service === 'edge') {
                throw e;
            }
            // auto：回退顺序 Edge → OpenAI → Google
            if (openaiTtsConfigured()) {
                try {
                    const mp3 = await openaiSpeak(text);
                    return 'data:audio/mpeg;base64,' + mp3.toString('base64');
                } catch {
                    // 继续回退 Google
                }
            }
        }
    }
    return googleTts(text, lang);
}

/**
 * Edge 合成：应用音色/语速设置。自定义音色不受服务端支持（关闭码 1007）时，
 * 对齐参考插件的处理——清空自定义音色并按默认音色重试，保证朗读不中断。
 */
async function synthesizeEdge(text: string, lang: string): Promise<Buffer> {
    const edgeLang = lang === 'auto' ? 'en' : lang;
    const voice = config.edgeVoice();
    const speed = config.edgeSpeed();
    try {
        return await edgeSpeak(text, edgeLang, voice, speed);
    } catch (e) {
        if (!voice || !(e instanceof UnsupportedVoiceError)) {
            throw e;
        }
        await config.setEdgeVoice('');
        vscode.window.setStatusBarMessage(`Edge 音色 ${voice} 不受支持，已恢复默认音色`, 5000);
        return edgeSpeak(text, edgeLang, '', speed);
    }
}

/** Google TTS 朗读（免费接口） */
async function googleTts(text: string, lang: string): Promise<string> {
    const trimmed = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!trimmed) {
        throw new Error('没有可朗读的文本');
    }
    const host = config.googleHost();
    const tl = !lang || lang === 'auto' ? 'en' : lang;
    const url =
        `https://${host}/translate_tts?ie=UTF-8&client=gtx` +
        `&tl=${encodeURIComponent(tl)}&total=1&idx=0&textlen=${trimmed.length}` +
        `&q=${encodeURIComponent(trimmed)}`;
    const res = await request(url, {
        proxy: config.httpProxy(),
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            Referer: 'https://translate.google.com/'
        }
    });
    if (res.status !== 200 || res.buffer.length === 0) {
        throw new Error(`语音合成失败 (HTTP ${res.status})`);
    }
    return 'data:audio/mpeg;base64,' + res.buffer.toString('base64');
}
