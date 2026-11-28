import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createBridgeFetch, GENERATE_PATH, MARKER_BASE_URL, normalizeSettings } from '../bridge.js';

const BASE = 'http://tauri.localhost/';
const STATUS_PATH = '/api/backends/chat-completions/status';

function baiBaiRequest(overrides = {}) {
    return {
        chat_completion_source: 'openai',
        reverse_proxy: MARKER_BASE_URL,
        proxy_password: 'placeholder',
        model: 'gemini-tag-model',
        messages: [{ role: 'system', content: 'Return tag JSON.' }, { role: 'user', content: 'A sunny garden.' }],
        temperature: 1,
        max_tokens: 65535,
        stream: false,
        tool_choice: 'none',
        presence_penalty: 0,
        frequency_penalty: 0,
        ...overrides,
    };
}

function initFor(body, overrides = {}) {
    return {
        method: 'POST',
        headers: { 'X-CSRF-Token': 'local-token', 'Content-Length': '123' },
        body: JSON.stringify(body),
        ...overrides,
    };
}

function setup(options = {}) {
    const calls = [];
    const response = Response.json({ choices: [{ message: { content: 'OK' } }] });
    const fetch = createBridgeFetch({
        baseUrl: BASE,
        getSettings: () => ({}),
        isHostReady: () => true,
        upstreamFetch: async (input, init) => {
            calls.push({ input, init });
            return response;
        },
        ...options,
    });
    return { calls, response, fetch };
}

test('the ordinary BaiBai channel uses TT native Express and keeps the requested model', async () => {
    const { fetch, calls, response } = setup({
        getSettings: () => ({ authMode: 'express', region: ' GLOBAL ', projectId: 'gcp-project' }),
    });
    const signal = new AbortController().signal;
    const body = baiBaiRequest({ model: ' gemini-tag-model ' });
    const init = initFor(body, { signal });
    assert.equal(await fetch(GENERATE_PATH, init), response);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].input, GENERATE_PATH);
    const forwarded = calls[0].init;
    assert.equal(forwarded.signal, signal);
    assert.equal(forwarded.headers.get('x-csrf-token'), 'local-token');
    assert.equal(forwarded.headers.get('content-length'), null);
    assert.equal(forwarded.headers.get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(forwarded.body), {
        chat_completion_source: 'vertexai',
        type: 'quiet',
        model: 'gemini-tag-model',
        messages: body.messages,
        tool_choice: 'none',
        vertexai_auth_mode: 'express',
        vertexai_region: 'global',
        vertexai_express_project_id: 'gcp-project',
        temperature: 1,
        max_tokens: 65535,
        stream: false,
        presence_penalty: 0,
        frequency_penalty: 0,
    });
    assert.deepEqual(JSON.parse(init.body), body);
});

test('the custom BaiBai channel promotes reasoning effort and uses TT Full settings', async () => {
    const { fetch, calls } = setup({
        getSettings: () => ({ authMode: 'full', region: 'europe-west4', projectId: 'saved-express-project' }),
    });
    const body = baiBaiRequest({
        chat_completion_source: 'custom',
        custom_url: MARKER_BASE_URL,
        reverse_proxy: 'https://other.example/v1',
        custom_api_format: 'openai_compat',
        custom_include_headers: '{"Authorization":"Bearer test-placeholder"}',
        custom_include_body: JSON.stringify({ reasoning_effort: 'min', request_images: true, secret_id: 'other' }),
        custom_exclude_body: 'stream',
        secret_id: 'other',
        vertexai_region: 'old-region',
        vertexai_auth_mode: 'express',
        vertexai_express_project_id: 'old-project',
        request_images: true,
        use_sysprompt: true,
    });
    await fetch(GENERATE_PATH, initFor(body));
    const native = JSON.parse(calls[0].init.body);
    assert.equal(native.reasoning_effort, 'minimal');
    assert.equal(native.vertexai_auth_mode, 'full');
    assert.equal(native.vertexai_region, 'europe-west4');
    assert.equal(native.use_sysprompt, true);
    for (const field of [
        'custom_url', 'reverse_proxy', 'proxy_password', 'custom_api_format',
        'custom_include_headers', 'custom_include_body', 'custom_exclude_body',
        'secret_id', 'vertexai_express_project_id', 'request_images',
    ]) assert.equal(Object.hasOwn(native, field), false, field);
});

test('the saved connection stays independent of subsequent main settings', () => {
    const connection = normalizeSettings(undefined, {
        vertexai_auth_mode: 'full',
        vertexai_region: 'US-CENTRAL1',
        vertexai_express_project_id: '',
        vertexai_model: 'main-model',
        reverse_proxy: 'https://other.example/',
        secret_id: 'main-secret-id',
    });
    assert.deepEqual(connection, { enabled: true, authMode: 'full', region: 'us-central1', projectId: '' });
    assert.deepEqual(normalizeSettings(connection, {
        vertexai_auth_mode: 'express', vertexai_region: 'global', vertexai_express_project_id: 'changed',
    }), connection);
});

test('model discovery uses the native Vertex status route without credentials in the request', async () => {
    const response = Response.json({ bypass: true, data: [] });
    const fetch = createBridgeFetch({
        baseUrl: BASE,
        getSettings: () => ({ authMode: 'full' }),
        isHostReady: () => true,
        upstreamFetch: async (input, init) => {
            assert.equal(input, STATUS_PATH);
            assert.deepEqual(JSON.parse(init.body), { chat_completion_source: 'vertexai' });
            return response;
        },
    });
    assert.equal(await fetch(STATUS_PATH, initFor({
        chat_completion_source: 'openai', reverse_proxy: MARKER_BASE_URL, proxy_password: 'placeholder',
    })), response);
});

test('concurrent story, OpenCode and tag requests only rewrite the matching local request', async () => {
    const { fetch, calls } = setup();
    const other = [
        [GENERATE_PATH, initFor({ chat_completion_source: 'vertexai', type: 'normal', model: 'story' })],
        [GENERATE_PATH, initFor(baiBaiRequest({ reverse_proxy: 'https://opcg-bridge.invalid/v1' }))],
        [GENERATE_PATH, initFor(baiBaiRequest({ reverse_proxy: 'https://vertex-bridge.invalid.example/v1' }))],
        [GENERATE_PATH, initFor(baiBaiRequest({ chat_completion_source: 'custom', custom_url: 'https://other.example/' }))],
        [GENERATE_PATH, initFor({ chat_completion_source: 'openai', messages: [{ content: MARKER_BASE_URL }] })],
        [`https://other.example${GENERATE_PATH}`, initFor(baiBaiRequest())],
        [GENERATE_PATH, initFor(baiBaiRequest(), { method: 'PUT' })],
        ['/api/sd/nai/generate', initFor(baiBaiRequest())],
    ];
    await Promise.all([...other.map(args => fetch(...args)), fetch(GENERATE_PATH, initFor(baiBaiRequest()))]);
    assert.equal(calls.length, other.length + 1);
    for (const [input, init] of other) {
        assert.ok(calls.some(call => call.input === input && call.init === init));
    }
    const rewritten = calls.find(call => !other.some(([, init]) => init === call.init));
    const native = JSON.parse(rewritten.init.body);
    assert.equal(native.type, 'quiet');
    assert.equal(native.vertexai_auth_mode, 'express');
    assert.equal(Object.hasOwn(native, 'vertexai_express_project_id'), false);
});

test('a fetch Request and its cancellation reach TT without buffering the SSE response', async () => {
    const response = new Response('data: {"choices":[{"delta":{"content":"tag"}}]}\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
    });
    const controller = new AbortController();
    const original = baiBaiRequest({ stream: true });
    const input = new Request(new URL(GENERATE_PATH, BASE), initFor(original, { signal: controller.signal }));
    const fetch = createBridgeFetch({
        baseUrl: BASE,
        getSettings: () => ({}),
        isHostReady: () => true,
        upstreamFetch: async (request, init) => {
            assert.equal(request, input);
            assert.equal(init.headers.get('x-csrf-token'), 'local-token');
            assert.equal(JSON.parse(init.body).stream, true);
            const signal = init.signal ?? request.signal;
            if (signal.aborted) throw signal.reason;
            return response;
        },
    });
    assert.equal(await fetch(input), response);
    assert.equal(response.bodyUsed, false);
    assert.match(await response.text(), /\[DONE\]/);
    assert.deepEqual(await input.clone().json(), original);
    controller.abort();
    await assert.rejects(fetch(input), { name: 'AbortError' });
});

test('disabled, unsupported or invalid marked requests fail locally', async () => {
    const cases = [
        [{ getSettings: () => ({ enabled: false }) }, {}, 503, /桥接已关闭/],
        [{ isHostReady: () => false }, {}, 503, /未检测到 TT 原生接口/],
        [{}, { model: '' }, 400, /填写 Vertex 模型 ID/],
        [{}, { messages: [] }, 400, /缺少.*messages/],
        [{}, { custom_include_body: 'invalid json' }, 400, /附加请求体无法解析/],
        [{ getSettings: () => ({ authMode: 'full', region: 'invalid region' }) }, {}, 400, /有效地区/],
        [{ getSettings: () => ({ projectId: 'invalid/project' }) }, {}, 400, /项目 ID/],
    ];
    for (const [options, fields, status, message] of cases) {
        const { fetch, calls } = setup(options);
        const response = await fetch(GENERATE_PATH, initFor(baiBaiRequest(fields)));
        assert.equal(response.status, status);
        assert.match((await response.json()).error.message, message);
        assert.equal(calls.length, 0);
    }
});

test('the manifest has loadable assets and a TT activation hook', async () => {
    const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
    const entry = new URL(`../${manifest.js}`, import.meta.url);
    const source = await import(entry.href);
    assert.equal(typeof source[manifest.hooks.activate], 'function');
    for (const file of [manifest.css, 'settings.html']) {
        assert.ok((await readFile(new URL(`../${file}`, import.meta.url), 'utf8')).length > 0);
    }
});
