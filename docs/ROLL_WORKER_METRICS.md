# Gateway 及 Worker 指令延遲

在需要量度的 Gateway 和 Worker 程序設 `ROLL_WORKER_METRICS=true` 後重啟。預設關閉，毋須新增資料庫、管理指令或 HTTP 端點。每個程序獨立保留最近 512 次已辨認模組的 parse 嘗試。首筆完成後輸出統計，其後有新樣本時每分鐘最多再輸出一次。沒有背景計時器。

- `command` 是指令模組名，同一模組的別名會合併。Gateway 的 `mode` 為 primary、standby、embedded、blocked 或 deferred。Worker 程序內則為 worker。
- `p95Ms` 按最近樣本排序，取第 ⌈0.95 × 樣本數⌉ 個值，向上取整至毫秒。Gateway 計及路由及備援時間，Worker 只量度真正執行的 parse，不包括重用收據。兩者會重疊，不能相加。
- `queueP95Ms` 只計重播嘗試由最初入隊至該次開始的累計時間。沒有重播時為 null。重試會另計一次 attempts，不代表獨立玩家或成功次數。`reasons` 為每次最後記下的路由或失敗原因。
- 程序內可經 `require('./modules/roll-worker/route-metrics').summary()` 查看分組，`recent()` 讀取逐次記錄副本。用 requestId 對照兩端及排隊重試。會改動資料的指令沿用原來的請求編號，其他指令另用追蹤編號，避免影響收據及去重。統計日誌不包含逐次編號、輸入、回覆、帳號、房間或原始錯誤。

以相同指令組合及相同程序角色比較前後樣本。未識別的聊天、角色卡獨立 action 路徑、等候期間過期而未重播的工作和最終平台送達時間並不在此量度範圍。
