# WWW 功能開關

每個網站功能喺 `available/` 有一個同名 JavaScript 模組。喺 `enable/` 放同名普通檔案，重新啟動 WWW 程序就會啟用。啟用檔可以留空，載入器只讀檔名。移走該檔再重啟即可停用，功能原始碼保留喺 `available/`。Git 預設包括所有啟用檔。

例如 `enable/busstop.js` 同時控制 `/busstop`、報站、捷徑及 `bus`、`bus2` 根網址。啟動日誌會列出實際啟用嘅功能。現有 `CREATEWEB`、`API`、`WWW_CARDTEST` 同平台設定仍然適用。設定按程序讀取，有多個 WWW 實例時要分別重啟。

| 功能 | 入口 |
| --- | --- |
| home、chat | 產品首頁、聊天室與個人小屋、聊天室骰組目錄／自動完成 |
| dice-api、roll | 公開擲骰 API、手機擲骰頁 |
| card、publiccard | 私人及公開角色卡、各自嘅 Socket 事件 |
| character、player、signal | 角色／玩家 PNG 卡、Signal to Noise |
| busstop、patreon | 巴士到站同捷徑、Patreon 會員管理 |
| logs、theater | 匯出紀錄及舊連結、劇場頁及劇場 API |

新增功能時，在 `available/` 匯出功能定義。簡單頁面可沿用 `player.js` 嘅 `path`、`view`、`hosts`。複合功能用 `mount(app)` 掛路由。自訂處理嘅單層路徑要列入 `reserved`，以免停用後被舊聊天室短網址接管。對應首頁或共用選單連結加上 `data-www-feature` 屬性。
