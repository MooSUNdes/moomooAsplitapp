# 帳務回歸測試

在專案根目錄執行（建議使用 CI 同樣的 Node.js 22 或 24，無額外套件，也不需 `npm install`）：

```powershell
node scripts/check.cjs
```

若已安裝 npm，也可使用 `npm test` 或 `npm run check`，三者使用同一入口：檢查完整 inline module（包含事件綁定與啟動）、classic scripts、inline event handlers、`sw.js` 與 `festive.js` 語法，檢查靜態 HTML 重複 ID、HTML／CSS 引用及 Service Worker 核心資產是否存在，再自動執行所有 `tests/**/*.test.cjs`／`.mjs`／`.js`。遠端 CDN 不下載；完整 module 連同 Firebase import 宣告只進行語法檢查，不解析網址或執行。這些靜態檢查不是完整 HTML/CSS 驗證器，也不能取代瀏覽器操作。

僅執行靜態檢查可用 `node scripts/check.cjs --static-only`；僅執行目前根目錄下的回歸測試可用：

```powershell
node --test tests/*.test.cjs
```

測試從 `index.html` 讀取實際應用程式函式，以 Node VM 執行；移除 Firebase import，並在事件綁定前停止載入。DOM、localStorage、交易提交為記憶體替身，沒有雲端讀寫或網路連線。

`firebase-serialization.test.cjs` 另使用與 App 相同的官方 Firebase 10.8.0 驗證／序列化程式，直接檢查交易回傳的原始物件，再進行複製；可抓出 `Object.create(null)` 在模擬交易中被複製成一般物件後掩蓋的錯誤。SDK fixtures 已包含於 tests/fixtures，無須下載或安裝套件，不初始化 Firebase app/database。

覆蓋範圍：

- 整元分攤金額守恆、無效金額與自訂負值／小數。
- 自訂分攤的真實 SDK 格式相容性、24,030 元分為 8,010／10,000／6,020，以及儲存失敗保留表單。
- 已還款支出的財務欄位保護、標題日期更正、舊小數資料原值保留。
- 重複確認／取消還款、其他人的最新還款資料、陳舊確認與表單。
- 成員改名與移除時的並行變更、舊資料物件列表、空值與未知欄位保留。
- 群組碼碰撞與重試上限、交易失敗及未提交不得誤報成功。
- 淨額為零卻仍同時有應付與應收時的結清提示。
- 刪除支出與空群組的並行還款／新增帳目保護、儲存設定與幣別變更保護，以及成員新增驗證。
- 當月預設統計、無當月資料顯示零、跨年及重載群組、全部／歷史月份選擇。
- 越南盾建群與整數帳務保存、統計幣別顯示，以及既有帳目的幣別保護。
- 舊版刪除的歷史成員仍可由現存交易對方確認／取消還款，確認期間成員變更則中止。
- Service Worker 核心檔案下載失敗不得完成安裝，伺服器錯誤時保留可用頁面快取。
- 自動更新：已等待／安裝中的新版、啟動與回到前景、恢復網路、定期檢查、同時檢查與慢速下載。
- 首次安裝與未受控制頁面、跨分頁啟用、手動檢查結果、草稿與儲存中保護，以及失敗不得清快取／重載。

`harness.cjs` 的交易替身可在第一版提案後加入並行寫入，再重新呼叫原始 transaction callback；只有最後成功提交的資料會寫入記憶體。這驗證應用層的重試邏輯，但不替代 Firebase Rules、安全驗證或真實瀏覽器端到端測試。

## GitHub 自動檢查

`.github/workflows/tests.yml` 上傳到儲存庫後，會在每次 push、pull request 或手動觸發時，在 Node.js 22／24 執行相同 `npm test`。只有 `contents: read` 權限，不保留 Git credentials、不啟用套件快取、不使用 repository secrets，也不部署網站或寫入 Firebase。是否將檢查設為合併或部署的強制門檻，需要另行設定 GitHub 規則；目前 workflow 本身不會阻擋既有 GitHub Pages 部署。

Actions 固定至官方 v7.0.0 的完整 commit SHA，來源：[actions/checkout release](https://github.com/actions/checkout/releases/tag/v7.0.0)、[actions/setup-node release](https://github.com/actions/setup-node/releases/tag/v7.0.0)。更新 Actions 時需重新核對 release 與 SHA，不應只替換成可變動的 major tag。
