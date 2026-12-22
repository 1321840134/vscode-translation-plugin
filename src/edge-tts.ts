import { createHash } from 'crypto';
import { connectWs } from './mini-ws';
import { CHROMIUM_FULL_VERSION, getUserAgent } from './ua';

/**
 * Edge 神经网络语音（与参考插件同源方案）：走 Edge 浏览器公开的
 * 语音合成 WebSocket 接口，免费、无需密钥。
 * 消息格式与 Sec-MS-GEC 签名对齐 edge-tts 项目的实现。
 */

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
/** 签名所用的 Chromium 版本需与 Sec-MS-GEC-Version 一致（对齐参考插件 DRM.getSecMsGecVersion） */
const SEC_MS_GEC_VERSION = `1-${CHROMIUM_FULL_VERSION}`;
/** 服务端关闭码：指定的音色不受支持 */
const CODE_UNSUPPORTED_VOICE = 1007;
/** 语速范围（%，对齐参考插件 EDGE_TTS_MIN_SPEED / MAX_SPEED） */
export const EDGE_MIN_SPEED = -50;
export const EDGE_MAX_SPEED = 100;
/** 握手被服务端限流（HTTP 429）时的重试次数与退避基数（毫秒，逐次递增） */
const HANDSHAKE_RETRIES = 2;
const HANDSHAKE_RETRY_BASE_MS = 1000;
const ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
/**
 * 2026-10 起旧域名(speech.platform.bing.com)的 WebSocket 合成返回 403（voices 列表仍在），
 * Edge 155 起走 api.msedgeservices.com：同一 token 作为 Ocp-Apim-Subscription-Key 传入
 * （对齐 edge-tts PR #491）。
 */
const WSS_URL =
    'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1' +
    `?Ocp-Apim-Subscription-Key=${TRUSTED_CLIENT_TOKEN}`;

/** 各语言默认音色（Neural 女声为主） */
const VOICES: Record<string, string> = {
    'zh-CN': 'zh-CN-XiaoxiaoNeural',
    'zh-TW': 'zh-TW-HsiaoChenNeural',
    en: 'en-US-AriaNeural',
    ja: 'ja-JP-NanamiNeural',
    ko: 'ko-KR-SunHiNeural',
    fr: 'fr-FR-DeniseNeural',
    de: 'de-DE-KatjaNeural',
    ru: 'ru-RU-SvetlanaNeural',
    es: 'es-ES-ElviraNeural',
    pt: 'pt-PT-FernandaNeural',
    it: 'it-IT-ElsaNeural',
    ar: 'ar-EG-SalmaNeural',
    th: 'th-TH-PremwadeeNeural',
    vi: 'vi-VN-HoaiMyNeural',
    id: 'id-ID-GadisNeural',
    ms: 'ms-MY-YasminNeural',
    tr: 'tr-TR-EmelNeural',
    nl: 'nl-NL-ColetteNeural',
    pl: 'pl-PL-ZofiaNeural',
    sv: 'sv-SE-SofieNeural'
};

function pickVoice(lang: string): string {
    if (VOICES[lang]) {
        return VOICES[lang];
    }
    const base = lang.split('-')[0];
    if (VOICES[base]) {
        return VOICES[base];
    }
    return VOICES.en;
}

/** 语速限制在 [-50, 100]；非法值按正常语速处理 */
export function clampEdgeSpeed(speed: number): number {
    const n = Number.isFinite(speed) ? Math.round(speed) : 0;
    return Math.min(EDGE_MAX_SPEED, Math.max(EDGE_MIN_SPEED, n));
}

/** 语速 → SSML rate 字符串：非负带 + 号（对齐参考插件 toRateString） */
export function toRateString(speed: number): string {
    const v = clampEdgeSpeed(speed);
    return v >= 0 ? `+${v}` : `${v}`;
}

/** 解析实际使用的音色：设置了自定义音色则优先，否则按语言取默认音色 */
export function resolveVoice(lang: string, override?: string): string {
    const custom = (override ?? '').trim();
    return custom ? custom : pickVoice(lang);
}

/** 自定义音色不受服务端支持（关闭码 1007）时抛出，由调度层清空设置并回退默认音色 */
export class UnsupportedVoiceError extends Error {
    constructor(readonly voice: string) {
        super(`Edge 音色不受支持: ${voice}`);
    }
}

/** 构建 SSML（语速见 toRateString；xml:lang 取音色所属语言） */
export function buildSsml(text: string, voice: string, speed: number): string {
    const locale = voice.split('-').slice(0, 2).join('-');
    return (
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${locale}'>` +
        `<voice name='${escapeXml(voice)}'>` +
        `<prosody pitch='+0Hz' rate='${toRateString(speed)}%' volume='+0%'>${escapeXml(text)}</prosody>` +
        `</voice></speak>`
    );
}

/**
 * Sec-MS-GEC 签名：SHA256( ticks + TrustedClientToken ).toUpperCase()
 * ticks = (unix秒 + Windows纪元偏移) 向下取整到 5 分钟，换算为 100 纳秒单位（×1e7）
 */
function secMsGec(): string {
    let ticks = Math.floor(Date.now() / 1000) + 11644473600;
    ticks -= ticks % 300;
    const ticks100ns = BigInt(ticks) * 10_000_000n;
    return createHash('sha256')
        .update(ticks100ns.toString() + TRUSTED_CLIENT_TOKEN, 'ascii')
        .digest('hex')
        .toUpperCase();
}

/** 会话/请求 ID（32 位十六进制） */
function connectId(): string {
    let hex = '';
    while (hex.length < 32) {
        hex += Math.floor(Math.random() * 16).toString(16);
    }
    return hex;
}

/** 服务端要求的时间戳格式（无逗号的 JS Date 字符串） */
function jsDate(): string {
    const d = new Date();
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const p = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
    return (
        `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ` +
        `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` +
        ' GMT+0000 (Coordinated Universal Time)'
    );
}

function escapeXml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * 合成语音，返回 mp3 字节。
 * @param voice 自定义音色（ShortName），留空按语言取默认音色
 * @param speed 语速（%，范围 [-50, 100]，0 为正常）
 */
export function edgeSpeak(text: string, lang: string, voice?: string, speed = 0): Promise<Buffer> {
    const clipped = text.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!clipped) {
        return Promise.reject(new Error('没有可朗读的文本'));
    }
    const customVoice = (voice ?? '').trim();
    const voiceName = resolveVoice(lang, voice);
    const ssml = buildSsml(clipped, voiceName, speed);

    return new Promise<Buffer>((resolve, reject) => {
        let settled = false;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (err: Error | undefined, mp3?: Buffer): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(guard);
            clearTimeout(retryTimer);
            try {
                ws?.close();
            } catch {
                // 忽略
            }
            if (err) {
                reject(err);
            } else {
                resolve(mp3 ?? Buffer.concat(chunks));
            }
        };
        const guard = setTimeout(() => {
            finish(new Error('Edge 语音合成超时'));
        }, 20000);

        let ws: import('./mini-ws').MiniWs | undefined;
        const chunks: Buffer[] = [];
        const openSocket = (attempt: number): void => {
            if (settled) {
                return;
            }
            // 每次尝试使用新的连接 ID / 请求时间戳
            const cid = connectId();
            const url =
                `${WSS_URL}&ConnectionId=${cid}&Sec-MS-GEC=${secMsGec()}` +
                `&Sec-MS-GEC-Version=${encodeURIComponent(SEC_MS_GEC_VERSION)}`;
            const ts = jsDate();
            connectWs(
                url,
                {
                    Origin: ORIGIN,
                    'User-Agent': getUserAgent(),
                    Pragma: 'no-cache',
                    'Cache-Control': 'no-cache',
                    Cookie: `muid=${connectId().toUpperCase()};`
                },
                15000
            )
                .then(connection => {
                    ws = connection;
                    ws.onText = data => {
                        if (data.includes('Path:turn.end')) {
                            finish(undefined, Buffer.concat(chunks));
                        }
                    };
                    ws.onBinary = data => {
                        // 二进制帧：前 2 字节为大端头部长度，头部含 Path:audio 时其后为音频数据
                        if (data.length >= 2) {
                            const headerLen = data.readUInt16BE(0);
                            if (headerLen + 2 <= data.length) {
                                const header = data.subarray(2, 2 + headerLen).toString('utf8');
                                if (header.includes('Path:audio')) {
                                    chunks.push(data.subarray(2 + headerLen));
                                }
                            }
                        }
                    };
                    ws.onClose = code => {
                        // 自定义音色不受支持（对齐参考插件：清空自定义音色并回退默认音色）
                        if (code === CODE_UNSUPPORTED_VOICE && customVoice) {
                            finish(new UnsupportedVoiceError(voiceName));
                            return;
                        }
                        // 1000 正常关闭；1006 为服务端发完音频后直接断开，同样视为完成
                        if (code === 1000 || code === 1006) {
                            finish(undefined, Buffer.concat(chunks));
                        } else {
                            finish(new Error(`Edge 语音连接被关闭 (${code})`));
                        }
                    };
                    ws.onError = () => {
                        // 网络错误时若已收到音频则按完成处理
                        if (chunks.length > 0) {
                            finish(undefined, Buffer.concat(chunks));
                        } else {
                            finish(new Error('Edge 语音连接出错'));
                        }
                    };
                    ws.sendText(
                        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
                            '{"context":{"synthesis":{"audio":{"metadataoptions":' +
                            '{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},' +
                            '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
                    );
                    ws.sendText(
                        `X-RequestId:${cid}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n` +
                            ssml
                    );
                })
                .catch(err => {
                    const message = err instanceof Error ? err.message : String(err);
                    // 握手 429 是服务端按 IP 的短期限流（间歇出现，与签名/UA 无关）：退避后重试
                    if (attempt < HANDSHAKE_RETRIES && /HTTP 429\b/.test(message)) {
                        retryTimer = setTimeout(
                            () => openSocket(attempt + 1),
                            HANDSHAKE_RETRY_BASE_MS * (attempt + 1)
                        );
                        return;
                    }
                    finish(err instanceof Error ? err : new Error(message));
                });
        };
        openSocket(0);
    });
}
