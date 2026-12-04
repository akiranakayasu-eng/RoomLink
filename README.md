# RoomLink 0.1.1

日本語 | [English](#english)

M1 iMac を会議室の PC にするための試作です。USB カメラを合成した会議映像と、学生がブラウザで送る画面を、会議室の Mac で扱います。

## まず iMac だけで試す

1. macOS 13 以降の Apple シリコン Mac で ZIP を展開し、`RoomLink.app` を開きます。
2. 「会議映像を開く」または「4台のデモ」を押すと別ウィンドウに映像が出ます。「固定」でカメラを選び、「全体」に切り替えられます。
3. 画面共有を試す場合は、iMac に Node.js 22 以上を用意します。アプリは `/opt/homebrew/bin/node`、`/usr/local/bin/node` の順で探します。[Node.js 公式配布](https://nodejs.org/en/download)
4. 「共有モニターを開く」を押します。会議室側の表示に出た学生用リンクを Chrome または Edge の別タブで開き、6 桁の接続コードで共有をリクエストします。会議室側で「表示する」を押します。同じ画面が繰り返し映るのを避けるには、別のタブやウィンドウを共有してください。

同梱アプリはアドホック署名の開発版です。iMac の管理ポリシーで起動が制限される場合は、同梱ソースからその iMac 上でビルドできます。Apple シリコンと macOS 13 以降を対象にしています。

## 学生の PC を Wi-Fi からつなぐ

学生が追加アプリなしで画面を選ぶには、Chrome または Edge が信頼済みと判定する HTTPS が必要です。会議室側の受信モニターは iMac 内の `127.0.0.1` で動きます。ローカル試用のリンクは iMac 内で利用できます。

1. 大学の情報システム担当と、学生端末から iMac に直接届くネットワーク、iMac に解決される DNS 名、学生端末が信頼する TLS 証明書を用意します。大学の Wi-Fi に端末間通信の制限がある場合は、同じ条件を満たす専用 Wi-Fi で試します。
2. サーバー証明書と秘密鍵を iMac に置き、`~/Library/Application Support/RoomLink/config.json` に以下の形式で設定します。値は実際の DNS 名・LAN IP・ファイルの絶対パスに差し替えます。

```json
{
  "ROOMLINK_URL": "https://room.example.edu:8443",
  "ROOMLINK_BIND": "192.168.1.23",
  "ROOMLINK_CERT": "/absolute/path/fullchain.pem",
  "ROOMLINK_KEY": "/absolute/path/privkey.pem"
}
```

3. RoomLink を再起動して「共有モニターを開く」を押します。受信モニターに表示された HTTPS のリンクと接続コードを学生に案内します。学生は表示名とコードを入力して共有画面を選びます。
4. 教員側で表示する学生を選びます。同時表示は最大 4 画面です。「共有画面を全画面に」で会議室の画面へ出せます。Zoom 等にも出す場合は、会議アプリの画面共有で受信モニターのウィンドウまたは表示先ディスプレイを選びます。

シグナリングは iMac 上で行い、映像は WebRTC で学生端末から iMac に直接送ります。既定では中継を使わず、映像は保存しません。HTTPS ポートに届いても映像が来ない場合は、Wi-Fi の端末間通信とファイアウォールの WebRTC 通信を確認してください。セッション終了時は「全停止・コード更新」を押します。

直接接続が難しいネットワークでは、任意で `ROOMLINK_ICE_SERVERS` に管理者が指定したSTUN/TURNサーバーのJSON配列を設定できます。未設定時は空配列です。以下はダミーの環境変数の例です。Macアプリの `config.json` では、同じ配列をJSON文字列として設定します。TURNの認証情報は正しい接続コードを持つブラウザに渡るため、共有用に発行した認証情報を使ってください。

```sh
ROOMLINK_ICE_SERVERS='[{"urls":"stun:stun.example.invalid:3478"},{"urls":["turn:turn.example.invalid:3478?transport=tcp"],"username":"example-user","credential":"example-password"}]' node server.mjs
```


## ブラウザ版（Windows と Mac 共通・開発中）

会議室の PC を Windows にも Mac にもできるブラウザ版です。USB カメラ最大 6 台の表示、口の動きによる自動拡大、固定、録画、画面共有の受付を扱います。実カメラと Windows 実機では未確認です。

1. Node.js 22 以上を入れます。このリポジトリを ZIP でダウンロードして展開します。
2. Windows は `start-windows.bat`、Mac は `start-mac.command` をダブルクリックします。Edge か Chrome に「会議映像」と「共有モニター」の 2 つのタブが開きます。
3. 会議映像のタブで「カメラを探す → 選んだカメラを起動」と進み、カメラとマイクを許可します。会議アプリに出すときは「会議映像を別ウィンドウで開く」を押し、そのウィンドウを OBS で取り込みます。
4. 録画は、先に「保存先を選ぶ」を押すと書き足しながら保存します。映像、音声、区切りと表示切替の時刻を別々のファイルに保存します。

顔の検出には MediaPipe を使い、起動時に cdn.jsdelivr.net と storage.googleapis.com から読み込むためネット接続が必要です。映像と音声は外へ送りません。口の動きのしきい値は Mac アプリの値を初期値にしています。実際の顔で調整してください。

## Windows PC でカメラ 4 台を確認する

Windows を中心にしたブラウザ版の第 1 段です。[check/camera-check.html](check/camera-check.html) をダウンロードして、Edge か Chrome で開きます。インストールは要りません。「カメラを探す → 映す → 録画する → 結果をコピー」の順に進めます。映像、音声、区切りの時刻を別々のファイルに保存します。顔検出の負荷を加える場合はネット接続が必要です。CPU の使用率はブラウザから読めないので、タスクマネージャーの値を入力欄に書き込みます。

## Mac で顔の追従をテストする

USB ウェブカメラ 1 台をつなぎ、「再検出 → カメラを選択 → 選んだカメラを起動」と進みます。macOS が確認したら、RoomLink のカメラ使用を許可します。「顔と口の動きを確認する」をオンにします。このテストは Node.js、OBS、Yamaha なしで行えます。

| テスト | 確認すること |
| --- | --- |
| 正面を向き、フレーム内をゆっくり左右に移動 | 緑の顔枠が動きに追従する。「固定」で顔を選ぶと「会議映像」の拡大位置も追従する。 |
| 「自動」を選び、口を閉じたまま頭だけを動かす | 顔枠は動き、口の動きの値が低いままなら拡大に切り替わらない。 |
| 「自動」のまま、普通の速度で2〜3秒話す | 口の動きの値が上がり、枠がオレンジになる。しきい値を超えた状態が約1秒続くと会議映像がその顔を拡大する。 |
| 2人が画面に入り、交互に話す | 話している人の枠がオレンジになり、少し待つと拡大対象が切り替わる。 |
| Yamaha を使う場合 | macOS で入力を Yamaha にし、音量判定をオンにする。「音声あり」の間に口の動きが続くと切り替わる。 |

「開き」と「動き」は相対値です。照明、カメラからの距離、横顔、口元を隠すものによって顔枠や口元の判定が途切れることがあります。まず正面かつ明るい場所で試し、次に会議室で使う距離と角度で繰り返します。

## Web カメラと Yamaha をつなぐ

1. 1 台ずつつなぎ、「再検出」して選択後、「選んだカメラを起動」を押します。まず 1 台、次に 4 台、最後に 6 台で映像が途切れないか確認します。カメラの機種、USB ハブ、USB の帯域によって同時に動く台数が変わります。
2. 会議アプリのマイクとスピーカーに Yamaha を選びます。RoomLink の自動切替にも Yamaha の音量を使う場合は、macOS の「サウンド → 入力」でも Yamaha を選び、「自動切替にマイクの音量も使う」をオンにします。「音声あり」の反応を確認してください。Yamaha の機種名によって表示名は変わります。
3. 自動表示は Apple Vision で顔を検出し、口元の動きが続く人の映像を拡大します。音量を使う設定では、音が出ているタイミングで切り替えます。全体表示に戻すか、「固定」でカメラや検出した人を指定できます。
4. OBS Studio の「macOS 画面キャプチャ」で `RoomLink 会議映像` ウィンドウを選び、OBS の仮想カメラを開始します。会議アプリでは OBS Virtual Camera をカメラに選びます。OBS の画面収録と仮想カメラの許可が必要になる場合があります。[OBS 仮想カメラの手順](https://obsproject.com/kb/virtual-camera-guide)

正式導入前に、M1 iMac・実カメラ 4〜6 台・Yamaha・学生用 Wi-Fi の組み合わせで、映像の連続動作、発話の切り替え、複数人共有を確認してください。今の合成は USB カメラの一覧と話者 1 人の表示に対応します。THETA X の全天球展開と話者を複数人拡大するレイアウトは今後の実装です。

## 会議録（録音 → 議事録）

会議の音声を録音し、会議のあとに「要点・決定事項・TODO・場面ごとの要約」の議事録にします。一言一句の文字起こしではなく要約が中心で、全文は `transcript.md` に補助として別に保存します。映像は保存せず、スライドや画面は「変わった場面の静止画」だけを時刻つきで保存します。Windows でも Mac でも、Node.js 22 以上と Chrome/Edge があれば動きます（Mac アプリは不要）。

1. `node server.mjs` を実行し、受信画面の「会議録（録音・議事録）」を押します（会議録はこの PC の 127.0.0.1 でだけ開けます。学生用の LAN 側からは使えません）。
2. 会議の名前とマイク（Yamaha など）を選びます。スライドも残すときは「スライド・画面を取り込む」にチェックし、録音の開始時に共有する画面（会議の資料を映している画面）を選びます。
3. 「参加者に録音を知らせました」にチェックして「録音を始める」。録音中は画面の上に赤い「録音中」の帯が出ます。開始時に「この会議は録音されています」と音声でも知らせます。
4. 録音を止めたら、一覧の「議事録を作る」を押します。文字起こし → 要約の順に自動で進み、`minutes.md` ができます。

**文字起こしと要約の設定（環境変数）**

| 変数 | 内容 |
| --- | --- |
| `ROOMLINK_WHISPER_CMD` | ローカルの文字起こしコマンド（既定）。例: `whisper-cli -m ggml-large-v3-turbo.bin -l ja -f {wav} -osrt -of {out}`。`{wav}`（16kHz の wav に変換、要 ffmpeg）・`{audio}`・`{out}` が使えます。結果は `{out}.srt` に出してください |
| `ROOMLINK_STT=openai` と `OPENAI_API_KEY` | 外部 API で文字起こしする場合（音声が外部に送られます） |
| `ANTHROPIC_API_KEY` | 要約に Claude API を使います（文字が外部に送られます）。未設定なら文字起こしまでで止まり、`summary-prompt.md`（Claude に貼れる文章）が残ります。モデルは `ROOMLINK_SUMMARY_MODEL` |
| `ROOMLINK_MEETINGS_DIR` | 保存先。既定は Mac: `~/Library/Application Support/RoomLink/meetings`、Windows: `%APPDATA%\RoomLink\meetings` |
| `ROOMLINK_AUDIO_KEEP_DAYS` | 音声の保存日数（既定 30。過ぎた音声だけを自動で削除し、議事録とスライドは残します） |
| `ROOMLINK_DELETE_AUDIO=1` | 議事録ができたらすぐ音声を削除します |

コマンドラインからは `node minutes/process.mjs <会議ID>` でも処理できます。

**Macアプリから会議録を設定する**。`~/Library/Application Support/RoomLink/config.json` の既存の設定に、必要な会議録の項目を文字列で追加してください。Finderから起動すると検索パス（PATH）が短い場合があるため、`whisper-cli`、`ffmpeg`、モデルに絶対パスを使います。アプリは読み込み前にフォルダを0700、ファイルを0600に設定します。外部APIを選ぶ場合は、上の表にあるAPIキーの項目をこのファイルに追加してください。

```json
{
  "ROOMLINK_WHISPER_CMD": "/opt/homebrew/bin/whisper-cli -m \"/absolute/path/whisper model.bin\" -l ja -f {wav} -osrt -of {out}",
  "ROOMLINK_FFMPEG": "/opt/homebrew/bin/ffmpeg",
  "ROOMLINK_AUDIO_KEEP_DAYS": "30"
}
```


**録音の知らせ・同意・個人情報**: 録音の前に、会議室とオンラインの参加者全員に、録音すること・目的・保存先を知らせてください。学生が参加する会議は、大学の規程や研究倫理の扱いも確認してください。録音・画像・議事録はこの PC の中だけに保存され、外部 API を使う設定のときだけ音声や文字が外部に送られます。発言や画面には個人情報が含まれることがあるので、リポジトリやチャットに貼らないでください。

---

## Windows向けZIPを作成・起動する

1. ソースフォルダでNode.js 22以降を使い、`node build-windows.mjs` を実行します。 `build/RoomLink-Windows.zip` に起動ファイルをまとめます。Windowsでは標準の `tar.exe`、macOSとLinuxでは `zip` を使います。
2. WindowsのPCにNode.js 22以降とChromeまたはEdgeを用意します。ZIPを展開し、展開先の `start-windows.bat` をダブルクリックします。Node.js本体は別途インストールしてください。
3. 会議映像と共有モニターが開きます。会議録は共有モニターから開けます。Windowsがこの未署名の開発版に警告を表示することがあります。

## ソースから実行・ビルドする

macOS の Command Line Tools と Node.js 22 以上を使用します。依存パッケージのインストールは不要です。

```sh
./build-app.sh
open build/RoomLink.app
```

ブラウザ共有の部分だけ試す場合は `node server.mjs` を実行し、ターミナルに出た `room` の URL を受信モニターで開きます。LAN 用の設定を使う場合は同じ名前の環境変数を渡します。受信ポートは `ROOMLINK_LOCAL_PORT` で変更できます。

---

## English

A prototype for turning an M1 iMac into a meeting-room PC. The meeting-room Mac handles a conference video composed from several USB cameras and screens that students send from their browsers.

### Try it on the iMac alone first

1. On an Apple silicon Mac with macOS 13 or later, unzip the ZIP and open `RoomLink.app`.
2. Press "Open meeting video" or "4-camera demo" to show the video in a separate window. Pick a camera with "Fixed" or switch to "Overview".
3. To try screen sharing, install Node.js 22 or later on the iMac. The app looks for `/opt/homebrew/bin/node`, then `/usr/local/bin/node`. [Node.js downloads](https://nodejs.org/en/download)
4. Press "Open sharing monitor". Open the student link shown on the meeting-room display in a separate Chrome or Edge tab and request sharing with the 6-digit connection code. On the meeting-room side press "Show". To avoid a hall-of-mirrors effect, share a different tab or window.

The bundled app is an ad-hoc signed development build. If the iMac's management policy blocks it, build it from the bundled source on that iMac. Apple silicon and macOS 13 or later are targeted.

### Connecting students' PCs over Wi-Fi

For students to pick a screen without installing anything, you need HTTPS that Chrome or Edge treat as trusted. The receiving monitor on the meeting-room side runs on `127.0.0.1` inside the iMac; the local trial link works only on the iMac itself.

1. With your university IT staff, prepare a network where student devices can reach the iMac directly, a DNS name that resolves to the iMac, and a TLS certificate that student devices trust. If the campus Wi-Fi blocks device-to-device traffic, try a dedicated Wi-Fi that meets the same conditions.
2. Place the server certificate and private key on the iMac and configure `~/Library/Application Support/RoomLink/config.json` like the example below (replace with your real DNS name, LAN IP and absolute file paths).

```json
{
  "ROOMLINK_URL": "https://room.example.edu:8443",
  "ROOMLINK_BIND": "192.168.1.23",
  "ROOMLINK_CERT": "/absolute/path/fullchain.pem",
  "ROOMLINK_KEY": "/absolute/path/privkey.pem"
}
```

3. Restart RoomLink and press "Open sharing monitor". Give students the HTTPS link and connection code shown on the monitor; they enter a display name and the code, then choose a screen to share.
4. On the teacher side, choose which students to show (up to 4 at once). "Full-screen shared view" sends it to the meeting-room display. To also send it to Zoom etc., share the monitor window or its display from the meeting app.

Signaling runs on the iMac and video goes from the student's device to the iMac over WebRTC. By default there is no relay, and video is never stored. If the HTTPS port is reachable but no video arrives, check the Wi-Fi's device-to-device isolation and the firewall's WebRTC traffic. At the end of a session press "Stop all / refresh code".

On networks where direct connections are difficult, set `ROOMLINK_ICE_SERVERS` to a JSON array of STUN/TURN servers provided by your administrator. The default is an empty array. This example uses placeholders. In the Mac app's `config.json`, set the same array as a JSON string. Browsers with the correct join code receive the TURN credentials, so use credentials issued for sharing.

```sh
ROOMLINK_ICE_SERVERS='[{"urls":"stun:stun.example.invalid:3478"},{"urls":["turn:turn.example.invalid:3478?transport=tcp"],"username":"example-user","credential":"example-password"}]' node server.mjs
```


### Browser version (Windows and Mac, in development)

A browser version that lets either a Windows PC or a Mac be the room PC. It shows up to six USB cameras, zooms automatically on mouth motion, pins a view, records, and receives screen shares. Not yet tested with real cameras or on Windows.

1. Install Node.js 22 or later. Download this repository as a ZIP and extract it.
2. Double-click `start-windows.bat` on Windows or `start-mac.command` on a Mac. Edge or Chrome opens two tabs: the meeting video and the share monitor.
3. In the meeting tab, find and start the cameras and allow camera and microphone. For a meeting app, open the meeting video in a separate window and capture it with OBS.
4. For recording, choose a folder first so data is written as it goes. Video, audio, and the times of slide markers and view changes are saved as separate files.

Face detection uses MediaPipe, loaded from cdn.jsdelivr.net and storage.googleapis.com, so an internet connection is needed. Video and audio are not sent anywhere. The mouth motion threshold starts at the Mac app's value; tune it with real faces.

### Checking four cameras on a Windows PC

First step of a browser version centred on Windows. Download [check/camera-check.html](check/camera-check.html) and open it in Edge or Chrome. Nothing to install. Go through "Find cameras → Start cameras → Record → Copy result". Video, audio and marker times are saved as separate files. The optional face detection load needs an internet connection. A browser cannot read CPU usage, so type the Task Manager value into the field.

### Testing face tracking on a Mac

Connect one USB webcam and go through "Re-detect -> Choose camera -> Start chosen camera". When macOS asks, allow RoomLink to use the camera, then turn on "Check face and mouth movement". This test needs no Node.js, OBS or Yamaha.

| Test | What to check |
| --- | --- |
| Face the camera and move slowly left and right | The green face box follows. With a face chosen under "Fixed", the zoom position of the meeting video follows too. |
| Choose "Auto" and move only your head with your mouth closed | The box moves, but the mouth-movement value stays low and zoom does not switch. |
| In "Auto", speak normally for 2-3 seconds | The mouth-movement value rises and the box turns orange. After staying above the threshold for about 1 second, the meeting video zooms on that face. |
| Two people in frame, speaking in turns | The speaker's box turns orange and, after a short wait, the zoom target switches. |
| With a Yamaha device | Select the Yamaha as input in macOS and turn on volume detection. Switching happens while mouth movement continues during "audio present". |

"Openness" and "movement" are relative values. Lighting, distance, profile views and anything covering the mouth can interrupt face and mouth detection. Try first in a bright, frontal setting, then repeat at the distance and angle of the actual meeting room.

### Connecting webcams and a Yamaha device

1. Connect cameras one at a time: "Re-detect", select, then "Start chosen camera". Check that video stays continuous with 1 camera, then 4, then 6. The number that can run at once depends on the camera model, USB hub and USB bandwidth.
2. Select the Yamaha as microphone and speaker in the meeting app. To also use its volume for RoomLink's auto switching, select it under macOS "Sound -> Input" and turn on "Also use microphone volume for auto switching". Check the "audio present" response.
3. Auto display detects faces with Apple Vision and zooms on the person whose mouth keeps moving. With the volume option it switches when sound is present. You can return to the overview or pin a camera or detected person with "Fixed".
4. In OBS Studio use "macOS Screen Capture" to pick the `RoomLink` meeting-video window and start the OBS virtual camera; choose OBS Virtual Camera as the camera in the meeting app. OBS may need screen recording and virtual camera permissions. [OBS virtual camera guide](https://obsproject.com/kb/virtual-camera-guide)

Before real deployment, verify continuous operation, speaker switching and multi-person sharing with the actual combination: M1 iMac, 4-6 real cameras, Yamaha and the student Wi-Fi. The current composition supports the USB camera list and showing one speaker. Unwrapping THETA X 360-degree video and layouts that zoom on several speakers are future work.

### Minutes (recording → minutes)

Record meeting audio and, after the meeting, turn it into minutes: key points, decisions, TODOs and a scene-by-scene summary. The focus is the summary rather than a verbatim transcript; the full text is kept separately in `transcript.md` as a reference. No video is stored; slides and screens are saved only as still images of the moments they change, with timestamps. Works on Windows and Mac with Node.js 22+ and Chrome/Edge (the Mac app is not required).

1. Run `node server.mjs` and press "Minutes (record / minutes)" on the receiving monitor. The minutes page opens only on this PC's 127.0.0.1, never on the student-facing LAN side.
2. Enter a meeting name and pick the microphone (e.g. the Yamaha). To keep slides, tick "Capture slides / screen" and choose the screen showing the meeting material when recording starts.
3. Tick "I told the participants this is recorded" and press "Start recording". A red "Recording" bar stays on top, and an audio notice ("This meeting is being recorded") plays at the start.
4. After stopping, press "Create minutes" in the list. Transcription and summary run in order and produce `minutes.md`.

**Transcription and summary settings (environment variables)**: `ROOMLINK_WHISPER_CMD` (local transcription command, default path; `{wav}` / `{audio}` / `{out}` placeholders, must write `{out}.srt`), `ROOMLINK_STT=openai` + `OPENAI_API_KEY` (external API; audio leaves this PC), `ANTHROPIC_API_KEY` (summary through the Claude API; text leaves this PC; without it the run stops after transcription and leaves `summary-prompt.md` that you can paste into Claude), `ROOMLINK_SUMMARY_MODEL`, `ROOMLINK_MEETINGS_DIR` (default: `~/Library/Application Support/RoomLink/meetings` on Mac, `%APPDATA%\RoomLink\meetings` on Windows), `ROOMLINK_AUDIO_KEEP_DAYS` (default 30; only old audio is deleted, minutes and slides stay), `ROOMLINK_DELETE_AUDIO=1` (delete audio right after the minutes are made). You can also run `node minutes/process.mjs <meeting-id>`.

**Configure minutes in the Mac app**. Add the settings you need as strings in `~/Library/Application Support/RoomLink/config.json`, alongside any existing settings. Apps started from Finder may have a short PATH, so use absolute paths for `whisper-cli`, `ffmpeg`, and the model. Before reading the file, the app sets the folder mode to 0700 and the file mode to 0600. To use an external API, add the API key fields listed above to this file.

```json
{
  "ROOMLINK_WHISPER_CMD": "/opt/homebrew/bin/whisper-cli -m \"/absolute/path/whisper model.bin\" -l ja -f {wav} -osrt -of {out}",
  "ROOMLINK_FFMPEG": "/opt/homebrew/bin/ffmpeg",
  "ROOMLINK_AUDIO_KEEP_DAYS": "30"
}
```


**Notice, consent and privacy**: Before recording, tell everyone in the room and online that it is recorded, why, and where it is stored. For meetings with students, check your university's rules and research-ethics requirements. Recordings, images and minutes stay on this PC; audio or text leaves it only if you configure an external API. Remarks and screens may contain personal information, so do not paste them into repositories or chats.

---

### Build and use the Windows ZIP

1. From the source directory, run `node build-windows.mjs` with Node.js 22 or later. The script writes `build/RoomLink-Windows.zip`. It uses Windows' built-in `tar.exe` or the `zip` utility on macOS and Linux.
2. Install Node.js 22 or later and Chrome or Edge on the Windows PC. Extract the ZIP and double-click `start-windows.bat` in the extracted folder. Install Node.js separately.
3. The meeting view and share monitor open. Open Minutes from the share monitor. Windows may warn about running this unsigned development build.

### Run or build from source

Requires macOS Command Line Tools and Node.js 22 or later. No dependency installation is needed.

```sh
./build-app.sh
open build/RoomLink.app
```

To try only the browser-sharing part, run `node server.mjs` and open the `room` URL printed in the terminal in the receiving monitor. To use LAN settings, pass environment variables with the same names. The receiving port can be changed with `ROOMLINK_LOCAL_PORT`.
