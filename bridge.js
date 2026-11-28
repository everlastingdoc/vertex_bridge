export const MARKER_BASE_URL = 'https://vertex-bridge.invalid/v1';
export const GENERATE_PATH = '/api/backends/chat-completions/generate';
const STATUS_PATH = '/api/backends/chat-completions/status';
const MARKER_HOST = new URL(MARKER_BASE_URL).hostname;

// Keep text generation parameters. Provider credentials, routing overrides and
// media settings from the caller must not enter the Vertex request.
const GENERATION_FIELDS = [
    'temperature', 'top_p', 'top_k', 'max_tokens', 'stream', 'stop', 'seed',
    'frequency_penalty', 'presence_penalty', 'use_sysprompt', 'include_reasoning',
    'custom_prompt_post_processing', 'json_schema',
];

export function normalizeSettings(saved, vertexDefaults = {}) {
    const authMode = saved?.authMode ?? vertexDefaults.vertexai_auth_mode;
    const region = saved?.region ?? vertexDefaults.vertexai_region;
    const projectId = saved?.projectId ?? vertexDefaults.vertexai_express_project_id;
    return {
        enabled: saved?.enabled !== false,
        authMode: authMode === 'full' ? 'full' : 'express',
        region: (typeof region === 'string' && region.trim().toLowerCase()) || 'us-central1',
        projectId: typeof projectId === 'string' ? projectId.trim() : '',
    };
}

class BridgeError extends Error {}

function isRequestLike(value) {
    return typeof value?.url === 'string'
        && typeof value.method === 'string'
        && typeof value.clone === 'function';
}

function localRoute(input, init, base) {
    const request = isRequestLike(input) ? input : null;
    if (String(init?.method ?? request?.method ?? 'GET').toUpperCase() !== 'POST') return null;

    try {
        const url = new URL(request?.url ?? String(input), base);
        // Tauri custom schemes can report a null origin.
        if (url.protocol !== base.protocol || url.host !== base.host) return null;
        return url.pathname === GENERATE_PATH || url.pathname === STATUS_PATH ? url.pathname : null;
    } catch {
        return null;
    }
}

async function readPayload(input, init) {
    let raw;
    if (init && Object.hasOwn(init, 'body')) raw = init.body;
    else if (isRequestLike(input) && !['GET', 'HEAD'].includes(input.method)) {
        raw = await input.clone().text();
    }

    if (ArrayBuffer.isView(raw) || Object.prototype.toString.call(raw) === '[object ArrayBuffer]') {
        raw = new TextDecoder().decode(raw);
    } else if (Object.prototype.toString.call(raw) === '[object Blob]') {
        raw = await raw.text();
    }

    if (typeof raw !== 'string') return raw;
    // Unrelated requests, including long text prompts, usually need no JSON parse.
    if (!/vertex-bridge\.invalid|\\u|%/i.test(raw)) return null;
    return JSON.parse(raw);
}

function isMarkedPayload(payload) {
    let endpoint;
    if (payload?.chat_completion_source === 'openai') {
        endpoint = payload.reverse_proxy;
    } else if (payload?.chat_completion_source === 'custom') {
        endpoint = typeof payload.custom_url === 'string' && payload.custom_url.trim()
            ? payload.custom_url
            : payload.reverse_proxy;
    }
    if (typeof endpoint !== 'string') return false;

    try {
        const url = new URL(endpoint.trim());
        return url.protocol === 'https:' && url.hostname === MARKER_HOST
            && !url.port && !url.username && !url.password;
    } catch {
        return false;
    }
}

function readReasoningEffort(payload) {
    let included = payload.custom_include_body;
    if (typeof included === 'string' && included.trim()) {
        try {
            included = JSON.parse(included);
        } catch {
            throw new BridgeError('副 API 的附加请求体无法解析，请使用柏宝绘自动生成的格式。');
        }
    }

    const value = included?.reasoning_effort ?? payload.reasoning_effort;
    if (value == null) return '';
    if (typeof value !== 'string') throw new BridgeError('思考强度需要是字符串。');
    const effort = value.trim().toLowerCase();
    return effort === 'min' ? 'minimal' : effort;
}

function buildNativePayload(payload, path, settings) {
    if (path === STATUS_PATH) return { chat_completion_source: 'vertexai' };

    const model = typeof payload.model === 'string' ? payload.model.trim() : '';
    if (!model) throw new BridgeError('请在柏宝绘的副 API 渠道填写 Vertex 模型 ID。');
    if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
        throw new BridgeError('请求缺少生成 tag 所需的 messages。');
    }

    const { authMode, region, projectId } = settings;
    const usesProject = authMode === 'full' || Boolean(projectId);
    if (usesProject && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region)) {
        throw new BridgeError('请在 Vertex 桥接设置中填写有效地区，例如 global 或 us-central1。');
    }
    if (authMode === 'express' && projectId && !/^[a-z0-9][a-z0-9_.:-]*$/i.test(projectId)) {
        throw new BridgeError('请在 Vertex 桥接设置中填写 Google Cloud 项目 ID，或为免项目的 Express 模式留空。');
    }

    const result = {
        chat_completion_source: 'vertexai',
        type: 'quiet',
        model,
        messages: payload.messages,
        tool_choice: 'none',
        vertexai_auth_mode: authMode,
        vertexai_region: region,
    };
    if (authMode === 'express' && projectId) result.vertexai_express_project_id = projectId;
    for (const field of GENERATION_FIELDS) {
        if (Object.hasOwn(payload, field)) result[field] = payload[field];
    }
    const effort = readReasoningEffort(payload);
    if (effort) result.reasoning_effort = effort;
    return result;
}

function errorResponse(message, status) {
    return new Response(JSON.stringify({
        error: { type: 'vertex_tag_bridge_error', message: `[Vertex 桥接] ${message}` },
    }), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

/** Wrap TT's installed fetch and return its Response and SSE stream unchanged. */
export function createBridgeFetch({ upstreamFetch, baseUrl, getSettings, isHostReady }) {
    const base = new URL(baseUrl);
    return async function vertexTagFetch(input, init) {
        const path = localRoute(input, init, base);
        if (!path) return upstreamFetch(input, init);

        let payload;
        try {
            payload = await readPayload(input, init);
        } catch {
            return upstreamFetch(input, init);
        }
        if (!isMarkedPayload(payload)) return upstreamFetch(input, init);

        const settings = normalizeSettings(getSettings());
        if (!settings.enabled) return errorResponse('桥接已关闭，请在扩展设置中启用。', 503);
        if (!isHostReady()) return errorResponse('未检测到 TT 原生接口，请在 TauriTavern 中使用。', 503);

        let nativePayload;
        try {
            nativePayload = buildNativePayload(payload, path, settings);
        } catch (error) {
            if (error instanceof BridgeError) return errorResponse(error.message, 400);
            throw error;
        }

        const inheritedHeaders = isRequestLike(input) ? input.headers : undefined;
        const headers = new Headers(init?.headers ?? inheritedHeaders);
        headers.set('Content-Type', 'application/json');
        headers.delete('Content-Length');
        return upstreamFetch(input, { ...init, headers, body: JSON.stringify(nativePayload) });
    };
}
