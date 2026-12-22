/**
 * HTTP User-Agent（对齐参考插件 Http.getUserAgent / DEFAULT_CHROMIUM_VERSION）。
 * Chromium 版本须与 Edge TTS 的 Sec-MS-GEC-Version 保持一致。
 */
export const CHROMIUM_FULL_VERSION = '159.0.8154.59';

export interface UserAgentOptions {
    includeChrome?: boolean;
    includeSafari?: boolean;
    includeEdge?: boolean;
}

export function getUserAgent(opts: UserAgentOptions = {}): string {
    const { includeChrome = true, includeSafari = true, includeEdge = true } = opts;
    const major = CHROMIUM_FULL_VERSION.split('.')[0];
    const parts = ['Mozilla/5.0', '(Windows NT 10.0; Win64; x64)', 'AppleWebKit/537.36', '(KHTML, like Gecko)'];
    if (includeChrome) {
        parts.push(`Chrome/${major}.0.0.0`);
    }
    if (includeSafari) {
        parts.push('Safari/537.36');
    }
    if (includeEdge) {
        parts.push(`Edg/${major}.0.0.0`);
    }
    return parts.join(' ');
}
