# <img src="public/icons/icon-192.png" alt="" width="32" height="32" align="absmiddle"> Agent Hub

[English](README.md) | 简体中文 | [繁體中文](README.zh-TW.md)

Agent Hub 是用于管理 Codex、Claude Code 和 Antigravity CLI（`agy`）会话的网页控制台，支持单机和多节点。
按项目浏览会话、跟进最新回复，并从电脑或手机继续工作。

![切换节点并操作 Agent Hub 会话](docs/images/zh-CN/ahub-intro.gif)

<details>
<summary>手机截图</summary>

<img src="docs/images/zh-CN/ahub-mobile-catalog.png" alt="手机上的项目导航" width="260">
<img src="docs/images/zh-CN/ahub-mobile-reader.png" alt="手机上的会话与已回答问题" width="260">
<img src="docs/images/zh-CN/ahub-mobile-composer.png" alt="手机上的消息输入与图片附件预览" width="260">

</details>

## 快速开始

运行要求：

- macOS 或 Linux，Node.js >=22.13 与 npm
- 上述 CLI 中至少有一种已在本地配置
- tmux，用于创建、恢复会话和交互

Hub 默认读取 `~/.codex` 和 `~/.claude`。
若存在 `~/.gemini/antigravity-cli`，Hub 会自动启用 `agy`，并显示通过 Hub 创建的会话。
详见[多个智能体配置](docs/usage.zh-CN.md#多个智能体)。

全局安装并启动 Hub：

```sh
npm install -g @someonegg/agent-hub
agent-hub
```

打开 <http://127.0.0.1:4173>。按 `Ctrl-C` 停止服务器。
界面默认英文，在侧边栏底部打开 **Settings → Language → 简体中文 / 繁體中文** 即可切换。
选择保存在当前浏览器。

智能体、端口与可选网页／差异托管配置见[使用与配置](docs/usage.zh-CN.md)。

升级时再次执行 `npm install -g @someonegg/agent-hub@latest`。
从源码运行请参阅[开发指南（英文）](docs/development.md)。

## 多节点模式

在运行受支持 CLI 的各台机器上用 `agent-hub --node-only` 启动节点。
启动 Hub 时，为每个节点添加一个 `--node id=origin`。
使用网页顶部的标签切换节点。

启动命令和网络配置见[使用多个节点](docs/usage.zh-CN.md#使用多个节点)。

## 功能

- 按项目浏览会话。
- 阅读会话消息、计划和用户输入，支持 Markdown、代码、表格和数学公式。
- 浏览历史记录的同时跟进会话更新。
- 创建会话，可选 worktree；发送输入并预览终端。
- 查看运行中的会话、恢复已退出会话、停止会话运行，以及归档或删除历史记录。
- [发布静态网页、文件和查看代码差异](docs/usage.zh-CN.md#发布网页文件与差异)，可选启用本地托管。
- 在英文、简体中文与繁体中文之间切换界面。

## 会话交互

在会话页面发送提示并控制实时终端。可以拍照、粘贴图片或拖放文件，预览后发送。
上传存储、清理和限制见[文件上传](docs/usage.zh-CN.md#文件上传)。

<details>
<summary>查看会话交互截图</summary>

<img src="docs/images/zh-CN/ahub-session-interaction.png" alt="会话、已回答问题、终端预览与消息输入" width="900">

</details>

展开**终端**跟进 CLI，并通过屏幕按钮处理提示。
快捷键、中断与会话移交详见[与会话交互](docs/usage.zh-CN.md#发送提示与文件)。

## 通过管理 CLI 操作会话

使用 `ahub-cli session` 在另一个终端中列出、创建、恢复、查看和管理会话，或向运行中的会话发送输入。
添加 `--json` 可输出结构化结果，便于脚本和智能体工作流使用。
命令与示例见[会话 CLI 使用说明](docs/usage.zh-CN.md#会话命令)。

如需智能体协助管理会话，可使用 npm 包附带的
[`ahub-ctrl` skill](skills/ahub-ctrl)。运行
`ahub-cli skill path ahub-ctrl` 查看目录。

## 安全

Agent Hub 在会话所在的机器上读取会话记录，并通过 tmux 控制已连接的 CLI 会话。
模型访问与身份认证由所配置的 CLI 负责；Hub 不管理 API 密钥或 CLI 凭据。

服务器默认仅监听回环地址，交互和管理功能没有应用层登录保护。对外开放前，请添加身份认证
（例如内置 mTLS）并限制访问。参阅[安全说明](docs/usage.zh-CN.md#从其他设备访问)。

## 文档

- [使用与配置](docs/usage.zh-CN.md)
- [技术参考（英文）](docs/reference/README.md)
- [开发与截图（英文）](docs/development.md)
- [架构决策（英文）](docs/adr/README.md)

社区：[LINUX DO](https://linux.do/)
