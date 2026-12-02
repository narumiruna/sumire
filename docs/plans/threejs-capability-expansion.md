# Three.js 場景工具擴展計畫

Created: 2026-12-02
Updated: 2026-12-02

## 狀態與目標

本文件隨 [PR #362](https://github.com/narumiruna/sumire/pull/362) 維護，說明從有限幾何場景走向完整 3D 製作工作流的分階段計畫。它不是「所有 three.js API 已開放」或「所有階段已完成」的宣告。

目標是讓 agent 能完成「理解參考 → 建模／匯入 → 材質與燈光 → 預覽 → 修正 → 使用者要求發布」的閉環，而非僅組合方塊與球體。

具體驗收案例包括：

- 富士山：使用連續三角網格表現山坡、山脊與雪線，不必堆疊圓柱。
- 人像公仔：使用可授權的模型與材質表現髮型、衣物與配件；不保證由單張照片精確重建完整人物。
- 花圃合照：具有可辨識的花瓣、寺院輪廓、人物站位與前景攝影者，並能透過預覽確認遮擋與比例。

### 三種必須分開的能力

1. **Skill**：提供模型使用 three.js 的知識與流程，不授予工具權限。
2. **執行／製作工具**：在有資源限制的環境建模、編譯、轉檔、預覽與檢查。
3. **發布工具與 viewer**：驗證、儲存、公開與撤下作品，不在 bot host 執行使用者程式碼。

擴充 skill 並不會自動擴充場景 API；能產生 HTML 檔也不等於已部署可操作的網頁或送出 Telegram 附件。

## 現況與責任邊界

目前實作位置：

- [共用場景契約](../../packages/contracts/src/three-scenes.ts)：型別、數值、物件與容量限制。
- [Durable 工具](../../apps/bot/src/agent/durable/three-scenes.ts)：建立、讀取、修改、撤下，以及請求歸屬與權限。
- [場景儲存](../../apps/bot/src/scenes/store.ts)：owner/chat/topic、版本、配額、可見性與 invocation receipts。
- [公開路由與 CSP](../../apps/bot/src/admin/three-scenes.ts)：公開資料投影及安全標頭。
- [Viewer](../../apps/web/src/three-viewer.ts) 與 [幾何／材質建構器](../../apps/web/src/three-scene-objects.ts)：瀏覽器端渲染與資源清理。

Pi Durable 繼續負責模型回合、工具排程、持久化與取消；本計畫不另建 agent loop。Telegram 層負責使用者歸屬、回覆綁定、交付與取消。新增能力須沿用資料庫政策與管理介面的授權，不以 prompt 代替存取控制。

## 第一階段：有界宣告式場景（本 PR 的程式碼範圍）

### 交付內容

- 15 種內建形狀及自訂三角網格，包含 cone、capsule、torus、多面體、plane、circle、ring。
- 頂點、索引、vertex colors 與 viewer 計算法線。
- Lambert、standard、physical、basic、toon 材質；PBR roughness／metalness、透明度、clearcoat、wireframe 等。
- 額外 point／spot／hemisphere lights、fog、單一 directional shadow map。
- 有界 spin、暫停／播放、reduced-motion，以及靜態場景按需渲染。
- 既有 create／read／update／unpublish 工具共用擴展後的資料格式，保留既有操作權限與可見性生命週期。

### 不改變的限制

- 每場景最多 128 個物件、序列化 UTF-8 最多 32 KiB。
- 每自訂 mesh 最多 2,048 個頂點、4,096 個三角形；合計最多 8,192 個頂點、16,384 個三角形。位元組限制可能先達到。
- 最多八盞額外燈；陰影只配置一張 1024 × 1024 directional shadow map。
- 內建幾何的細分固定；不接受任意 JS、shader、素材 URL 或外部模型。
- 公開 viewer 保留 strict CSP，不為此階段開放外部素材網路存取。

### 驗收條件

- 舊四種形狀、roof 的 Z 軸屋脊與預設 Lambert 輸出保持相容。
- 新資料能建立、讀回、修改、重啟後讀取、撤下與還原，不繞過 owner/chat/topic 或 revision 檢查。
- 錯誤索引、不完整三角形、不匹配的顏色、非有限值與超額資源在儲存與 GPU 分配前被拒絕。
- 桌面與手機能操作相機及動畫；reduced-motion 預設暫停。
- 除自己來源的場景資料與靜態檔外，viewer 沒有額外素材請求。
- 契約、renderer、store 與瀏覽器測試通過，並完成富士山與合照案例的人工視覺檢查。

### 第一階段驗證紀錄

- [x] 修正 Web viewer 漏匯入 `Scene` 的 TypeScript 錯誤。保留關閉陰影時的舊版方向光，並以單一 1024 × 1024 陰影圖涵蓋啟用陰影的場景範圍。
- [x] 驗證舊版 Lambert 與屋脊方向、新 mesh／材質／動畫、錯誤資料拒絕、權限／revision、資料庫重啟與撤下／還原。
- [x] 以 Chromium WebGL（SwiftShader）執行 17 項 viewer 與管理頁瀏覽器測試，涵蓋觸控模擬、實際影格的播放／暫停、陰影、素材請求範圍，以及在申請 WebGL context 前拒絕錯誤場景。
- [x] 提供可重現的[富士山與花圃合照場景](../../apps/web/tests/fixtures/three-scene-examples.ts)。測試產生 `mount-fuji.png` 和 `garden-photo-mobile.png`；agent 檢查了雪線、連續山坡、花瓣、寺院輪廓、人物站位與前景攝影者。
- [x] Node.js 26 的本機 `format:check`、`lint`、`typecheck`、`test`、`build` 與 Linux amd64 `runtime-application` 容器建置通過。提交後的 GitHub CI 請見 [PR #362 checks](https://github.com/narumiruna/sumire/pull/362/checks)。

### 外部驗收交接

- [ ] 由人工檢查富士山與合照的構圖、遮擋、比例與地標辨識度，並用實體手機確認操作。執行 `npm run test:browser --workspace @narumitw/sumire-admin -- tests/three-viewer.spec.ts` 可在 `apps/web/test-results/` 重製畫面。觸控模擬和 agent 檢查不等於人工驗收。

本 PR 不部署。第二至第五階段尚未實作，不納入第一階段 PR 的驗收或發布承諾。

## 第二階段：可檢視的預覽與修正閉環

### 規劃介面（尚未實作，名稱待評審）

- `preview_three_scene`：以已授權的 scene/revision 與有界相機設定建立預覽工作。
- `read_three_preview`：讀取該工作的狀態、截圖 artifact 與有界診斷資訊。
- 視需求增加輸出 PNG 的明確使用者操作；不要把 workspace 路徑當成已傳送附件。

### 執行方式

- Browser／WebGL worker 與 bot host、資料庫及管理登入環境分離。
- 首選 CPU-side contract／幾何檢查，再使用固定版本瀏覽器實際渲染。
- 截圖須記錄 scene revision、camera、viewport、renderer／瀏覽器版本與工作結果，避免拿舊圖驗收新版本。
- 工作有排隊、deadline、像素、記憶體與並行上限；取消後不交付過期結果。
- 建立工作使用 idempotency key，避免中斷重試造成重複排隊；讀取狀態與結果可安全重試。
- Worker 不帶 bot token、管理 Cookie 或模型憑證，不導航任意 URL，也不登入管理頁。

### 驗收條件

- 能自動取得可開啟的實際渲染截圖，供 agent 檢視並修改模型。
- 載入失敗、WebGL 不可用、超時、context loss 與取消有明確且不同的結果。
- 跨使用者、chat、topic 或過期 revision 不得讀取預覽 artifact。
- 行動版構圖、文字／控制項、陰影與透明物件納入視覺檢查；截圖差異不能單獨代替語意驗收。

## 第三階段：受控模型與貼圖資產

### 規劃介面與資料模型（尚未實作）

- 資產上傳／匯入回傳不透明 asset ID；scene 參照 asset ID，不接受任意本機路徑或遠端 URL。
- 區分私有製作資產與明確授權公開的衍生資產；確認素材授權與人物照片使用範圍。
- 資產 metadata 記錄 MIME、實際格式、大小、內容 hash、owner、來源及處理版本。
- 導入固定版本的 glTF loader／驗證／轉檔流程，再評估 Draco、meshopt 與 KTX2；decoder 由受控來源提供。

### 安全與資源驗證

- 同時檢查 magic bytes、格式結構與大小，不只信任副檔名、宣告 MIME 或 Content-Length。
- 初期僅接受自包含 GLB 或已重新封裝的模型；拒絕外部 URI、路徑跳脫、任意 data URI、未支援 extensions 與隱含遠端請求。
- GLB 並非天然安全：須檢查 buffer／accessor 邊界、壓縮後展開量、mesh／primitive 數、頂點、三角形、材質、texture 總像素、骨架及動畫 keyframes。
- 貼圖先限定可驗證的點陣格式；處理超大圖片、損毀內容、解壓炸彈及 EXIF 等非必要 metadata。
- 轉檔在隔離 worker 進行，保留原始檔與處理產物的區別；驗證失敗不直接交給 viewer 嘗試載入。
- 公開 URL 無法繞過原 scene 可見性。撤下／刪除／保留政策涵蓋素材、截圖與快取，避免僅隱藏入口但資產仍可匿名讀取。

### 驗收條件

- 由 Blender 匯出的測試 GLB 可載入，且 PBR 材質、UV、貼圖與比例正確。
- 惡意外部連結、無效 accessor、過量解碼資源與未授權 asset ID 都被拒絕。
- Viewer 的 network allowlist／CSP 調整只涵蓋已設計的資產來源，不能退化為任意網路存取。

## 第四階段：Blender 與資產最佳化工作流

- 在可拋棄的製作 sandbox 中提供固定版本 Blender CLI 與 glTF 最佳化工具；不在 bot host 啟動它們。
- 工作輸入／輸出限於授權 workspace 與 artifact ID，限制 CPU、RAM、磁碟、程序數、執行時間與輸出大小。
- `.blend` 及模型檔一律視為不可信；關閉自動執行，阻擋不必要的外連與主機掛載。需要 Python 建模腳本時，只能在同一隔離邊界內執行。
- 記錄模型簡化、法線、UV、貼圖壓縮與驗證步驟；不要為了減少檔案大小破壞角色或地標可辨識性。
- 驗收以製作出來的 GLB 經第三階段驗證並由第二階段實際渲染為準，不只看 Blender exit code。

## 第五階段：骨架動畫、後製與更完整的專案模式

此階段須分開評審，不直接把任意 three.js JavaScript 加進目前 `/three/` viewer。

### 宣告式能力

- 先增加有界 animation clip、骨架／morph 播放與混合，以及可重現的暫停／seek。
- 為允許的後製效果與畫面品質設定固定選項，限制 render targets、pass 數、解析度與 GPU 成本。
- 評估 instancing、LOD、效能統計及資源共用；依量測訂門檻，不以「可以載入」當作效能合格。

### 任意專案／shader 模式

- 若需要完整 JavaScript、GLSL／TSL、React Three Fiber 與自訂後製，採獨立專案 artifact 與隔離 build／preview／hosting 架構。
- 不將原始 JS 存進目前 JSON contract 後用 `eval`、`Function`、動態 constructor 或同源 script 執行。
- 須評審獨立來源、iframe sandbox、CSP、network policy、權限、postMessage 驗證、依賴鎖定與撤下機制；同源子路徑不是隔離來源。
- iframe 不是完整的 GPU／CPU 資源隔離。無限迴圈、shader 成本、WebGL／WebGPU 支援與裝置故障仍要有資源／操作政策。
- Build 與外部套件取得在受控 sandbox 進行，不讓任意 install scripts 或使用者程式碼接觸 bot host 憑證。
- 模型產生程式碼、預覽成功、使用者要求公開是不同狀態；不能因引用內容或資產內文字而自動發布。

## Skill 與能力對照

| Skill 類別 | 第一階段涵蓋 | 後續依賴 |
| --- | --- | --- |
| fundamentals／geometry | 基本場景、幾何與自訂三角網格的子集 | 完整 hierarchy、較大場景與專案模式 |
| materials／lighting | 常見材質參數、額外燈光、fog、固定陰影 | 資產貼圖、IBL／HDR 與受控高階效果 |
| interaction | viewer 既有相機與新增動畫控制 | picking、gizmo、物件編輯介面 |
| animation | 單物件 spin | clip、骨架、morph、blend／seek |
| loaders／textures／asset-pipeline | 不涵蓋 | 第三、四階段的驗證與處理流程 |
| performance | 幾何共用、按需渲染與資源上限 | 預覽量測、profiling、instancing／LOD |
| shaders／postprocessing／react-three-fiber | 不涵蓋 | 第五階段的獨立執行與發布模式 |

這張表描述能力範圍，不保證任何環境已安裝或授權全部 skills 與工具。

## 共同驗收與導入順序

建議順序為第一階段 → 第二階段 → 第三階段 → 第四階段；第五階段另行安全評審。可以並行設計，但不得跳過先決驗證而宣稱支援完整工作流。

每階段合併前都要確認：

1. 共用 contract、Durable 工具 schema、權限清單、管理 UI、viewer 與文件一致。
2. 舊 scene、owner/chat/topic、版本衝突、重放、撤下／還原與公開路由測試無退化。
3. 容量、資源、取消、失敗、重啟、不可用環境與跨租戶案例有覆蓋。
4. 完成 repository 規範的 format、lint、typecheck、test、build；新增瀏覽器／worker 能力另跑對應整合測試。
5. 記錄實際執行環境、測試結果與未驗證部分；未完成的測試不可記成通過。
6. 需要的新依賴、政策或環境變數，在實作階段同步更新 lockfile、設定範本、部署設定與產品 changeset。
7. 發布／部署須另外授權；提交 PR 或新增計畫文件不等於已部署。

第一階段現有測試入口：

- [契約與不合法輸入](../../packages/contracts/tests/three-scenes.test.ts)
- [幾何／材質與資源清理](../../apps/web/src/three-scene-objects.test.ts)
- [儲存與版本生命週期](../../apps/bot/tests/three-scenes-store.test.ts)
- [Telegram 操作歸屬](../../apps/bot/tests/three-scene-telegram.test.ts)
- [公開路由與管理操作](../../apps/bot/tests/admin-three-scenes.test.ts)
- [瀏覽器與動畫控制](../../apps/web/tests/three-viewer.spec.ts)

## 待決事項

- 預覽 worker 的部署位置、瀏覽器／renderer 版本、隔離方式與費用上限。
- 資產與衍生檔的保留時間、匿名讀取方式、撤下後快取行為與總配額。
- 哪些能力可用宣告式格式滿足，哪些真的需要任意程式碼的獨立專案模式。
- 人像、第三方照片、模型與貼圖的同意／授權流程。
- 高品質與行動裝置效能的實際門檻，需由基準場景量測決定。

以上未決項目是後續設計工作，不是已選定的服務、已承諾的交付日期或已完成的功能。
