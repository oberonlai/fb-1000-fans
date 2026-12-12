export const MUSE_PROMPT = `請幫我抓取我最近一個月的 Facebook 資料，產出可匯入 Friends-1000 的檔案，讓我不用等官方匯出就能先看到近期成果。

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

完成後把 ZIP 傳給我，並告訴我抓到幾篇貼文、幾位互動者、朋友幾位，以及任何缺漏。之後我要把這個 ZIP 上傳到 https://friends-1000.service-24c.workers.dev/ 匯入看近期預覽；等官方完整匯出好了，我會再匯入覆蓋補齊歷史。`;
