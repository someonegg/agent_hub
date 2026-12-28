# <img src="public/icons/icon-192.png" alt="" width="32" height="32" align="absmiddle"> Agent Hub

[English](README.md) | [简体中文](README.zh-CN.md) | 繁體中文

Agent Hub 是用於管理 Codex、Claude Code 和 Antigravity CLI（`agy`）工作階段的網頁控制台，
支援單機和多節點。
按專案瀏覽工作階段、跟進最新回覆，並從電腦或手機繼續工作。

![切換節點並操作 Agent Hub 工作階段](docs/images/zh-TW/ahub-intro.gif)

<details>
<summary>手機截圖</summary>

<img src="docs/images/zh-TW/ahub-mobile-catalog.png" alt="手機上的專案導覽" width="260">
<img src="docs/images/zh-TW/ahub-mobile-reader.png" alt="手機上的工作階段與已回答問題" width="260">
<img src="docs/images/zh-TW/ahub-mobile-composer.png" alt="手機上的訊息輸入與圖片附件預覽" width="260">

</details>

## 快速開始

執行要求：

- macOS 或 Linux，Node.js >=22.13 與 npm
- 上述 CLI 中至少有一種已在本機設定
- tmux，用於建立、恢復工作階段和互動

Hub 預設讀取 `~/.codex` 和 `~/.claude`。
若存在 `~/.gemini/antigravity-cli`，Hub 會自動啟用 `agy`，並顯示透過 Hub 建立的工作階段。
詳見[多個智慧體設定](docs/usage.zh-TW.md#多個智慧體)。

全域安裝並啟動 Hub：

```sh
npm install -g @someonegg/agent-hub
agent-hub
```

開啟 <http://127.0.0.1:4173>。按 `Ctrl-C` 停止伺服器。
介面預設英文，在側邊欄底部開啟 **Settings → Language → 简体中文 / 繁體中文** 即可切換。
選擇儲存在目前瀏覽器。

智慧體、連接埠與可選網頁／差異託管設定見[使用與設定](docs/usage.zh-TW.md)。

升級時再次執行 `npm install -g @someonegg/agent-hub@latest`。
從原始碼執行請參閱[開發指南（英文）](docs/development.md)。

## 多節點模式

在執行受支援 CLI 的各台機器上以 `agent-hub --node-only` 啟動節點。
啟動 Hub 時，為每個節點加入一個 `--node id=origin`。
使用網頁頂部的標籤切換節點。

啟動指令和網路設定見[使用多個節點](docs/usage.zh-TW.md#使用多個節點)。

## 功能

- **多智慧體統一檢視** — 在電腦或手機上按專案
  瀏覽單機或多節點的 Codex、Claude Code 和 `agy` 工作階段。
- **即時可讀的對話體驗** — 瀏覽歷史記錄的同時跟進最新回覆，
  完整呈現 Markdown、程式碼、表格、數學公式、計畫和互動提示。
- **完整工作階段生命週期** — 建立工作階段（支援可選 git worktree）、
  恢復已退出工作階段、隨時中斷執行，以及封存或刪除記錄。
- **即時互動與檔案上傳** — 直接在工作階段頁面傳送提示、回覆提問，並上傳圖片或檔案。

## 內建技能

Agent Hub 內建了三個基於 `ahub-cli` 的技能：

- **[`ahub-link`](skills/ahub-link)** — 將智慧體產出的頁面、檔案和 diff 發布為連結，
  手機上直接檢視
  （[託管設定](docs/usage.zh-TW.md#發布網頁檔案與差異)）。
- **[`ahub-ctrl`](skills/ahub-ctrl)** — 讓智慧體相互發現、檢視和操作彼此的工作階段。
- **[`ahub-task`](skills/ahub-task)** — 跨多個工作階段編排任務，讓智慧體像小團隊一樣協作。

執行 `ahub-cli skill path <name>` 檢視技能目錄，
也可在指令碼中直接使用 `ahub-cli session`（支援 `--json` 結構化輸出）。
詳見[工作階段 CLI 使用說明](docs/usage.zh-TW.md#工作階段命令)。

## 工作階段互動

在工作階段頁面傳送提示、回覆提問並控制執行狀態，也可錄製音訊、拍攝照片、貼上圖片或拖放檔案，預覽後傳送。
上傳儲存、清理和限制見[檔案上傳](docs/usage.zh-TW.md#檔案上傳)；
快捷鍵、螢幕控制、中斷與工作階段移交
詳見[與工作階段互動](docs/usage.zh-TW.md#傳送提示與檔案)。

<details>
<summary>檢視工作階段互動截圖</summary>

<img src="docs/images/zh-TW/ahub-session-interaction.png" alt="工作階段、已回答問題、快捷控制與訊息輸入" width="900">

</details>

## 安全

Agent Hub 在工作階段所在的機器上讀取記錄，並透過 tmux 控制已連線的 CLI 工作階段。
模型存取與身分認證由所設定的 CLI 負責；Hub 不管理 API 金鑰或 CLI 認證資料。

伺服器預設僅監聽回送位址，互動和管理功能沒有應用層登入保護。對外開放前，請新增身分認證
（例如內建 mTLS）並限制存取。參閱[安全說明](docs/usage.zh-TW.md#從其他裝置存取)。

## 文件

- [使用與設定](docs/usage.zh-TW.md)
- [技術參考（英文）](docs/reference/README.md)
- [開發與截圖（英文）](docs/development.md)
- [架構決策（英文）](docs/adr/README.md)

社群：[LINUX DO](https://linux.do/)
