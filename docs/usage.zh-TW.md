# 使用與設定

[English](usage.md) | [简体中文](usage.zh-CN.md) | 繁體中文

## 啟動 Hub

```sh
agent-hub
```

開啟 <http://127.0.0.1:4173> 或伺服器輸出的位址，按 `Ctrl-C` 停止伺服器。
安裝與執行要求見 [README](../README.zh-TW.md#快速開始)。

預設從 `~/.codex` 讀取 Codex 工作階段、從 `~/.claude` 讀取 Claude Code 工作階段
（若存在 `~/.gemini/antigravity-cli`，同時讀取 Antigravity CLI 工作階段），且僅監聽本機。
其他裝置存取前，請先設定[遠端存取](#從其他裝置存取)。
若要透過同一個 Hub 管理多台機器上的工作階段，請參閱[使用多個節點](#使用多個節點)。

## 閱讀工作階段

訊息從頭開始隨捲動載入，到達末尾後自動更新。
點選側邊欄的**顯示已封存工作階段**圖示可瀏覽唯讀的封存工作階段。

工作階段可捲動且已載入至少 2 輪對話時，點選捲動箭頭旁的清單按鈕，即可跳至已載入的輪次。
連續的使用者訊息算作一輪。向下捲動對話可載入更多輪次。

## 建立與管理工作階段

點選 **+** 建立工作階段（選擇**其他目錄…**可輸入 Hub 伺服器上已存在目錄的絕對路徑），
選擇[智慧體](#多個智慧體)和可選的啟動設定：

- **Worktree：**在獨立 Git worktree 中啟動，隔離程式碼變更。
- **權限模式：**預設沿用原生設定；Auto 使用原生自動核准；
  YOLO 略過核准提示，Codex 也會停用其沙盒。

關閉建立對話方塊或切換節點後，請先重新整理工作階段列表再重試。伺服器仍可能完成建立。

開啟**工作階段資訊**旁的 **…** 選單管理工作階段。

- **封存工作階段：**確認後停止執行，將工作階段移到封存列表（封存後無法恢復）。
- **刪除工作階段：**確認後永久刪除工作階段歷史。
- **移交繫結：**智慧體透過 `/clear`、`/resume` 或執行計畫在同一終端切換工作階段後，從舊工作階段的選單移交窗格繫結。未傳送的草稿留在舊工作階段。
- **退出工作階段：**停止已連線終端，保留歷史。
- **恢復工作階段：**沿用原智慧體和目錄繼續已退出工作階段；若在其他位置啟動，請先確認原處理程序已退出。

建立與恢復使用 tmux。
啟動若被登入或權限確認阻擋，透過 **工作階段資訊 → 連線 tmux** 或顯示的連線命令在終端完成操作。
不要重新命名 Hub 的 tmux 工作階段或修改其視窗、窗格結構。
詳見 [tmux 要求（英文）](reference/session-interaction.md#tmux-interaction)。

## 傳送提示與檔案

綠色**執行中**標記表示終端已連線。展開**輸入**即可撰寫提示。
預設 **Shift+Enter** 傳送、**Enter** 換行；
在[設定](#瀏覽器設定)中開啟**按 Enter 傳送**可反轉。

展開**終端**檢視 CLI 或中斷目前操作。**工作中**和**閒置**反映終端輸出，不表示任務是否完成。

已傳送提示先顯示為**等待中**，隨後隨工作階段訊息更新；純 slash command 不顯示此預覽。
草稿文字和附件選擇在切換工作階段時保留，重新整理頁面後重設。

### 檔案上傳

透過工具列的 **+** 按鈕（**新增附件**）、貼上圖片或拖放檔案加入附件（支援多檔案，不支援資料夾，單一檔案最大 **20 MiB**）。

附件選單中的**錄製音訊**可將錄音加入草稿；工具列的麥克風按鈕會連同待發附件直接傳送語音指令，即使輸入框處於折疊狀態也能使用，未傳送的文字會保留在輸入框中。

開啟**工作階段資訊 → 上傳記錄**可預覽、下載或刪除已上傳檔案（包括未傳送的上傳）。

傳送附件時，Hub 會將檔案在 [Hub 資料目錄](#設定伺服器) `uploads/` 下的絕對路徑加入提示，
智慧體必須能存取此目錄。
刪除工作階段會觸發背景清理，封存與退出保留檔案。
詳見[上傳參考（英文）](reference/files-and-hosting.md#file-uploads)，
或[檢視上傳記錄截圖](images/zh-TW/ahub-uploads.png)。

## 瀏覽器設定

**設定**在目前瀏覽器儲存語言、主題、預設智慧體、Worktree、權限模式與**按 Enter 傳送**偏好。
權限模式預設值也用於恢復工作階段。
開啟**顯示模型選項**後，建立和恢復工作階段時皆可填寫模型並選擇推理強度。
語言設定不翻譯工作階段或終端原文。

## 使用 CLI

`agent-hub` 啟動伺服器，`ahub-cli` 管理工作階段和發布資源。
用 `ahub-cli --help` 檢視可用命令，加入 `--json` 可取得結構化命令結果。

### 工作階段命令

先啟動 Hub，再從另一終端執行：

```sh
ahub-cli project list
ahub-cli agent list
ahub-cli session list --project /path/to/project
ahub-cli session create --project /path/to/project
ahub-cli session send <id> --message "Explain the failing tests"
ahub-cli session inspect <id>
ahub-cli session inspect <id> --follow
```

傳入 `list` 或 `create` 傳回的 Hub ID。`list` 預設不含封存工作階段（加 `--all` 可包含）；
`inspect` 透過 `--after <ordinal>` 或 `--before <ordinal>` 翻頁，
`--follow` 持續觀察直到 `Ctrl+C`（不會因任務完成自動結束）。

`create` 支援 `--agent`、`--cwd`（保留專案歸屬）、`--worktree`、
`--task`、`--permission-mode <default|auto|yolo>`（或 `--yolo`）、
`--model <name>` 與 `--effort <low|medium|high|xhigh|max>`；
`resume` 保留原智慧體並支援權限模式、模型與推理強度選項。

輸入命令（`send`、`keys`）預設要求終端已連線且閒置，
加 `--force` 可略過閒置檢查（同時允許 `send` 傳送 `/` 開頭的訊息）。
`send` 在貼上前會嘗試清空 CLI 輸入。也可單獨執行 `keys <id> clearInput`。

其他操作包括 `terminal`、`interrupt`、`handoff`、`exit`、`archive`、`delete`；
完整選項見 `ahub-cli session --help`。

預設連線至 `http://127.0.0.1:4173`。用 `AGENT_HUB_URL` 或 `--url` 修改位址；
在[多節點](#使用多個節點)情境下，應直接指向目標節點位址，而非多節點 Hub。
用 `--timeout <seconds>` 調整逾時；
使用私有 CA 時請設定 `NODE_EXTRA_CA_CERTS=/absolute/path/to/ca.pem`。

傳送成功不表示任務完成。
逾時或結束代碼為 `2`（寫入結果不明）時，先用 `list`、`inspect` 或 `terminal` 核查再重試。
停止用戶端不會取消已提交操作，且生命週期命令（包括 `delete`）不要求二次確認。
結果與逾時契約見 [CLI 參考（英文）](reference/session-cli.md)。

## 發布網頁、檔案與差異

在託管資源的機器上執行發布命令，伺服器停止時也可執行。啟動該伺服器時加上 `--hosting`。
單機模式下，直接在 Hub 開啟傳回的路徑。[多節點模式](reference/multi-node.md#hub-routes)下，在目標節點發布，在 Hub 開啟時加上 `/nodes/<id>` 前綴，例如 `/nodes/Mac/files/<uuid>/view`。

預設儲存在 `~/.agent-hub/hosting`。自訂資料目錄時，命令與伺服器必須使用相同的 `--home-dir /path`。

### 發布網頁

發布已建置、包含 `index.html` 的目錄：

```sh
ahub-cli page publish ./demo --project /path/to/project --name demo --title "Design comparison"
```

資源請使用相對路徑。託管網頁與 Hub 同源、以可信程式碼執行，只應發布可信內容。
以相同專案和名稱再次發布即可原地更新並保留 URL
（`--name` 預設取來源目錄名；worktree 請將原專案傳給 `--project`）。

在**網頁**（`/artifacts`）或透過 `ahub-cli page list` / `page delete <id>` 管理已發布網頁。
詳見[託管參考（英文）](reference/files-and-hosting.md#optional-hosting)。

### 分享檔案

發布任意常規檔案（如 `.zip`、`.pdf`、影音或短文字文件）：

```sh
ahub-cli file publish ./dist/release.zip --title "Release archive"
ahub-cli file publish ./notes.md --title "Release notes"
```

可透過 `--filename <name>` 指定下載檔名。

已發布檔案傳回預覽頁 `/files/<uuid>/view`：
1 MiB 以內的 UTF-8 短文字（`.md`、`.json`、`.txt` 等）、
常見圖片、音視訊及 PDF 直接預覽，其餘檔案顯示下載頁。

透過 `ahub-cli file list` 和 `ahub-cli file delete <uuid>` 管理。
詳見[託管檔案參考（英文）](reference/files-and-hosting.md#hosted-files)。

### 分享差異

產生差異檔後發布：

```sh
git diff HEAD > /tmp/review.diff
ahub-cli diff publish /tmp/review.diff --title "Review changes"
```

差異不會過期，透過 `ahub-cli diff list` 和 `ahub-cli diff delete <uuid>` 管理。
參閱[差異參考（英文）](reference/files-and-hosting.md#temporary-diffs)及
[桌面](images/zh-TW/ahub-diff.png) / [手機](images/zh-TW/ahub-diff-mobile.png)預覽。

### 透過智慧體發布

安裝附帶的 [`ahub-link` skill](../skills/ahub-link)，並按名稱請求使用。
執行 `ahub-cli skill path ahub-link` 定位目錄。

## 設定伺服器

啟動時傳入選項，修改後重新啟動。完整列表見 `agent-hub --help`。

| 選項                            | 預設值         | 用途                                                         |
| ------------------------------- | -------------- | ------------------------------------------------------------ |
| `--port <port>`                 | `4173`         | 監聽連接埠，`0` 自動選擇閒置連接埠                           |
| `--home-dir <path>`             | `~/.agent-hub` | Hub 資料根目錄                                               |
| `--hosting`                     | 關閉           | 提供已發布網頁、檔案與差異存取                               |
| `--tmux-socket <path>`          | tmux 預設值    | 使用自訂 tmux socket                                         |
| `--trust-workspace-for-session` | 關閉           | 為本機每次建立或恢復工作階段暫時覆寫 Codex 和 agy 的目錄信任 |

### 多個智慧體

可設定多個 Codex 或 Claude Code 設定目錄，每個目錄使用唯一暱稱。
Codex 目錄包含 `sessions/`，Claude Code 目錄包含 `projects/`。
若存在 `~/.gemini/antigravity-cli`，會自動加入 Antigravity CLI（`agy`）；
也可用 `--agy-agent agy` 明確設定
（僅限一個，且只顯示由 Agent Hub 建立的工作階段）：

```sh
agent-hub \
  --codex-agent 'work=~/.codex-work' \
  --claude-agent 'claude=~/.claude' \
  --agy-agent agy
```

可重複或混合傳入這些選項。明確設定會替換**所有預設智慧體**，建立預設使用第一項。
網頁建立時，側邊欄目前智慧體篩選或預設智慧體偏好優先於第一項。
完整規則見 [智慧體路由（英文）](reference/sessions.md#agent-identity-and-routing)。

使用 `--agent-command '暱稱=可執行檔'` 自訂命令，例如 `--agent-command 'work=/opt/bin/codex'`。
詳情見 `agent-hub --help`。

## 從其他裝置存取

Hub 沒有應用層登入，任何能存取它的人都能閱讀工作階段、傳送輸入和管理工作階段。
請保持預設 `127.0.0.1` 監聽，除非透過反向代理或雙向 TLS（mTLS）設定了身分認證並限制存取。

使用內建 mTLS：

```sh
agent-hub \
  --host 0.0.0.0 \
  --ssl \
  --ssl-cert /path/to/server-fullchain.pem \
  --ssl-key /path/to/server-key.pem \
  --ssl-ca /path/to/client-ca.pem
```

每台裝置需安裝用戶端憑證及私鑰，並信任伺服器憑證。
不指定 `--ssl-ca` 時，HTTPS 僅加密流量，不認證用戶端。
更換憑證或私鑰後需重新啟動。

如需本機 CLI 無用戶端憑證存取，啟動伺服器時另加 `--local-port 4174`，然後執行：

```sh
ahub-cli session list --url http://127.0.0.1:4174
```

此額外 HTTP 入口預設關閉，繫結 `127.0.0.1`；可用 `--local-host <host>` 修改監聽位址。
本機其他使用者和程序也能存取，請勿將外部代理流量轉送到此入口。

## 使用多個節點

在各台機器上安裝同一版本，以 `agent-hub --node-only` 啟動各節點。
託管發布內容的節點需加上 `--hosting`。

以下內網範例中，兩個節點分別監聽各自的內網位址。

```sh
# Mac
agent-hub --node-only --host 192.168.1.10 --port 4174

# Linux
agent-hub --node-only --host 192.168.1.11 --port 4174
```

在 Hub 所在的機器上執行：

```sh
agent-hub --node Mac=http://192.168.1.10:4174 --node Linux=http://192.168.1.11:4174
```

按顯示順序為每個節點加入一個 `--node id=origin`。Hub 預設開啟第一個節點。
在目前選取的節點上執行複製的 tmux 命令。執行 `ahub-cli session`、`project` 或 `agent` 命令時，
請透過 `--url` 或 `AGENT_HUB_URL` 直接連線目標節點位址，而非多節點 Hub。

請將範例 IP 換成 Hub 可存取的位址。
如需使用 HTTPS，請參閱[節點 TLS 設定（英文）](reference/multi-node.md#tls)。

## 疑難排解

- **沒有工作階段：**檢查各智慧體是否包含 `sessions/`（Codex）或 `projects/`（Claude）。
  檢視伺服器輸出中的不可讀或跳過檔案提示。
- **連接埠占用：**改用其他連接埠，例如 `agent-hub --port 4180`。
- **無法傳送輸入：**透過**工作階段資訊 → 連線 tmux**完成 CLI 提示，忙碌時等待，或在可用時使用 **… → 恢復工作階段**。
  封存工作階段唯讀，僅有日誌不代表終端已連線。
- **建立或恢復狀態不明：**重試前檢查 tmux 並重新整理工作階段列表，避免重複啟動。
  關閉頁面不會停止操作，重新啟動伺服器會遺失進度追蹤。
- **上傳中斷：**檢查工作階段已連線後重試。

操作逾時與結果未確認的處理方式見
[管理操作追蹤與復原（英文）](reference/session-management.md#tracking-and-recovery)。

## 移除安裝

停止伺服器後執行：

```sh
npm uninstall -g @someonegg/agent-hub
```

工作階段、worktree、執行中的 tmux 工作階段、上傳檔案和託管快照仍會保留，請按需另行清理。
