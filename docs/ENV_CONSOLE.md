# HKTRPG 終端設定工具

以專案支援的 Node.js 版本執行，無須安裝 npm 套件。工具只讀寫本機檔案，不會啟動 Bot、試用密鑰、向 AI 發送資料或改動雲端設定。先在有 UTF-8 和 ANSI 支援的終端試用，建議至少 80 × 24。

## 第一次使用

在專案根目錄選擇適合的指令。示範使用合成資料，離開後還原。

| 環境 | 試用 | 管理這份專案的 `.env` |
| --- | --- | --- |
| Linux | `sh ./scripts/env-console/env-console.sh --demo` | `sh ./scripts/env-console/env-console.sh` |
| Windows CMD | `scripts\env-console\env-console.cmd --demo` | `scripts\env-console\env-console.cmd` |
| PowerShell | `.\scripts\env-console\env-console.ps1 --demo` | `.\scripts\env-console\env-console.ps1` |
| 通用 | `node scripts/env-console --demo` | `node scripts/env-console` |

PowerShell 若限制執行腳本，直接用 Node.js 或 `.\scripts\env-console\env-console.cmd`。保留現有執行原則。Windows 寫檔需要內置 Windows PowerShell。設定 `NO_COLOR=1` 可關閉配色。

- `node scripts/env-console --audit` 唯讀檢查結構。沒有檔案時不會建立。
- `node scripts/env-console --preview` 輸出示範選單，適用於非互動環境。
- `node scripts/env-console --file "/absolute/path/.env"` 開啟指定檔案。相對路徑以目前工作目錄為準。請先核對畫面頂部的檔名。
- 不指定路徑時使用工具所在專案的 `.env`。獨立 Git worktree 不會繼承其他目錄的密鑰。新檔只會在確認儲存時建立，不會複製範本值。

## 按鍵和工作流程

1. 按數字 1–9 或 ↑ ↓ 選功能，Enter 進入。用 `/` 搜尋欄位名稱，`A` 查看重複名稱、範本差異及未解析行。PgUp、PgDn 可翻頁。
2. 例如設定 Discord，按 `3`，選 `DISCORD_CHANNEL_SECRET` → `Input key`。在隱藏輸入框貼上單行值，按 Enter 看預覽。請勿在命令列、搜尋框或對話中貼上密鑰。
3. 先停止相關 Bot、Worker 和其他寫入程序。在預覽按 **Ctrl+S** 才會寫入。Esc 取消當前操作或返回，主頁 Q 離開。已儲存的步驟會保留。
4. 新密鑰預設停用。回到功能頁選「啟用此功能」，核對欄位後再次按 Ctrl+S。啟用中的 OpenAI 若新增另一把密鑰，要進入該欄位單獨啟用。
5. 重新啟動相關程序，再核對服務。畫面只反映檔案設定。父程序、服務管理器或容器傳入的同名環境變數仍可能生效。

**只有明確選擇 Remove key 才能移除密鑰。** 輸入完整確認文字，例如 `REMOVE KEY DISCORD_CHANNEL_SECRET`，按 Enter 核對，再按 Ctrl+S。工具不保留可復原副本。移除本機欄位不會撤銷供應商簽發的密鑰。要更換已有密鑰時，須先自行確認有安全的復原來源。

### 停用、啟用和唯讀欄位

| 畫面狀態 | 檔案處理及下一步 |
| --- | --- |
| 已保留 | 在原名加上 `HKTRPG_OFF__`，例如 `HKTRPG_OFF__DISCORD_CHANNEL_SECRET`。啟用功能時還原原名。 |
| 單獨停用 | 在原名加上 `HKTRPG_PAUSED__`。整組重開不會恢復此欄位。 |
| 已填寫 | 檔案有非空值。工具沒有向供應商驗證。 |
| Worker 可用 | OpenAI 開關已關，但 Worker 仍可能使用密鑰。選「收起其餘已填欄位」。 |
| 名稱衝突 | 暫停該欄位的操作。核對原檔的同名、大小寫及已停用版本。工具不會合併重複行。 |
| 唯讀 | 系統安全欄位、資料庫連線、模型參數、未識別項目等只可查看名稱和填寫狀態。 |

密鑰值仍以明文保存在私人檔案，停用時只改名稱。請保護目錄權限，避免放在共用或同步資料夾。密鑰既有引號、註解及其他行會保留。一般開關按 Bot 的實際判斷設定，Voice 的兩個布林開關可變更值。原有尾隨底線一律保留。請勿自行重用上述兩個專屬前綴。

## Voice 語音 AI

從版本庫的主選單按 `2`，再選開啟個人目錄的 `hktrpg-voice.env`。也可以用 `--file` 指定版本庫外的私人 `voice.env`。帳戶 ID 和 Token 分別填入 `HKVOICE_CF_ACCOUNT`、`HKVOICE_CF_TOKEN`，然後啟用轉錄。摘要有獨立開關，使用模型可能產生費用。舊摘要開關會保留，重開轉錄前請先檢查摘要狀態。

預設以 `TRUE` 開啟、`FALSE` 關閉，兼容讀取 `YES`。只接受 `YES` 的舊版原型請加 `--legacy-voice`。工具不改 `HKVOICE_TEST_ONLY` 或測試 Bot 憑證。此工具不包含語音原型，原型須自行載入相應環境變數，開發試錄模式會強制關閉 AI。

## 寫檔及故障處理

- 使用可信任的本機目錄。檔案須為 UTF-8，最大 1 MiB，支援 LF、CRLF、常見等號格式、引號、多行及 `export`。遇到不確定的語法、符號連結或多個硬連結會拒絕寫入。部分特殊檔案系統不支援安全替換時，操作可能失敗。
- 先取得獨佔鎖，建立同目錄的私人暫存檔，再核對原檔、替換及回讀。Linux 以擁有者讀寫權限建立新檔，Windows 限制暫存檔權限並保留原檔存取控制。工具無法約束忽略鎖的外部寫入者。若有衝突或核對失敗，先檢查實際檔案再重開。
- 異常中斷後，`*.hktrpg.lock` 或 `.hktrpg-env-*.tmp` 可能殘留。暫存檔可能含所有密鑰。請先核對沒有其他寫入程序及原檔完整性，切勿提交暫存檔。
- 離線測試可用 `node --test scripts/env-console/checks.cjs`。所有寫入測試使用獨立的合成資料。

## 升級前檢查 OpenAI 端點

**啟動 Bot 或 Worker 前先執行 `node scripts/env-console --audit`**，或在選單按 A。工具會列出密鑰編號及端點變數名稱，隱藏密鑰和實際網址。檢查範圍限於所選檔案，請另外核對容器或服務管理器注入的設定。

| 密鑰編號 | 優先端點 |
| --- | --- |
| 1–10 | `OPENAI_BASEPATH_01_10` |
| 11–20 | `OPENAI_BASEPATH_11_20` |
| 21–30 | `OPENAI_BASEPATH_21_30` |
| 依此類推，91–99 | `OPENAI_BASEPATH_91_100` |

舊版把 10、20 至 90 號密鑰提早分到下一組。修正後這些密鑰**可能送往另一個供應商**。分組端點未設定時會依次採用 `OPENAI_BASEPATH` 和 OpenAI 預設端點。請先核對這些編號，未能確認時先單獨停用。工具不重排任何密鑰。停用或缺少某一把也不會改變其他編號的分組。

若啟用時端點名稱有衝突，設定工具會攔截該次操作。既有設定直接啟動 Bot 不會經過選單。檔案監聽無法保證移除舊程序內所有設定，修改前請停止相關程序，儲存後重新啟動。

## 首次初始化及故障排查

[安全模組](../utils/security.js)、[Worker](../modules/roll-worker/ensure-token.js) 和設定工具共用[檔案寫入機制](../utils/env/storage.js)。自動初始化只會在末尾補上缺少的 `SALT`、`JWT_SECRET`、`SESSION_SECRET`、`ENCRYPTION_KEY`、`API_SECRET` 和 `ROLL_WORKER_TOKEN`。各程序按需要初始化。已載入程序的非空密鑰不會被寫回檔案。

- 初次安裝可沿用新版範本中的註解。既有短密鑰保留原值並提示檢查，請先評估舊資料、登入及驗證相容性，再安排輪換。
- 必要欄位明確留空、停用、重複或大小寫有衝突時，若沒有已提供的程序密鑰，初始化會中止。請核對原始設定或安全備份，勿隨意另設密鑰。從未使用過的全新安裝若沿用舊範本，可在核實後將空白佔位行加上 `#`。
- 共用同一份檔案的啟動程序會等候寫入鎖，取得後重新讀取。若等候約 5 秒仍未取得鎖，請檢查其他程序及目錄權限後重試。若未能確認 Worker Token 已保存，程序會停止初始化，避免各自使用不同的臨時值。
- 獨立主機或唯讀容器請透過部署環境提供一致的安全密鑰和 Worker Token。檔案鎖只適用於共用同一檔案的程序。
- 需要回滾時先停止程序並保留目前私人檔案。回到舊程式前再次核對十位邊界的端點，舊版可能重寫短密鑰及原檔格式。切勿用範本覆蓋已有的設定。

## 後續建議

- [OpenAI 開關](../roll/openai.js#L3) 仍會接受任何非空字串，Worker 另有啟用條件。請透過選單停用，避免直接填寫 `FALSE`。
- 範本混合密鑰、模型、價格、額度和執行參數。後續可先建立欄位清單，標記型別、負責模組、別名及預設值，再分離非機密模型參數。
