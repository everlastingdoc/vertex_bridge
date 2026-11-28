# Vertex 桥接 · 柏宝绘 Tag

在 TauriTavern（TT）里让正文使用自己的主 API，同时让柏宝绘的「生成 tag」使用 TT 原生 Vertex AI。桥接是一个 TT 前端扩展，调用 Vertex 时由 TT 原生后端处理鉴权和协议转换，无需部署服务。

对照版本为 **TT 2.4.0** 和 **柏宝绘 0.3.2、0.3.7**。以下配置使用柏宝绘的「独立组装」模式。

## 安装与配置

1. 在 TT 的「扩展 → 安装扩展」中填写 `https://github.com/everlastingdoc/vertex_bridge.git`，安装后重新加载 TT。
2. 在 TT「扩展设置 → Vertex 桥接 · 柏宝绘 Tag」中核对鉴权方式、地区和项目 ID。首次加载会用 TT 当前保存的 Vertex 配置预填，之后独立保存。Express 使用 TT 已保存并选中的 Vertex API Key。Full 使用 TT 已保存并选中的 Vertex 服务账号，项目从服务账号中取得。使用免项目的 Express 模式时，项目 ID 留空即可。
3. 在柏宝绘「设置 → 副 API」中点「添加渠道」，按下表填写，再在「生成 tag 使用」下拉框里选这个渠道。
4. 点柏宝绘该渠道的「测试渠道」（手机上显示为「测试」），随后可以在正文楼层点「生成 tag」。测试会发起一次真实的模型请求。

| 配置项 | 值 |
| --- | --- |
| API 地址 | `https://vertex-bridge.invalid/v1` |
| API Key | 留空 |
| 模型 | 填已经在 TT 的 Vertex 渠道跑通的文本模型 ID |
| 思考强度 | 可保留自动，或按模型支持的值设置 |
| 流式 | 按需开启 |

TT 的 Vertex 模型列表接口会跳过在线拉取，因此请手填模型 ID。此副渠道负责生成文本 tag，图片仍由柏宝绘当前选定的 NAI 或 ComfyUI 渠道生成。

## 请求链路

柏宝绘把副 API 地址作为请求字段交给 TT 的 `/api/backends/chat-completions/generate`。桥接只识别同源接口中配置了专用地址的请求，保留该次请求的 `model`、`messages` 和文本生成参数，并交给 TT 的 `vertexai` 来源。专用地址用于识别请求，联网请求由 TT 原生 Vertex 适配器发往 Google。扩展设置只保存开关、鉴权方式、地区和 Express 项目 ID。

在扩展面板中关闭开关时，专用渠道会收到「桥接已关闭」。如果要卸载扩展，先在柏宝绘把「生成 tag」改用其他渠道。

## 开发

在项目根目录运行 `npm run check`（Node.js 20+）可做语法检查和离线测试。TT 可以直接加载仓库中的扩展文件。

请求拦截基于 MIT 许可发布的 OPCG 桥接。[`opcg_bridge`](https://github.com/everlastingdoc/opcg_bridge)
