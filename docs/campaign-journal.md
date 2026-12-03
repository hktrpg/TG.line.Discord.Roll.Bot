# HKTRPG 跑團手帳

網站入口為 `/campaigns`。玩家以現有角色卡帳號登入，亦可在 HKTRPG 私訊以 `.admin account 帳號 密碼` 建立帳號。個人手帳只需 WWW 和 MongoDB。邀請連結七天有效，重新產生會取代舊連結。角色擁有者允許展示後，GM 才能公開該角色簡介。

每次開啟團錄編輯器，儲存方式都預設為「只儲存 GM 草稿」。要更新團員看見的版本，請選「發布給團員」。要同步更新已啟用的公開展示頁，請選「發布給團員並加入公開展示頁」。只儲存草稿時，團員和訪客會繼續看見上次發布的版本。

## 約團與出席

GM 新增場次時可填香港時間（UTC+8），只填日期的場次顯示「時間待定」。「我的團」列出進行中各團裡最接近的一場。當天有確定時間的場次優先，只有日期的場次會顯示至當日結束。

團員在場次頁可以回覆可出席、未確定或請假，亦可撤回。團員可查看彼此的回覆，公開團頁只顯示已公開的團錄與角色。GM 更改開團日期或時間後，所有人需就新時間重新回覆。場次內原有的角色、團錄和私筆會跟隨同一個場次。

## 開發與測試團配置

依專案的 Node 版本及 Yarn lockfile 安裝依賴。WWW、Discord 和媒體處理程序使用同一個 Mongo 資料庫，並以同一個服務 UID 讀寫同一個私有媒體目錄。將該目錄掛到三個程序可見的位置，避開公開網站及匯出目錄。一般文字功能可單獨使用。

| 設定 | 使用位置與用途 |
| --- | --- |
| `mongoURL` | 三個程序共用的 MongoDB 連線。新資料使用 `journal_` 開頭的 collection。 |
| `CAMPAIGN_MEDIA_DIR` | 各程序可讀寫的絕對路徑。錄音、暫存檔與 GM 曲庫使用這個私有目錄。 |
| `CAMPAIGN_VOICE=true` | 在 Discord gateway 啟用語音 intent、接收器與 `/campaign` 指令。用現有指令部署流程註冊至測試 guild。 |
| `CAMPAIGN_PILOT_IDS` | WWW 與媒體處理程序用相同的團 ID 清單控制雲端轉錄和回顧，以逗號分隔。團 ID 可從團頁網址的 `#/g/` 後取得。 |
| `CAMPAIGN_MONTHLY_MINUTES` | WWW 的站方共用上限，按 UTC 月份及所選音軌的實際長度預留。兩人各一小時的音軌需要 120 分鐘。 |
| `CAMPAIGN_AZURE_RESOURCE`、`CAMPAIGN_AZURE_KEY` | 媒體處理程序使用已啟用 Fast Transcription 的 Azure Speech resource 名稱和金鑰。 |
| `CAMPAIGN_RECAP_MODEL`、`CAMPAIGN_RECAP_KEY`、`CAMPAIGN_RECAP_BASE_URL` | 預設沿用 `AI_MODEL_LOW_NAME_1`／`AI_MODEL_LOW_NAME`、`OPENAI_SECRET_1` 及其服務端點。若回顧端點使用不同的協定、主機或連接埠，請提供該服務的專用 `CAMPAIGN_RECAP_KEY`。 |
| `CAMPAIGN_FFMPEG` | 可指定 FFmpeg 執行檔。預設使用已安裝的 ffmpeg-static，其次使用 PATH 上的 ffmpeg。 |

從 Bot 專案根目錄執行 `yarn start:campaign-worker`，持續處理轉檔、逐字稿、回顧和到期清理。音檔準備完成後，在場次頁核對預估分鐘數並勾選要轉錄的音軌。雲端傳送依 GM 的確認啟動。Azure 預設使用香港粵語，各場次可選台灣華語。金鑰只留在服務環境。

## 跑一次線上團

1. GM 建團、新增角色及場次。在場次頁按「配對 Discord」，在已加入的語音頻道執行 `/campaign bind` 並輸入配對碼。配對碼限一次，十分鐘有效。Bot 需能查看頻道、連線、發言並在語音頻道的文字區張貼通知。
2. GM 使用 `/campaign record`。每位玩家用 `/campaign consent` 同意後才收音；`/campaign withdraw` 或離開頻道會停止該人音軌。使用 `/campaign status` 查詢。GM 可另外在場次頁依時代、氛圍和緊張度選曲，並即時控制播放。
3. `/campaign end` 完成錄音。場次頁可重新整理狀態、對應發言角色及回聽。若使用 Craig，可直接上傳 FLAC／AAC、包含各人音軌的 ZIP，或 WebVTT／SRT。字幕可即時校稿；同場次有音檔時亦可指定字幕回聽音軌。
4. 測試團完成轉錄或匯入字幕後，系統會產生繁中回顧草稿。GM 可在校稿後再產生建議稿，並決定是否發布。團員的私人筆記與文字團錄持續保存。錄音下載只開放給團員，到期後由持續運行的媒體處理程序清除音檔。

## 驗證與重試

`yarn test --runInBand test/campaign-journal.test.js` 會開啟臨時 MongoDB，測試音軌與字幕匯入、媒體轉換、並行額度、權限及清理。可用 `MONGOMS_SYSTEM_BINARY` 指向已安裝的測試用 mongod。設定 `JOURNAL_TEST_CHROME` 為 Chrome 執行檔路徑，會一併驗證 GM 儲存草稿、訪客查看已發布版本，以及切換場次時的筆記和配樂操作。測試使用自製音訊及模擬雲端回應。

Azure 工作每十分鐘音訊寫入一次進度。正常失敗可在場次頁重試；若工作在送出後遺失回應，該片段會標記待核對並保留預留額度。先按媒體 ID、請求時間及 Azure 用量核實接受情況。確認未計費時，管理員可執行 `node scripts/campaign-worker.js --confirm-unbilled 媒體ID` 釋放該片段供 GM 重試。無法確定的請求保留待核對狀態。

正式試團應使用兩個自願參與的 Discord 帳號實測 DAVE 語音、遲到、同時說話、撤回與播放配樂，並以獲准的 Azure 測試額度核對粵語夾英文、人名、回聽時間與費用。內建配樂的原始樂譜在 `scripts/render-campaign-music.js`，授權資訊隨音檔放在 `assets/campaign-music`。
