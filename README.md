# 分帳小幫手

靜態 PWA，使用 Firebase Realtime Database 保存群組與分帳資料。

## 執行檢查

使用 Node.js 22 或 24，無須安裝套件：

```sh
node scripts/check.cjs
```

也可執行 `npm test`。檢查包含完整 JavaScript 語法、本機資產、重複 HTML ID，以及所有回歸測試。
每次 GitHub push／pull request 都會在 Node.js 22 與 24 自動執行；測試不連接正式 Firebase。

詳細測試範圍及 SDK fixture 授權見 [tests/README.md](tests/README.md)。

## v7 修正

- 本機儲存空間滿載或拒絕存取，不再將已成功的雲端操作誤報為失敗；當頁保留設定並提醒複製群組碼。
- 損壞的最近群組快取與 Firebase 稀疏陣列不再使畫面載入中斷。
- 自訂分攤只讀取實際份額，避免特殊姓名或數字姓名被誤計個人分攤。
- 群組切換忽略過期的訂閱回呼。
- 程式依賴載入失敗時顯示重試畫面；不清除儲存資料。
- 修正 PWA manifest 的啟動網址、範圍及圖示尺寸宣告。

帳務儲存仍需網路。自動化檢查不代表已驗證所有實體裝置或正式 Firebase Rules；請勿把公開前端中的身份選擇當成安全的登入驗證。
