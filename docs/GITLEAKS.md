# 本機提交前檢查

使用 [Gitleaks 8.30.1 官方發行檔](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)。下載符合平台的壓縮檔，核對發行頁 SHA-256 後解壓。Windows x64 的 ZIP 摘要為 `d29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e`。

在 PowerShell 指向解壓後的執行檔，先手動測試。

```powershell
$env:GITLEAKS_BIN = 'C:\Tools\gitleaks.exe'
node scripts/check-staged.js
node node_modules/jest/bin/jest.js --runInBand --testMatch='**/test/**/*.test.js' --runTestsByPath test/check-staged.test.js
```

測試使用臨時 Git 儲存庫及合成資料。缺少指定版本或檢查失敗均會中止提交。只檢查 staged 變更，輸出不會包含檔案內容。未設定環境變數時從 PATH 尋找 gitleaks，測試會略過真實掃描案例。

## 選用 Git hook

先用 `git config --show-origin --get core.hooksPath` 及 `git rev-parse --git-path hooks/pre-commit` 檢查現有設定。若已有 hook，保留現有流程並在其中加入 `node scripts/check-staged.js || exit 1`。沒有現有設定和 hook 時，可在包含這些檔案的分支執行 `git config --local core.hooksPath .githooks`，並確保 Git 所在環境可以找到 Node.js 和 Gitleaks。此設定影響同一儲存庫所有工作樹，切換到沒有這個 hook 的分支便不會執行。只有在原本沒有設定時，才用 `git config --local --unset core.hooksPath` 還原。
