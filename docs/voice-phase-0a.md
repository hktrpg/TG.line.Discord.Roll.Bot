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
- SDK 測試使用真正的 discord.js 限量快取、VoiceReceiver、SSRC 對照、訂閱及解碼器，模擬連線及加密就緒。注入兩條不同封包數目的音軌，驗證三輪清理。另用記憶體內的測試 adapter 觸發 0.19.2 的斷線處理，核對只有首次加入及退出可以傳送，SDK 自動重入會被攔截。沒有連線到 Discord，不能證明 DAVE 協商、解密或 UDP 可用。
- 正式版由 `scripts/voice-0a/package-lock.json` 固定。若 [#11553](https://github.com/discordjs/discord.js/issues/11553) 的訊號次序、[#11653](https://github.com/discordjs/discord.js/issues/11653) 的解密失敗、重連後失聲或時間資料不足可重現，先停止並排除環境原因。按 Issue 在另一隔離副本比較[指定提交](https://github.com/discordjs/discord.js/tree/0dd570ad24d9f03ef2da8952fa3d7ade41d30308/packages/voice)，記低 SHA、鎖定依賴及當時的輸出格式。此 PR 未切換開發版。

## 本機 Craig 樣本

只處理已獲授權的本機 FLAC。手動指定目錄，路徑不要寫入儲存庫。沒有自動搜尋下載資料夾、解壓、讀字幕、播放、轉錄或上傳。

```sh
node scripts/voice-0a/offline.js --craig "<local FLAC directory>" 600
```

按所在資料夾分組，各軌從相同秒數抽取最多 15 秒，任何一軌太短或無法確認長度，該組從頭抽取。FFmpeg 透過記憶體管道輸出 48 kHz 雙聲道 PCM。每軌使用獨立 Opus 編碼器與解碼器，每個完整的 20 ms 音框經過與真人入口共用的 Track，總時長不符即失敗。第一條有訊號的樣本另做 FFmpeg Opus 往返。

`activeFiles` 計算至少有一個解碼後音框 RMS 高於 −50 dBFS 的軌數。`multiTrackBins` 是同組同一相對 20 ms 位置有兩軌或以上超過門檻的次數。聲量包括背景聲，不能推算講者人數或證明同步。輸入與輸出計數可能因有損編碼及延遲不同。沒有原始 RTP 或真人標記，不能從 FLAC 確認身份、掉包或授權。

## 真人入口 · 另行批准後才可操作

僅供獨立測試 Application。確認測試私隱聲明、聯絡及撤回途徑、指定測試者和時段，使用一個私人 guild、一個普通語音頻道及一個只有測試者可見的文字頻道。告知全員本次不留樣。測試者使用耳機。不得使用正式 Bot、正式憑證或正式主機。Oracle 操作需另外批准。

| 程序環境變數 | 用途 |
|---|---|
| `VOICE_0A_APP` | 測試 Application／Bot 使用者 ID，Bot 只加入測試 guild |
| `VOICE_0A_GUILD` | 私人測試 guild ID |
| `VOICE_0A_ROOM` | 語音頻道 ID，Bot 有 View Channel、Connect 並預留一個位置 |
| `VOICE_0A_TEXT` | 文字頻道 ID，Bot 有 View Channel、Send Messages 及編輯自己訊息的能力 |
| `VOICE_0A_TOKEN` | 專用測試 Token，只由秘密管理工具注入程序，不提交、不輸出 |

真人指令為 `node scripts/voice-0a/live.js --live`。缺參數、CI、Jest 或 test 模式均拒絕執行。沒有指令註冊。先核實測試身份及頻道，Bot 只在指定文字頻道發出同意卡。按「拒絕」取消申請，「停止並撤回」停止全場。按同意次序私下回覆本輪軌號。每次中止均撤銷舊同意並清理連線，恢復要再次全員同意。連線等待 20 秒，每輪最長五分鐘，均為原型測試上限。按 Ctrl+C 結束程序。

| 實測 | 需要的證據 |
|---|---|
| 2 人 | 玩家先入房，Bot 加入時發言只測有否持續失聲。顯示「已開始錄音」才測短答，A 單獨數數，B 單獨讀字母，再重疊 3 次、長靜音及輪流短答。用已知相對時間標記對照兩軌活動區段。完成 3 次獨立進出、同一人 3 次離開再加入，另測連線中斷及重新授權。 |
| 3 人 | 首次拒絕、收音中第三人加入、撤回、舊按鈕及新舊連線交錯。觀察收音停止和再次取得同意。 |
| 10 人 | 只准 9 人按同意，核對完整名單、Bot 沒有加入及沒有建立訂閱。不能以模擬代替。 |

## 如何讀取結果

每輪結束輸出技術摘要，不含使用者 ID、原始 Gateway 事件、驗證碼、金鑰或音訊。`round` 是程序內的輪次。`events` 為兩個 Gateway 回應的次序及相對毫秒。正式版 `networkSteps` 的 0–4 依次是開啟語音 WebSocket、識別、UDP 探測、協議選擇及就緒，5、6 表示恢復或關閉。`dave` 代表已通過加密狀態檢查，還須兩軌有可核對的語音。安全逾時只證明清理有效。

`tracks` 按同意次序排列。時間以本輪正式收音後的單調時鐘毫秒計，`activeSeconds` 由第 0 秒起計，列出有訊號的秒段。`decodedMs` 由 PCM 樣本數換算。`maxIntervalMs` 包含靜音，不等同掉包。正式版訂閱輸出 Buffer，缺少的 RTP、原始 UDP 數及無法觀察的網絡偵測延遲記為 null。若有 AudioPacket，序號向前跳躍僅記作 `sequenceSkips`，不跨來源比較時間戳。`stopMs` 是本機處理停止事件至撤銷接收資格的時間，不包括偵測延遲。

未有真人及目標機證據的項目保持未勾選。不得因離線測試通過而開放試點或開始 0B。`GuildVoiceStates` 影響整個 shard，即使只處理白名單內的 guild，同一 shard 仍會收到其他 guild 的事件。模擬注入其他 guild 的 100 個更新，測試指定名單及授權不受影響。SDK 測試另驗證快取淘汰。正式環境事件量、CPU 及記憶體負載未知。

## 停用及回滾

先按停止並退出程序，確認測試 Bot 已離開語音頻道，撤銷測試憑證及移除測試訊息。未合併可直接關閉 PR。合併後可回退本 PR 的獨立提交。沒有資料庫索引、遷移、正式指令、排程、正式設定或音訊檔案要回復。
