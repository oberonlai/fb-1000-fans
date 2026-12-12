# Facebook 朋友互動關係圖

把你下載的 Facebook 資料封存，轉成可以探索的互動關係圖：誰跟你最親近、朋友之間的小圈圈、哪些重要的人被你忽略了、歷年貼文吸引哪些圈子回應。

## 功能（五個頁籤）

- **關係圖**：你位在中心，朋友依「小圈圈」分成各自獨立的粉彩領地；節點大小與濃淡是該時期（截至游標月、近一年）的親密度，節點顏色＝主圈子顏色，附加圈子以小色點標示。底部時間軸只有一個橘色游標，可拖曳或播放逐月瀏覽歷史。
- **親近好友**：泡泡圖，泡泡越大越親近，最親近的在正中心、由內而外遞減；打包為確定性佈局（不重疊、無大空隙），月份變化時平滑移動後停穩。
- **好友**：三種排序共用一個清單與搜尋——親密度排行、共同朋友、重要但被忽略（附理由標籤、衰退曲線與「被忽略指數」0–100 的說明）。點一列直接開啟朋友明細卡（互動拆解、歷年互動長條圖、個人頁連結）。
- **小圈圈**：自動分群（以朋友間連結做 label propagation 推估）與自訂群組並列；自動圈可直接改名（預設為中性的「圈子 N」，不捏造語意），可建／改名／刪除自訂群組，成員可用拖曳或選單在圈子間移動，支援「主圈子＋附加圈子」多重歸屬。
- **貼文分析**：歷年各小圈圈對你貼文的回應量堆疊圖（可切年／月、hover 看數值），點圈子看最能吸引該圈的歷史貼文與主題標籤。

圖面最多顯示親密度前 1,000 位（排行榜與搜尋涵蓋全部）。所有人工修改（圈子命名、自訂群組、多重歸屬、權重）都會保存，並可匯出／匯入 JSON 備份。

## 專案結構

```
client/
  index.html              入口頁
  build.mjs               前端打包（@hatch/space-sdk 的 buildClient）
  src/
    main.tsx              React 進入點
    App.tsx               全部 UI：Canvas 關係圖／泡泡圖、清單、小圈圈、貼文分析、匯入與備份
    api.ts                型別化 RPC 客戶端（型別直接來自 server/src/actions.ts）
    parseArchive.ts       Facebook 封存解析器（在瀏覽器本機執行，只萃取統計）
    demoData.ts           示範資料產生器（固定種子、純虛構）
    theme.css             Tailwind v4 主題與全域樣式
server/
  src/actions.ts          後端 actions：資料集、頭像、圈子、命名、歸屬、備份的存取
  src/schema.ts           Drizzle schema
drizzle/                  SQLite migrations（0001–0009）
demo-data.json            示範資料的獨立 JSON 版（與 demoData.ts 產出相同，1000 位虛構朋友）
DATA-PLAN.md              資料來源、設計決策與修訂紀錄
space.json                Muse web artifact 中繼資料
package.json              相依套件與 scripts
```

技術棧：React 19 + TypeScript、Canvas 2D 自繪圖表、TanStack Query、Tailwind CSS v4；後端為 TypeScript server actions + Drizzle ORM（SQLite）。

## 如何在本機跑起來

先決條件：[Bun](https://bun.sh)（專案以 Bun 為執行與打包工具）。

```bash
bun install
bun run typecheck   # client + server 型別檢查
```

執行環境說明（重要）：本專案原本是 Muse 的 TypeScript web artifact（Space），完整運行需要 Muse 的 Space 執行環境——它提供 server actions 的 RPC 端點、每專案 SQLite 資料庫與 blob 儲存（`ctx.db` / `ctx.blobs`，見 `server/src/actions.ts` 的 `defineAction` 用法），`bun run build` 也由該環境驅動（`client/build.mjs` 的 `buildClient()` 有環境守衛，無法在一般終端機直接發佈）。

自行接手開發的建議路徑：

1. **只改前端**：`client/src` 是標準 React + TypeScript，`api.ts` 的介面就是 `server/src/actions.ts` 的 `Actions` 型別；換成自己的後端時，只要提供相同簽名的 18 個 actions（`getDataset`、`importDataset`、`clearDataset`、`getAvatars`、`importAvatars`、`listCircles`、`createCircle`、`renameCircle`、`deleteCircle`、`listAutoCircleNames`、`setAutoCircleName`、`resetAutoCircleName`、`getMemberships`、`setPrimaryCircle`、`addSecondaryCircle`、`removeSecondaryCircle`、`clearMemberships`、`importBackup`）即可，前端不需改。
2. **純本機版**：把 actions 改以 IndexedDB／localStorage 實作（資料量見下方格式說明），即可做成完全離線的單機工具；`parseArchive.ts` 與所有圖表計算本來就在瀏覽器端執行。
3. **看示範資料**：`demo-data.json` 是完整的示範資料集，可直接餵給任何相容的後端 `importDataset`，或在前端以 `DEMO_DATASET`（`demoData.ts`）取代。

## 如何申請與匯入 Facebook 資料封存

申請（在你自己的 Facebook 帳號操作）：

1. Facebook →「設定和隱私」→「設定」→「你的 Facebook 資訊」（或「帳號管理中心」→「你的資訊和權限」）→「下載你的資訊」。
2. 選擇：格式 **JSON**、媒體品質「低」、日期範圍「**所有時間**」。
3. 勾選類別：訊息、貼文、留言和心情（comments and reactions）、社團、個人檔案資訊、朋友和追蹤者。
4. 送出申請，等 Facebook 準備完成後下載 ZIP（可能有好幾包，全部下載）。

匯入（在本頁面操作）：

1. 切到「我的資料」，打開右上「設定」→「匯入封存」，選取下載的 ZIP（可多選）。
2. 解析**全部在你的瀏覽器本機完成**：解析器只萃取統計（誰、何時、互動幾次、朋友清單與成為朋友時間、你自己的貼文文字與回應者），**訊息原文不讀取、不儲存**；送往儲存的只有彙總後的數字與你自己的貼文。
3. 匯入完成自動切換到真實資料；重新匯入新封存會整批取代舊資料。

注意：封存裡**沒有**朋友頭像，也通常沒有朋友的個人頁網址；頁面只在封存本身帶有網址／username／ID 時才顯示「前往個人頁」，不會自己捏造。朋友之間的連結（共同朋友、小圈圈）是從封存訊號（同篇貼文留言、共同群組對話）**推估**的，不是 Facebook 官方的共同朋友資料。

## 用 bookmarklet 取得頭像並匯入 avatars.json

封存拿不到頭像，所以頭像走這條路，全程在你自己的瀏覽器本機完成、不經任何伺服器：

1. 在本頁面「設定」→「朋友頭像」，把「抓 FB 朋友頭像」連結**拖到瀏覽器書籤列**。
2. 開啟你已登入的 Facebook 朋友清單頁 `https://www.facebook.com/friends/list`，點該書籤。
3. 它會自動捲動載入全部朋友，逐張擷取姓名、個人頁網址與頭像（嘗試縮小成約 100×100 的 JPEG data URL；被跨網域政策擋下時退回存頭像網址），顯示進度、可點按取消，完成後自動下載 `avatars.json`。
4. 回本頁面「設定」→「朋友頭像」→「匯入頭像包」，選 `avatars.json`。
5. 對應規則：**個人頁網址／ID 優先、姓名次之**；同名衝突會列出讓你逐一確認或跳過，最後回報成功／衝突／未對應數量。對應上的頭像會存起來並顯示在關係圖、泡泡圖、排行榜、小圈圈與明細；沒對應到的維持姓名首字頭像。示範模式只做對應測試與回報，不會把真人頭像套到虛構朋友身上。

## 資料格式說明

### 資料集（getDataset 回傳 / importDataset 寫入）

```jsonc
{
  "ownerName": "帳號顯示名稱",
  "friends": [
    {
      "name": "朋友姓名",
      "profileUrl": "https://www.facebook.com/… 或 null（封存未提供時）",
      "friendSinceMs": 1338547200000,        // 成為朋友時間（epoch ms），封存未提供時 null
      "months": [
        {
          "year": 2012, "month": 6,          // 以 Asia/Taipei 的年月計
          "likes": 12,        // 他對我貼文的按讚／心情
          "comments": 5,      // 他對我貼文的留言
          "msgSent": 20,      // 我傳給他的訊息數
          "msgReceived": 23,  // 他傳給我的訊息數
          "wall": 7,          // 我去他牆上互動總數 = wallComments + wallLikes（舊匯入可能只有總數）
          "wallComments": 4,  // 我去他牆上貼文的留言
          "wallLikes": 3,     // 我對他貼文的按讚／心情
          "groupMsg": 2,      // 他在共同群組對話中的發言數
          "tagged": 1         // 我在自己貼文標記他的次數
        }
        // 只含「有紀錄」的月份（稀疏）
      ]
    }
  ],
  "edges": [{ "a": "姓名甲", "b": "姓名乙", "weight": 9 }],  // 朋友間連結（推估）與權重
  "posts": [
    { "ts": 1650000000000, "text": "我自己的貼文文字",
      "responders": [{ "name": "姓名", "kind": "comment" /* 或 "like" */ }] }
  ]
}
```

親密度分數在前端即時計算：`留言×3 ＋ 訊息×2 ＋ 按讚×1 ＋ 牆上互動×2`（預設權重，可在「設定」調整並保存），時間窗為「截至游標月、近一年」。

### avatars.json（bookmarklet 產出 / 頭像包匯入）

```jsonc
[
  { "name": "朋友姓名",
    "profileUrl": "https://www.facebook.com/username 或 …/profile.php?id=…",
    "avatar": "data:image/jpeg;base64,…（或頭像圖片網址）" }
]
```

### 備份檔（設定 → 匯出備份 / 匯入備份）

```jsonc
{
  "app": "fb-friend-graph-backup", "version": 1, "exportedAt": "ISO 時間",
  "weights": { "comments": 3, "messages": 2, "likes": 1, "wall": 2 },
  "manualCircles": [{ "id": "c-…", "name": "群組名" }],
  "autoCircleNames": [{ "index": 3, "name": "自訂圈名" }],
  "memberships": [
    { "friendName": "姓名", "primary": "auto:3 或 manual:<id> 或 null",
      "secondary": ["auto:5", "manual:<id>"] }
  ]
}
```

圈子鍵（circleKey）格式：自動圈 `auto:<communityIndex>`、自訂群組 `manual:<circleId>`。

### demo-data.json

`client/src/demoData.ts` 以固定種子產生的完整示範資料集（1,000 位虛構朋友、2,741 條連結、138 篇虛構貼文、14 個虛構圈子），欄位與上列資料集格式相同，另含 `clusters`（姓名→圈子索引）與 `clusterLabels`。人物與貼文皆為虛構。原始產生邏輯（含 5,000／20,000 人壓力測試規模）在 `demoData.ts`。

## 不想等官方匯出

若你有已授權的 Facebook 連接器，可以把下面這段提示詞連同網址交給你的助理（例如 Muse）。它只該讀你自己的資料，做成官方匯出格式的 ZIP。下載後到網站的「設定 → 匯入封存」選進來，先看近期預覽；官方完整匯出到了再匯入覆蓋。

這個網站本身沒有 Facebook 連接器，也不會替你向 Facebook 要資料。提示詞要求對方不要用瀏覽器翻頁抓取，也不要抓別人的資料。

```text
請幫我抓取我最近一個月的 Facebook 資料，產出可匯入 Friends-1000 的檔案，讓我不用等官方匯出就能先看到近期成果。

抓取方式（重要）：
- 只用已授權連接的 Facebook 連接器讀我自己的資料，不要用瀏覽器自動化翻頁爬取，不要抓別人的資料
- 循序節制請求；遇到速率限制或授權被拒絕就停下來告訴我，不要重試繞過
- 期間：最近一個月，請在 metadata 寫明實際起訖日期

要抓的內容：
1. 我自己的貼文：貼文 ID、時間、連結、貼文文字
2. 每篇貼文的留言者：姓名、個人頁連結、留言次數、最後留言時間（不要存留言原文）
   重要：每則留言記錄必須保留它屬於哪篇貼文（post_id），網站靠這個算共同留言推估的共同朋友；遺失連結共同朋友會全變 0
3. 每篇貼文的按讚／心情總數與類型分佈（若連接器不提供按讚者名單，不要捏造，標示缺漏）
4. 我的朋友清單：姓名、個人頁連結（抓不完就標示 partial，並註明抓到幾位）
5. 不要抓 Messenger 私訊

產出格式：比照 Facebook 官方匯出（Export your information, JSON）結構的 ZIP，檔名 facebook-quick-export.zip，內含：
- your_facebook_activity/posts/your_posts__check_ins__photos_and_videos_1.json（每篇貼文帶 post_id 自訂欄位）
- your_facebook_activity/comments_and_reactions/comments.json（comments_v2，每則留言帶 post_id 連結到對應貼文，時間用實際留言時間，不要全部蓋同一擷取時間）
- your_facebook_activity/friends/friends.json（friends_v2；沒有成為朋友日期時 timestamp 用 0 並註明缺漏）
- your_facebook_activity/profile_information/profile_information.json（我的姓名與個人頁連結）
- _quick_import_metadata.json（註明期間、來源為連接器近期抓取、partial 限制：按讚只有總數無名單、訊息未含、朋友清單可能不完整；並註明共同朋友為同篇貼文共同留言推估、非官方數字）
時間用 Unix timestamp 秒，中文保持正常 UTF-8，不要做官方的亂碼式編碼。

完成後把 ZIP 傳給我，並告訴我抓到幾篇貼文、幾位互動者、朋友幾位，以及任何缺漏。之後我要把這個 ZIP 上傳到 https://friends-1000.service-24c.workers.dev/ 匯入看近期預覽；等官方完整匯出好了，我會再匯入覆蓋補齊歷史。
```

## 隱私說明

- Facebook 封存 ZIP **只在你的瀏覽器本機解析**，原始檔案不離開你的裝置；系統只保存彙總統計（每位朋友每月各類互動次數）、朋友清單資訊與你自己的貼文文字，**不保存、不顯示任何訊息原文**。
- Bookmarklet 只在你自己登入的 Facebook 朋友頁執行，擷取結果只下載成你本機的 `avatars.json`，不回傳任何網站。
- 示範資料為純虛構，與真實資料完全分開存放與標示。

## Cloudflare Workers

This project builds to a static site served by a Cloudflare Workers assets-only Worker (`wrangler.jsonc`, name `friends-1000`, directory `./dist`, SPA fallback). Live URL: https://friends-1000.service-24c.workers.dev

- Build: `npm install && npm run build` → output in `./dist` (`npm run typecheck` for types).
- Data stays in the browser: the archive is parsed locally and everything (dataset, avatars, circles) is stored in the visitor's IndexedDB. No Facebook data is sent to any server, D1, KV or API.
- Live site: https://friends-1000.service-24c.workers.dev . `server/` and `drizzle/` are kept for reference but are not part of the build.
