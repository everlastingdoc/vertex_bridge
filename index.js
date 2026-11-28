import { createBridgeFetch, MARKER_BASE_URL, normalizeSettings } from './bridge.js?ver=0.1.0';

const SETTINGS_KEY = 'tt_vertex_tag_bridge';
const ACTIVATION_KEY = Symbol.for('tt-vertex-tag-bridge.activation');

function isHostReady() {
    return typeof globalThis.__TAURITAVERN__?.api?.chat?.current?.handle === 'function';
}

async function initialize() {
    await (globalThis.__TAURITAVERN__?.ready ?? globalThis.__TAURITAVERN_MAIN_READY__);
    const context = globalThis.SillyTavern?.getContext?.();
    const container = document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings');
    if (!context?.extensionSettings || !container) throw new Error('TT 扩展设置尚未就绪。');

    const response = await globalThis.fetch(new URL('./settings.html?ver=0.1.0', import.meta.url));
    if (!response.ok) throw new Error('无法读取 Vertex 桥接设置面板。');
    const template = document.createElement('template');
    template.innerHTML = await response.text();
    const panel = template.content.querySelector('#tt_vertex_tag_bridge');
    if (!panel) throw new Error('Vertex 桥接设置面板缺少内容。');

    const previous = context.extensionSettings[SETTINGS_KEY];
    const settings = normalizeSettings(previous, context.chatCompletionSettings);
    context.extensionSettings[SETTINGS_KEY] = settings;
    const save = () => context.saveSettingsDebounced();

    const enabled = panel.querySelector('#tt_vertex_tag_bridge_enabled');
    const authMode = panel.querySelector('#tt_vertex_tag_bridge_auth');
    const region = panel.querySelector('#tt_vertex_tag_bridge_region');
    const projectId = panel.querySelector('#tt_vertex_tag_bridge_project');
    const projectRow = panel.querySelector('[data-project-row]');
    const address = panel.querySelector('#tt_vertex_tag_bridge_url');
    const status = panel.querySelector('[role="status"]');

    enabled.checked = settings.enabled;
    authMode.value = settings.authMode;
    region.value = settings.region;
    projectId.value = settings.projectId;
    address.value = MARKER_BASE_URL;

    function updatePanel() {
        projectRow.hidden = settings.authMode === 'full';
        if (!isHostReady()) status.textContent = '需要 TauriTavern 2.4.0 或兼容版本。';
        else status.textContent = settings.enabled ? '已启用，凭据由 TT 原生 Vertex 渠道提供。' : '桥接已关闭。';
    }

    function updateSettings() {
        Object.assign(settings, normalizeSettings({
            enabled: enabled.checked,
            authMode: authMode.value,
            region: region.value,
            projectId: projectId.value,
        }));
        region.value = settings.region;
        projectId.value = settings.projectId;
        updatePanel();
        save();
    }

    for (const control of [enabled, authMode, region, projectId]) {
        control.addEventListener('change', updateSettings);
    }

    panel.querySelector('[data-copy-url]').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(MARKER_BASE_URL);
            status.textContent = '已复制副 API 地址。';
        } catch {
            address.focus();
            address.select();
            status.textContent = '地址已选中，可以手动复制。';
        }
    });

    updatePanel();
    container.append(panel);
    globalThis.fetch = createBridgeFetch({
        upstreamFetch: globalThis.fetch.bind(globalThis),
        baseUrl: globalThis.location.href,
        getSettings: () => settings,
        isHostReady,
    });
    if (Object.entries(settings).some(([key, value]) => previous?.[key] !== value)) save();
}

// TT imports this hook after loading the extension assets. Keep activation
// idempotent if the same module is imported again under a different URL.
export function activate() {
    return globalThis[ACTIVATION_KEY] ??= initialize().catch(error => {
        delete globalThis[ACTIVATION_KEY];
        throw error;
    });
}
