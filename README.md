# CHS — 嘉義車長班表（A/B/C 組・零個資 PWA）

因應個人資料保護法設計的純前端班表查詢與多人對比網頁（iOS Safari / Android Chrome 通用，支援加入主畫面離線使用）。

## 隱私與架構特色

- **零個資上雲**：網站只託管公開的嘉義 A/B/C 組班表規則（`public/data/schedule.json`，完全不含任何員工姓名或工號）。
- **純本機儲存**：所有人員自訂名稱、基準日（限班表生效日 `2026-07-01` 含以後）與基準班號皆 100% 儲存在使用者自己手機的 `localStorage`，不傳送任何伺服器。
- **核心功能**：
  1. **個人**：今日進度卡、乘務時間軸、未來 7 天、整月月曆，頂部一鍵切換自己或同事。
  2. **多人**：多日班表矩陣（7 / 14 / 30 天）＋一鍵篩選**共同放假日（同休）**，點任一班格即可展開當日明細。
  3. **車次**：僅顯示我名單裡的人當日值乘車次，含搜尋、只看未開、起迄站與里程順逆向篩選。
  4. **名單**：自訂人員管理（支援輸入車次反查班號＋明後天預覽防呆）、名單即時狀態快照、一鍵本機備份碼（換手機 3 秒還原）。

---

## 部署架構（GitHub `JHC63/CHS` + Cloudflare Pages / Workers）

- **正式網址**：`https://chs.crew-schedule.workers.dev/`
- **GitHub Repository**：`https://github.com/JHC63/CHS`（branch `main`）
- **靜態輸出目錄**：`public`（定義於 `wrangler.jsonc`）
- **自動部署設定（選配，一次綁定）**：前往 Cloudflare Dashboard → **Workers & Pages → `chs` → Settings → Build** → 連接 GitHub `JHC63/CHS`（Branch `main`、Build command 留空、Deploy command `npx wrangler deploy`），之後只要在 GitHub 網頁上傳新版 `public/data/schedule.json` 按 Commit 就會自動更新！也可隨時在本機執行 `npm run deploy` 立即更新。

---

## 台鐵改點時如何更新班表（方式 A：Google Sheet 一鍵匯出）

1. 開啟你的班表 Google Sheet → 上方選單「**擴充功能 → Apps Script**」。
2. 新增指令碼檔並貼上 `gas-export/ExportScheduleJson.gs` 全部內容儲存（此腳本絕不讀取 `Staff` 分頁）。
3. 重新整理 Google Sheet → 點上方「**📤 公開班表匯出 → 匯出嘉義 A/B/C 公開班表 JSON**」。
4. 輸入新班表生效日（如 `2026-07-01`）→ 點「**⬇️ 下載 schedule.json**」。
5. 直接在 GitHub 網頁版（或本機 git）將下載的檔案覆蓋至 `public/data/schedule.json` 並 Commit，Cloudflare Pages 就會自動更新上線！

---

## 本機開發與測試

```powershell
# 執行核心邏輯與零個資測試
npm test

# 啟動本機預覽伺服器（http://127.0.0.1:4173）
npm run dev
```
