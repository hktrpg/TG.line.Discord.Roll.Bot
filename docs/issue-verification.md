# 2026-12-12 公開 issue 核對紀錄

核對範圍是 [43 個當時開放的 issue](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues?q=is%3Aissue%20is%3Aopen)。主線基準為 [8846544a](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/commit/8846544ade608580265987609b09e4fb2b1d4850)。以下結果來自源碼、本機測試和合成資料。沒有改動正式資料庫、平台帳戶或部署設定。未列作通過的驗收條件仍待確認。

## 可重現的問題與改動

| Issue | 觀察與修改 | 驗證範圍 |
| --- | --- | --- |
| [#1041](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1041) | `.at` 和 `.cron` 漏讀等號兩邊有空白的角色資料及沒有換行的末行。兩者共用同一解析器。 | 測試涵蓋 CRLF、保留正文、移除參數、權限及缺漏資料。沒有呼叫正式 webhook。 |
| [#470](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/470) | Gateway 預取的 `reply_to` 在寫入 TXT 時遺失。現時會從 Discord 訊息參照取回原文，顯示回覆對象及首行。原訊息已刪除或無法讀取時保留回覆正文。 | 以實際 Worker 產生的 TXT 檔驗證有、無時間兩種模式。沒有讀取實際頻道。 |
| [#1037](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1037) | 連線重試可能等待自己的 Promise。並發請求現共用同一條重試流程，首次成功會發出連線通知，重連保留其他模組的監聽器。 | 假時鐘模擬離線、同時連線、恢復及再次連線，首次訂閱只觸發一次。未逐一登入各平台。 |
| [#1044](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1044) | 首次連線與重連沿用同一 `mongoURL`。錯誤日誌遮蓋 MongoDB URI。 | 本機 TLS 測試見下文。 |
| [#1042](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1042) | 公開角色卡在對話框載入前嘗試掛載。私人卡重複登入會累積回應監聽器。改為等待載入、使用 `socketManager` 及清除逾時或已完成的監聽器。 | Chrome 146、Vue 3、jQuery、本機 Socket.IO 及模擬資料。對話框延遲 450 ms，原版公開清單未掛載，私人卡登入兩次收到三次回應。修正後兩頁均能載入清單，兩次登入處理兩次，斷線重連後每次擲骰只送出一次。首次檢查使用模擬翻譯及對話框，後續自動測試使用實際翻譯程式。 |
| [#1045](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1045) | 原版移除兩處 `unsafe-eval` 後，公開和私人角色卡都出現 `script-src` 拒絕動態編譯的錯誤，Vue 無法完成掛載。 | 兩頁改用預編譯模板及 Vue runtime。實際瀏覽器測試已通過，沒有 eval 違規。新團錄及舊劇場的測試見下文。 |
| [#1043](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1043) | 加入可選的 Gitleaks 暫存區檢查。 | 臨時 Git 儲存庫容許普通提交，攔截僅留在暫存區的合成樣本，輸出不包含樣本。安裝方式見下文。 |

兩個 issue 的相關程式只存在於指定來源分支。各自保留原有基準，主線修復分支沒有引入這兩套功能。

- [#1046](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1046) 的 [www 修復](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/commit/313e5989515d7d12c7748bc8e0b360ff4386df07) 補回 `collectPlayerNames` 匯出。用一則訊息重現 TypeError。修復後透過本機 HTTP 測試預覽、匯入及讀回，也測試背景匯入的共用入口。資料模型使用記憶體替身。
- [#1047](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1047) 的 [pairmode 修復](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/commit/caca61a2f859e5479c80d661a490b74dc753802d) 避免配對碼流入一般日誌及 ntfy。操作員需在互動終端明確執行 `bash scripts/check-qrcode.sh --show`。離線測試涵蓋換碼與隱藏內容。仍須用獨立測試手機及空白 LocalAuth 目錄驗證首次連線、收發、沿用目錄重啟、再次收發和集中日誌，未驗收前保留來源分支。

## [#1049](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1049) 架構清單

| 項目 | 變更及限制 |
| --- | --- |
| 1. 索引 | 21 處 Schema 選項改為在編譯 model 前呼叫 `schema.index(keys, options)`，保留獨立的唯一性選項及已存在的單欄宣告。測試直接檢查 Mongoose 9 的 `schema.indexes()`、集合名稱和 timestamps。正式索引狀態未知。 |
| 2. 轉發設定 | 取消 `forwardedMessage` 的程序內讀取快取，刪除改用 `findOneAndDelete`。驗證使用者、來源訊息、固定 ID 及排序查詢在改動後會重新讀取。其他資料快取維持原狀。 |
| 3. 備援 | Primary 及 Standby 共用巢狀 `needsLocal` 處理。父指令已執行時只執行子指令，保留原有回覆組合、`LevelUp`、`statue` 及 `skipExp`。子指令失敗時不重播父指令。 |
| 4. 停機 | reload、shutdown 和終止訊號會停止接單，等候執行中工作及 HTTP 回覆，最長 30 秒。健康檢查顯示 `draining`，經認證可查 `inFlight`。未開始的請求回傳 503、`WORKER_DRAINING`、`started: false`。已有收據的請求回傳 409。到期中斷屬結果未明，不能據此重新擲骰或寫入。 |
| 5. 延後處理 | 每項未計算工作開始前覆核 TTL。測試同批慢工作令下一項逾期，及傳送失敗後只重送既有結果。 |
| 6. 指令初始化 | 模組載入時同步掃描相對於程式的 roll 目錄，掃描失敗或目錄為空會中止啟動。驗證首次呼叫、讀取失敗和不同工作目錄下的指令搜尋，亦修正說明清單及部分素材路徑。 |
| 7. 語言 | `.lang` 回覆通知呼叫端清除相應快取。可選的 MongoDB change stream 處理其他程序的更新，並避免舊查詢覆蓋新值。詳見下節。 |
| 8. 載入成本 | 抽出 Discord 頭像 helper，延遲載入 token 圖像依賴。兩版各五個全新 Node 程序，用 `--expose-gc` 量度載入 `roll/token` 並呼叫 `prefixs()` 的中位數。時間由 652 降至 468 ms，RSS 增量由 59 降至 38 MiB，heap 增量由 23 降至 15 MiB。只適用於此測試，未量度整個 Gateway 或 Worker，未全面分拆 metadata。 |
| 9. 連線預算 | 預設 Mongoose 每程序最少 1、最多 5，按總額 100 除以 20 個 cluster 計算。載入排程模組時 Agenda 另有 client，最少 5、最多 50。停止處理 job 仍可能需要查詢或寫入。未依推算改動連線池，尚欠實際程序數目、連線使用量和等候時間。 |
| 10. 觀測 | 已分拆排空及頭像功能。仍需按指令和執行模式量度 p95、排隊時間及 fallback 原因，並串連 requestId。未做正式流量測試。 |

## 網頁 CSP 與瀏覽器重測

角色卡頁使用 [Vue runtime-only](https://vuejs.org/guide/scaling-up/tooling.html#note-on-in-browser-template-compilation)。網頁程序首次提供 `/common/card-render.js` 時會編譯儲存庫內固定的主卡和選卡清單模板，將結果連同 Vue runtime 保留在記憶體。請求參數、使用者及卡片資料不參與編譯。更新兩份模板時須重新啟動網頁程序及刷新頁面。

- `/card`、`/publiccard` 及對應的 card、card2、publiccard、publiccard2 子域根路徑共用同一個回應函式。角色卡回應的 `script-src` 和 `script-src-elem` 均移除了 `unsafe-eval`，仍允許原有的行內腳本。沒有對全站套用相同變更。
- 執行 `yarn install --frozen-lockfile` 後，以 `yarn test:card-csp` 啟動本機測試。需有 Puppeteer 可用的 Chrome。使用本機測試資料、實際 Vue、jQuery、Socket.IO、翻譯程式和模擬翻譯詞條。網站頁首及 Bootstrap 彈窗使用替身，非本機的頁面網絡請求受攔截。測試涵蓋 450 ms 延遲、搜尋欄翻譯、兩次私人登入、重連、選卡、點擊擲骰按鈕、回覆數及 CSP 回報。

### Discord HTML 團錄及舊劇場

- 新團錄由 `roll/export.js` 使用 `views/discordlog-new.html` 產生。原版在禁止動態編譯的 Chromium 中錄得 3 次 eval 違規。現時每個程序首次匯出時只預編譯儲存庫內的模板，之後才注入各自的密文。更新模板須重啟執行匯出的程序。原始示範頁保留完整 Vue 3，匯出檔只載入相同版本的 runtime。已產生的舊 HTML 不會重寫。
- `views/theater.html` 是主線的舊模板，未見 `core-www.js` 為它註冊專用路由。移除動態編譯權限後，Pixi 5.3.7 原先無法初始化。現在使用同版本的 CSP 轉接程式，明確告知它動態編譯不可用，避免其啟動測試觸發違規。圖層改用原生選項，按舞台順序更新，濾鏡只查找 9 個列明的物件。沒有改動獨立的 Theater Studio 分支。
- 兩種頁面各自透過 HTML meta 收緊 `script-src`，仍保留行內腳本。套用網站 Helmet 設定，以本機 Chromium 驗證新匯出頁拒絕錯誤密碼、解密 GCM 或舊 CBC 測試資料、搜尋、顯示 3 張圖表及文字雲。舊劇場測試包括圖層排序、全選、套用模糊、忽略未知濾鏡、清除濾鏡及增刪文字。兩頁均無 CSP 回報。測試用本機快取的前端程式、合成資料及圖片替身，攔截外部資源，未驗證正式 CDN、外部樣式和手機排版。
- 自動測試見 `test/export-template-integration.test.js`、`test/roll-worker-phase3g-export-story.test.js` 及 `test/theater-csp.test.js`。涵蓋 Vue 版本和完整性雜湊、Worker 匯出內容解密、圖層和濾鏡。這些測試不需連接 Discord。

## 複合索引唯讀核對

`scripts/compound-indexes-1049.json` 列出 20 個集合合共 32 組索引，當中 5 組為唯一鍵。單元測試核對清單和 Mongoose 實際登記的欄位次序及唯一性。工具不載入會自動管理索引的 Bot 啟動程式。

| 指令 | 作用 |
| --- | --- |
| `node scripts/audit-compound-indexes.js` | 預覽目標清單，不連線。 |
| `node scripts/audit-compound-indexes.js --read` | 按集合列出現有索引的鍵及選項摘要，標示已存在、缺少、集合未建立或選項需覆核。 |
| `node scripts/audit-compound-indexes.js --read --duplicates` | 額外統計複合唯一鍵的重複組、超額文件、缺值和陣列文件，沒有輸出逐筆資料。 |

讀取時用獨立的 `HKTRPG_INDEX_AUDIT_URI` 指向指定資料庫，使用唯讀帳戶。工具沒有沿用 `mongoURL`。重複資料統計可能掃描全個集合，逐項執行，每項限時 10 秒，禁止磁碟暫存。報告以非稀疏純量唯一鍵為基準，陣列、特殊排序規則或部分索引需人手覆核。錯誤或逾時代表未完成。工具不提供寫入模式，退出成功只代表已讀取報告。

本機以臨時 MongoDB 的命令監聽驗證核對階段只有 `listCollections`、`listIndexes` 和 `aggregate`。正式資料庫尚未執行。實際建立索引前仍須逐項確認重複資料處理方式、建立次序、負載及回復計劃。

## MongoDB 設定與離線重測

- **索引**　`MONGODB_AUTO_INDEX=true` 才開啟 Mongoose 自動建索引，預設關閉，與 `DEBUG` 無關。新資料庫也要自行安排建立所需索引。既有顯式建索引及 Agenda 自管流程仍須分開核對。上線前先唯讀比對各集合的 `listIndexes()` 和 schema 宣告，再按每組唯一鍵統計重複組及缺值。先處理衝突，逐一審核建立計劃和回復方式。切勿直接對全庫執行 `syncIndexes()` 或移除舊索引。
- **TLS**　按 [MongoDB Node.js 驅動程式文件](https://www.mongodb.com/docs/drivers/node/current/security/tls/)，當簽發者不在系統信任鏈時，在 `mongoURL` 的查詢參數使用 `tls=true&tlsCAFile=...`。CA 須為執行程序可讀的 PEM 檔案，檔案路徑用 `encodeURIComponent` 編碼。保留憑證及主機名稱驗證。測試用臨時 CA 簽發包含 loopback 位址的伺服器憑證，僅在本機啟動 `mongod --tlsMode requireTLS`。應用程式首次連線和斷開後 `restart()` 均能 ping，同一驅動程式用錯誤 CA 另試兩次均遭拒絕。無法由此推斷正式連線狀態。
- **語言同步**　`MONGODB_LOCALE_WATCH=true` 需在有關程序啟用，依賴 [MongoDB replica set 或分片叢集的 change streams](https://www.mongodb.com/docs/manual/changeStreams/)，並會使用連線池資源。停用或監聽失效時，其他程序仍可能等待 300 秒快取過期。啟用時屬非同步通知，沒有跨程序同步讀取保證。執行 `node scripts/test-locale-replica.js` 會在本機建立臨時單節點 replica set，用兩個 Node 程序驗證群組及個人設定，包括已快取的預設值和查無資料。
- **整合測試**　先在隔離終端清除 `mongoURL` 和 `USE_REAL_MONGODB`，將 `MONGOMS_SYSTEM_BINARY` 指向本機 mongod，設定 `MONGOMS_RUNTIME_DOWNLOAD=false`。以下指令只用專案的臨時 MongoDB 測試設定。這套測試會執行寫入，切勿指向正式資料庫。Jest 需要 VM modules 載入 MongoDB 驅動程式的動態依賴。

```sh
node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --no-coverage --testMatch '**/test/**/*.test.js' --globalSetup=./test/global-setup.js --globalTeardown=./test/global-teardown.js --runTestsByPath test/run-after-startup.test.js
```

補跑啟動後測試時發現 `groupid: null` 會繞過驗證，實際寫入無效設定。現時只要更新條件包含 `groupid` 就會驗證，另測試空字串、空白和 undefined。正常毋須群組條件的操作仍可執行。

## [#1043](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1043) 本機提交檢查

1. 從 [Gitleaks v8.30.1 發行頁](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) 下載符合系統架構的壓縮檔和 checksums 檔。用 PowerShell `Get-FileHash -Algorithm SHA256 <壓縮檔路徑>` 或 `sha256sum` 核對雜湊相符後解壓，將執行檔目錄加入目前終端的 PATH。用 `gitleaks version` 確認版本。
2. 在專案根目錄執行 `node scripts/test-staged-secrets.js`。只在臨時 Git 儲存庫安裝 hook，驗證普通提交可通過、合成樣本即使在工作檔被替換仍會被攔截，以及輸出不會印出樣本。
3. 在 `git add` 後執行 `node scripts/check-staged-secrets.js`。只掃描已暫存差異。結束碼 0 表示通過，1 表示攔截，2 表示版本或掃描問題。後兩者均應先在本機處理。
4. 如需自動檢查，可在獨立 checkout 執行 `node scripts/check-staged-secrets.js --install`。安裝器拒絕覆寫既有 pre-commit 或自訂 `core.hooksPath`。Git worktree 共用 hook，各分支都要能讀取腳本及使用相同版本的 Gitleaks，否則會阻止提交。共用環境建議採用上一步的手動檢查。這次沒有變更開發者的 hook。

## 依賴及排程相容性

對 `yarn.lock` 中由 npm 或 Yarn 公開登錄站提供的套件，按名稱和已鎖定版本查詢 npm 批次安全公告，涵蓋開發依賴。從 1,085 個名稱、29 條適用公告降至 1,014 個名稱、11 條公告。這是本次比對的結果，不能用於推斷 GitHub Dependabot 的警報數目或正式環境可受影響程度。升級包括 Mongoose、ws、engine.io、cross-spawn、follow-redirects、fast-xml-parser、qs、basic-ftp 及 unzipper。

- [MongoDB SRV 驗證公告](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) 亦涉及 Agenda 4 使用的驅動程式 4.17.2。現固定 Agenda 4.4.0，以 `agenda/mongodb` 指定 7.9 系列，鎖定 7.9.1。舊驅動程式及其專用的可選依賴已從鎖檔移除。此覆寫超出 Agenda 宣告的版本範圍。直接使用 Agenda 的 `db.address` 仍依賴舊 callback 介面，專案改由 `modules/runtime/agenda-mongo.js` 建立獨立連線，透過 `agenda.mongo()` 提供相容的集合操作。連線池上限、工作集合及索引名稱不變。
- 更新 Agenda 或 MongoDB 前，重跑 `test/agenda-initialization.test.js` 及 `test/agenda-mongo.test.js`。兩個實例共用本機臨時 MongoDB，驗證寫入與修改、工作鎖排他性、停機釋放、接手、週期工作去重、執行到期工作及取消。另以臨時 CA 測試 Agenda 接受有效憑證和拒絕錯誤 CA。DNS 失敗用替身測試，沒有查詢正式 SRV 記錄。
- 尚餘 3 條高風險公告涉及 extract-zip 2.0.1 的[第一條](https://github.com/advisories/GHSA-jmr9-qjv8-65gv)及[第二條公告](https://github.com/advisories/GHSA-7pqw-9j4j-h8q3) 和 [zod 3.25.76](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)。前者用於影音工具安裝及瀏覽器依賴，影音安裝腳本在解壓前會核對指定的 SHA-256。後者由 chromium-bidi 引入。另有 8 條中風險公告涉及 css-what、file-type、glob 和 minimatch。這次沒有強制替換這些套件的大版本。

## 測試結果

主線修復使用 Windows、Node.js 26.12.1、Mongoose 9.13.4 及本機 MongoDB 8.2.1。一般 Jest 測試通過 191 組、2,292 項和 3 個快照。預設跳過的 21 項啟動後測試另以臨時 MongoDB 全部通過，兩次合計 2,313 項。首輪出現工作程序強制退出警告。完整串行檢測找出自動完成測試的定時清理及 MongoDB 降級恢復計時器，已分別清理和取消過期排程。修復後完整並行重測沒有再出現警告。六組相關測試以 `--detectOpenHandles` 重跑，63 項通過，沒有報告未關閉資源。

以獨立目錄執行 `yarn install --frozen-lockfile --ignore-scripts` 驗證鎖檔。另以乾淨目錄及離線快取測試只安裝正式依賴，確認可載入排程模組及編譯匯出模板。安裝器會提示部分指定版本與上游依賴要求不符。兩次均停用安裝腳本，沒有安裝或執行影音工具。以新安裝套件在本機 `NODE_ENV=production` 重跑 Chromium 及索引核對 CLI 亦通過，並未啟動正式服務。DNS 相關測試模擬公開及 loopback 位址，未驗證實際 Discord CDN 連通性。Git worktree 的版本讀取亦已修正，會在共用 Git 目錄尋找分支參照。

兩個獨立來源分支另行測試。Discord 團錄 5 組共 19 項通過，WhatsApp 9 項及通知 shell 測試通過。三個修復分支的改動均通過 ESLint 錯誤檢查及 Gitleaks 暫存區掃描。

## 其餘 issue

| 編號 | 核對結果與後續範圍 |
| --- | --- |
| [#1035](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1035) | `roll/openai.js` 現行入口包括 `.ai`、`.aim`、`.aih`，以 SDK 呼叫 chat completions，該模組沒有登記舊 `.chat`。若需要別名，先測試指令路由與多輪對話，不沿用瀏覽器登入。 |
| [#1036](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1036) | [巴哈姆特舊公告](https://forum.gamer.com.tw/C.php?bsn=60609&snA=2) 未足以確認可新增 Bot。需先確認現行介面，然後按 `await analytics.parseInput(context)` 測試公開與暗骰的回覆對象。 |
| [#1038](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1038) | 現有 `modules/patreon/patreon-sync.js` 透過 CSV 同步會員及 VIP，未發現此流程依賴舊 OAuth 範例。如要另設個人登入，按 [Patreon v2 文件](https://docs.patreon.com/) 分開測試 identity、campaigns、最低權限及拒絕授權。沒有更改授權範圍。 |
| [#1039](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1039)、[#1040](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1040) | TypeScript 遷移和歷史分支索引。建議先以單一模組測試型別、編譯成 .js 後的指令探索與現有啟動方式。沒有還原舊分支。 |
| [#705](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/705)、[#452](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/452) | 已有 Gateway、Worker 和 GitHub Actions。流量及維護成本需要實際負載資料，未新增其他服務或 CI 工作。 |
| [#581](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/581)、[#582](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/582)、[#502](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/502) | 身分組及伺服器共用骰涉及 Discord 訊息連結。可見現有移除反應角色的處理，未能核對連結內完整需求。固定 ID 需先確定涉及哪類資料，轉發訊息已有 fixedId。 |
| [#474](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/474)、[#447](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/447)、[#464](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/464)、[#445](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/445) | 現行角色卡具名動作可取用變數，BCDice 有 `.bc use`，角色卡亦有圖片相關功能。劇場另有分支。這些功能與原提議有重疊，未確認涵蓋任意 `.ch roll` 表達式、全部語法或跨平台同步。 |
| [#513](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/513)、[#501](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/501)、[#487](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/487)、[#469](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/469)、[#466](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/466)、[#465](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/465)、[#463](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/463)、[#461](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/461)、[#458](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/458)、[#456](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/456)、[#446](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/446)、[#440](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/440) | 分別涉及升級通知位置、WhatsApp 群組與排程、指令串接、KP 清單、隨機排序、影音搜尋、自訂描述、塔羅解讀、故事說明、回合提示、輸入狀態及身份派發。屬功能提議，未有足夠資料重現現行功能出錯。 |
| [#484](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/484)、[#479](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/479)、[#444](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/444)、[#443](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/443)、[#442](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/442) | 涉及攻擊判定、開角、範例及房規。規則和輸出需另訂驗收條件，這次沒有更改擲骰結果或角色卡格式。 |
| [#460](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/460)、[#448](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/448) | 關鍵字篩選和加密分組是額外的匯出需求，未改變紀錄取捨及加密格式。 |
