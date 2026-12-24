# HKTRPG Voice 0A · 隔離收音驗證

[追蹤 #1052](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/issues/1052) · 只限 0A。正式 Bot 不載入此目錄。沒有正式指令、資料庫、索引、音訊檔案、上傳、混音或 AI。0B–6 不在本 PR 範圍內。

## 離線重跑

專案根目錄使用現有 Yarn 及 Jest。一般測試不需安裝原型的原生依賴、不讀取 Craig 目錄、不登入 Discord。CI 的獨立 ARM64 工作只安裝隔離套件並執行離線預檢與 SDK 測試。

```sh
yarn install --frozen-lockfile
npm run lint
npm test -- --runInBand test/voice/phase-0a.test.js
npm run test:unit -- --maxWorkers=2
```

原型用獨立的 npm lockfile。需要 Node.js 24.22.1 或以上、可執行的 FFmpeg（含 libopus）及 ffprobe。套件安裝需網絡。下列檢查在本機完成。

```sh
npm ci --prefix scripts/voice-0a
node scripts/voice-0a/offline.js --preflight
node scripts/voice-0a/sdk-check.js
```

- 預檢列出平台、架構、系統、可取得的 glibc、Node、套件版本及 FFmpeg 版本。以本機 DAVE session 核對原生模組初始化，另用測試脈衝做 Opus 及 FFmpeg 往返。若輸出 `opusscript`，須記錄 `nativeFailure`，不可當作原生 Opus 通過。
- SDK 測試使用真正的 discord.js 限量快取、VoiceReceiver、SSRC 對照、訂閱及解碼器，模擬連線及加密就緒。一人發起後，注入兩條不同封包數目的音軌，驗證三輪清理。另用記憶體內的測試 adapter 觸發 0.19.2 的斷線處理，核對只有首次加入及退出可以傳送，SDK 自動重入會被攔截。沒有連線到 Discord，不能證明 DAVE 協商、解密或 UDP 可用。
- 正式版由 `scripts/voice-0a/package-lock.json` 固定。若 [#11553](https://github.com/discordjs/discord.js/issues/11553) 的訊號次序、[#11653](https://github.com/discordjs/discord.js/issues/11653) 的解密失敗、重連後失聲或時間資料不足可重現，先停止並排除環境原因。按 Issue 在另一隔離副本比較[指定提交](https://github.com/discordjs/discord.js/tree/0dd570ad24d9f03ef2da8952fa3d7ade41d30308/packages/voice)，記低 SHA、鎖定依賴及當時的輸出格式。此 PR 未切換開發版。

SDK 測試把實際 adapter 收到的兩個事件依次送入正式版，僅攔截開網絡連線的一步。狀態先到時兩事件齊備後能進入網絡設定。伺服器先到時 0.19.2 沒有再次觸發設定，模擬 20 秒後仍停在 Signalling 並安全清理。固定提交在狀態到達時另有觸發路徑。上面是離線重現與源碼比對，未在目標環境做兩版實際連線比較。

## 本機 Craig 樣本

只處理已獲授權的本機 FLAC。手動指定目錄，路徑不要寫入儲存庫。沒有自動搜尋下載資料夾、解壓、讀字幕、播放、轉錄或上傳。

```sh
node scripts/voice-0a/offline.js --craig "<local FLAC directory>" 600
```

按所在資料夾分組，各軌從相同秒數抽取最多 15 秒，任何一軌太短或無法確認長度，該組從頭抽取。FFmpeg 透過記憶體管道輸出 48 kHz 雙聲道 PCM。每軌使用獨立 Opus 編碼器與解碼器，每個完整的 20 ms 音框經過與真人入口共用的 Track，總時長不符即失敗。第一條有訊號的樣本另做 FFmpeg Opus 往返。

`activeFiles` 計算至少有一個解碼後音框 RMS 高於 −50 dBFS 的軌數。`multiTrackBins` 是同組同一相對 20 ms 位置有兩軌或以上超過門檻的次數。聲量包括背景聲，不能推算講者人數或證明同步。輸入與輸出計數可能因有損編碼及延遲不同。沒有原始 RTP 或真人標記，不能從 FLAC 確認身份、掉包或授權。

## 真人入口 · 另行批准後才可操作

僅供獨立測試 Application。確認測試私隱聲明、聯絡及撤回途徑、指定測試者和時段，使用一個私人 guild、一個普通語音頻道及一個只有測試者可見的文字頻道。由測試負責人事先取得參與者的錄音許可，告知全員本次不留樣。包括可能中途加入的人，未獲准者不要進入測試頻道。測試者使用耳機。不得使用正式 Bot、正式憑證或正式主機。Oracle 操作需另外批准。

| 程序環境變數 | 用途 |
|---|---|
| `VOICE_0A_APP` | 測試 Application／Bot 使用者 ID，Bot 只加入測試 guild |
| `VOICE_0A_GUILD` | 私人測試 guild ID |
| `VOICE_0A_ROOM` | 語音頻道 ID，Bot 有 View Channel、Connect 並預留一個位置 |
| `VOICE_0A_TEXT` | 控制頻道 ID，所有測試者可見及可用指令，Bot 有 View Channel、Send Messages 及編輯自己訊息的能力 |
| `VOICE_0A_TOKEN` | 專用測試 Token，只由秘密管理工具注入程序，不提交、不輸出 |

### 一人啟動

沿用 [Craig 的 /join 操作方式](https://craig.chat/commands/)。本原型只限指定測試房，收音提示設在指定文字頻道。使用 Gateway 接收互動，測試 Application 不設定 HTTP Interactions Endpoint。只開 Guilds、GuildVoiceStates。沒有逐人投票、同意人數門檻或重新收集確認的模式。指令使用權與錄音許可由私人測試安排事先處理。

1. 另獲註冊授權後才用 `node scripts/voice-0a/live.js --register`。只在測試 guild 新增缺少的 `/join`、`/stop`，遇到同名異用途指令即停。沒有全域註冊或批次覆寫。註冊後退出，不加入語音。
2. 另獲真人測試授權後才用 `node scripts/voice-0a/live.js --live`。此模式只核對指令和發出控制訊息。兩個模式都拒絕從 CI、Jest 或 test 啟動。啟動程序及玩家進房均不會自動收音。
3. 在指定語音頻道的任何一位測試者，在控制頻道執行一次 `/join`。可單人開始，同一輪重複指令不開新連線。Bot 加入後核對 Gateway、DAVE 和來源，待「已開始錄音」訊息更新成功才訂閱。已知玩家正常進出會加入或關閉對應音軌。新訂閱不沿用舊音源，身份或來源不確定則停收。
4. 任何在場玩家均可用 `/stop` 或「停止收音」取消連線或結束全場。連線上限 20 秒，每輪最多收音五分鐘。刪除控制頻道即停，收音期間每 10 秒刷新控制訊息，失敗或上次成功更新超過 15 秒即停。未開 GuildMessages，單獨刪除訊息可能到下一次刷新才察覺，仍可用 `/stop`。按 Ctrl+C 結束程序。
5. 等 Bot 離房及訂閱清理完成才可再用 `/join`。晚到的 Bot 入房事件觸發退出。不能確認離房時先停止程序，查明 Bot 的實際語音狀態，再重啟取得新快照。收到空 endpoint 須等重新分配。Gateway 重播、語音自動重試及玩家重入不會重開已結束的輪次。

| 實測 | 需要的證據 |
|---|---|
| 2 人 | 一人用 `/join`，Bot 加入時發言只測有否持續失聲。顯示「已開始錄音」才測短答，A 單獨數數，B 單獨讀字母，再重疊 3 次、長靜音及輪流短答。用已知相對時間標記對照兩軌活動區段。完成 3 次獨立進出、同一人 3 次離開再加入，另測連線中斷及重新 `/join`。 |
| 3 人 | 第三人正常加入及離開、非發起人停止、加入未確認即取消、上一輪遲到事件、無權指令、控制頻道失效。核對停止界線及舊音訊不會流入新軌。 |
| 10 人 | 預留 Bot 名額。只由一人用 `/join`，核對完整名單、單一連線及十軌訂閱。另測重複指令及非發起人停止。模擬不能替代實測。 |

## 如何讀取結果

每輪結束輸出技術摘要，不含使用者 ID、原始 Gateway 事件、驗證碼、金鑰或音訊。`round` 是程序內的輪次。`events` 為兩個 Gateway 回應的次序及相對毫秒。正式版 `networkSteps` 的 0–4 依次是開啟語音 WebSocket、識別、UDP 探測、協議選擇及就緒，5、6 表示恢復或關閉。`dave` 代表已通過加密狀態檢查，還須兩軌有可核對的語音。安全逾時只證明清理有效。

`tracks` 按本輪訂閱建立次序排列。玩家重新入房會建立新軌。`received` 計有效串流的回呼，`delivered` 計通過來源檢查的封包，`decoded` 計成功解碼數。`bufferedByApp` 只計應用層額外排隊的音訊。時間以本輪正式收音後的單調時鐘毫秒計，`activeSeconds` 由第 0 秒起計，列出有訊號的秒段。`activityMs` 交替記錄高於及回落音量門檻的毫秒標記，首個值代表開始。`durationCounts` 按每包解碼時長（毫秒）統計。`arrivalGapsMs` 列出相隔超過 150 ms 的相鄰到達時間，期間的聲音未知。最多保留 1,000 個切換標記及 100 個間隔，超額標示 `truncated`。`decodedMs` 由 PCM 樣本數換算。`maxIntervalMs` 包含靜音，不等同掉包。正式版訂閱輸出 Buffer，缺少的 RTP、原始 UDP 數及無法觀察的網絡偵測延遲記為 null。若有 AudioPacket，序號向前跳躍僅記作 `sequenceSkips`，不跨來源比較時間戳。`stopMs` 是本機處理停止事件至撤銷接收資格的時間，不包括偵測延遲。

未有真人及目標機證據的項目保持未勾選。不得因離線測試通過而開放試點或開始 0B。`GuildVoiceStates` 影響整個 shard，即使只處理白名單內的 guild，同一 shard 仍會收到其他 guild 的事件。模擬注入其他 guild 的 100 個更新，測試指定名單及授權不受影響。SDK 測試另驗證快取淘汰。正式環境事件量、CPU 及記憶體負載未知。

## 停用及回滾

先按停止並退出程序，確認測試 Bot 已離開語音頻道，撤銷測試憑證及移除測試訊息。若曾註冊指令，核對測試 Application、guild 和指令 ID，只移除本次新增的兩條測試指令。關閉程序不會自動刪除指令。未合併可直接關閉 PR。合併後可回退本 PR 的獨立提交。沒有資料庫索引、遷移、正式指令、排程、正式設定或音訊檔案要回復。
