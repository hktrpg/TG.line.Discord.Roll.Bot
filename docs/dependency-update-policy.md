# 依賴更新與合併政策

本政策於 2026-12-12 建立，適用 npm/Yarn 與 GitHub Actions 的依賴更新。目標是讓例行更新容易處理，同時保留 Bot 核心相容性的人工判斷。

**目前由 Dependabot 自動開 PR，合併仍由維護者決定。** 本次設定沒有自動合併 workflow；下方「自動合併候選」只是未來可考慮的範圍，必須先完成服務端保護設定，再另行審閱啟用方式。

## 更新排程與分組

設定來源：[`.github/dependabot.yml`](../.github/dependabot.yml)。

| 項目 | 設定 |
| --- | --- |
| npm/Yarn、GitHub Actions 檢查時間 | 每週一 09:00，`Asia/Taipei` |
| npm/Yarn 一般版本更新 PR | 同時最多 5 個 |
| npm/Yarn 冷卻期 | patch 3 天、minor 7 天、major 14 天；其他情況預設 3 天 |
| `dev-patches` | 保留開發依賴的 patch 分組 |
| `lint-minors` | 只合併 `@eslint/js`、`eslint`、`eslint-plugin-import`、`eslint-plugin-n`、`eslint-plugin-unicorn`、`globals` 的 development minor 更新 |
| `actions-nonmajor` | GitHub Actions 的 patch/minor 更新分組；major 各自開 PR |
| PR 標籤、標題 | 使用既有 `dependencies` 標籤；`chore` 加上 Dependabot 的 dependency scope |

冷卻期從套件發布時間計算；期滿後仍需等排程檢查，不是保證期滿當天開 PR。分組只減少 PR 數量，不代表群組內所有套件都獲得自動合併資格。`lint-minors` 不包含 Jest、MongoDB Memory Server 或其他測試工具。

安全更新優先處理，不等待一般版本更新的週期或冷卻期。上述一般版本 PR 上限也不是安全更新的處理上限。安全更新仍須核對可利用性、修補範圍與相容性；若需要 major 升級或正式資料遷移，走核心更新流程，不能為了趕修補而忽略 engines 或關閉測試。既有安全修補紀錄見 [security-dependency-maintenance.md](security-dependency-maintenance.md)。

## 合併分級

| 類別 | 處理方式 |
| --- | --- |
| 已審閱白名單中的低風險 dev patch | 完整檢查通過、正式依賴支線無意外變更時，可列為未來自動合併候選；目前仍人工合併。`dev-patches` 群組不是白名單。 |
| lint minor、其他 dev minor、一般 runtime utility patch/minor | 一位維護者快速核對 changelog、engines、manifest 與完整 lockfile，確認受影響測試通過。 |
| Agenda、Mongoose/MongoDB driver、骰子核心、平台 SDK、瀏覽器與圖片/native 套件 | 不論 patch/minor/major，均人工核對實際使用 API、受影響流程與部署環境；需要時在測試環境驗證並保留回滾方式。 |
| GitHub Actions 更新 | 人工核對權限、inputs、執行環境和結果上傳；patch/minor 分組可一起審閱，major 保持獨立。 |
| 任一 major、Node/安裝流程/CI 修改、資料遷移或檢查失敗 | 不自動合併。先釐清相容性與失敗原因，再更新程式、測試或部署設定。 |

每個 PR 都須看 `yarn.lock` 的完整影響。`devDependencies` 的更新可能同時重解共享的正式 transitive dependency；`resolutions` 也可能覆蓋上游要求的版本。不要只看 PR 標題、SemVer 等級或開發依賴分類決定風險。

## 必要檢查與環境

合併使用目前 PR 的結果；若基底分支更新，先更新分支並等待新結果。一次合併一個 PR 或一個經過審閱的群組，不把不同基底的綠燈直接視為合併後的驗證。

啟用後的 `master` 規則必須要求：

- `CI required` 成功，包含 frozen lockfile 安裝、lint、完整 Jest 與 QR monitor script tests。
- `Analyze (javascript)` 與 `CodeQL` 檢查成功；CodeQL 的分析結果門檻也必須通過，不能只看上傳作業完成。
- PR 分支跟上基底分支，且所有 review conversations 已解決。

實際設定以 [CI workflow](../.github/workflows/ci.yml)、[CodeQL workflow](../.github/workflows/codeql.yml) 與 [master ruleset 範本](../.github/rulesets/master.json) 為準。新增或重新命名工作時，必須一併核對服務端 required checks 的名稱與來源；缺少、略過或取消的核心測試不能當成通過。

目前 CI 與兩份 Dockerfile 使用 Node `24.22.1`，package manager 固定在 `package.json` 的 Yarn 版本。正式映像使用 Alpine，CI runner 使用 Ubuntu；一般 CI 綠燈不等於容器已成功建立。影響 native binary、瀏覽器、postinstall 或安裝流程的更新，需補上相應 Docker build 或安裝 smoke。不要使用 `--ignore-engines` 繞過 Node 不相容。

現有 CI 已包含真實 Worker 子程序與本機 HTTP、真實骰子套件，以及多套 disposable MongoDB 測試。它不代表已登入各平台送訊，也不涵蓋所有正式 connector/啟動情境。核心套件更新應沿用相關的真套件測試，必要時增加針對性驗證；不需要每次 patch 都啟動整個正式 Bot。

## 啟用服務端保護

**提交或合併 `.github/rulesets/master.json` 不會自動啟用 GitHub 保護。** 管理員需另行完成：

1. 合併本次設定，確認 `master` 上的新 CI 可以產生 `CI required`，並確認 `Analyze (javascript)`、`CodeQL` 的實際檢查名稱及來源。
2. 到 **Settings → Rules → Rulesets** 匯入 [master.json](../.github/rulesets/master.json)，確認目標是 `master`，並將 enforcement 設為 **Active**。範本使用 `~DEFAULT_BRANCH`，目前對應 `master`；未來更換預設分支時，規則也會跟隨。
3. 核對 required checks、CodeQL 結果門檻、基底更新及 conversations 規則，確認失敗或過期的 PR 確實被擋下；不要讓例行依賴更新使用 bypass。
4. 確認服務端規則生效後，再另開變更審閱自動合併的精確白名單與觸發條件。這次不啟用自動合併。

若沒有管理權限，將服務端啟用列為待辦，由管理員執行；不得把「範本已在 repository」記成「保護已生效」。

## 已知案例：2026-12-12 查核

以下是制定政策時的案例，並非對 PR 未來狀態的保證；處理時重看當前 head 的差異與檢查。

- [#1031：Agenda 更新](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/pull/1031) 升級至 6.x，涉及 exports、獨立 MongoDB backend 與 jobs/query API 遷移；當時 PR 只改 manifest/lockfile，初始化測試失敗。必須補上應用程式遷移與相應驗證，不能只調整測試 stub 或略過失敗 suite。
- [#1030：骰子套件更新](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/pull/1030) 的 `5.5.4` 要求 Node `^26.0.0`，與目前 CI/Docker 的 Node 24 不相容。保留相容版本，或把 Node 升級作為獨立變更。
- [#1029：MongoDB Memory Server 更新](https://github.com/hktrpg/TG.line.Discord.Roll.Bot/pull/1029) 雖屬 dev minor，lockfile 也更新了 Discord 依賴共用的 `tslib`。它有實際 MongoDB 測試涵蓋，仍須快速人工核對共享依賴及安裝影響。

## 官方設定參考

- [Dependabot options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)：排程、分組、cooldown、PR 上限與 commit-message 欄位。
- [Optimizing Dependabot version update PR creation](https://docs.github.com/en/code-security/tutorials/secure-your-dependencies/optimizing-pr-creation-version-updates)：一般版本更新的排程與冷卻期。
- [Managing rulesets for a repository](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/managing-rulesets-for-a-repository)：匯入範本與啟用規則。
