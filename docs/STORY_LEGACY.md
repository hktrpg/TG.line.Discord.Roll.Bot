# 舊版 .ST 文字劇本

Discord 的 `.st import 代號` 及 `.st update 代號` 可附上舊版文字檔。保留現行必填的作者資料，然後用 `#setting`、`#1` 至各數字頁及最後的 `#end`。例如

```text
[meta] author "阿文"
#setting
{cal: hp 10}
{cal: name none}
#1
{title} 出發
{content} {ask: name} {show: name}，體力剩下 {show: HP}。
{choice1} 翻過山丘 {if: HP >=5} {goto: #2} {cal: HP -5}
{choice2} 回家 {goto: #end}
#2
{title:山頂}
{content} 看見海了。
{choice} 下山 {goto: #end}
#end
{content} 到家時體力剩下 {show: HP}。
```

以 `.st start 代號` 開始，按提示用 `.st set name 阿文` 輸入姓名，再按選項按鈕。匯出會產生 RUN_DESIGN 文字檔。起始頁 #1 轉為 0，結局 #end 轉為 1，其他頁碼保留。同頁有多個選項前往同一目的地時，按鈕會用 a、b 等後綴分辨。

- 變數名稱以英文字母開頭，最多 64 個英數字及底線，忽略英文大小寫。name 沿用 cat_name。未宣告的數值由零開始，ask 會加入開局輸入提示。
- 選項可用一個整數比較條件，支援 ==、!=、>、>=、<、<=。多個條件獨立判斷。選項的 cal 按順序加、減、乘、除，運算元為最多 9 位的非負整數，除數不可為零。
- 未支援排程、點擊次數上限或載入外部圖片。空白的 {image:} 後方文字當作普通內容。錯誤的跳頁、未知指令或算式會拒絕匯入。
