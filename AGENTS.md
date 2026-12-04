# RoomLink 作業ガイド / Contributor guide

## 構成 / Repository layout

- `server.mjs` — 画面共有のHTTP/HTTPSサーバーとWebRTCシグナリング / HTTP(S) server and WebRTC signaling for screen sharing
- `public/` — 学生の共有画面、会議室の受信画面、ブラウザ版会議映像 / Student sharing, room display, and browser meeting view
- `minutes/` — 会議録の録音、保存、文字起こしと要約 / Recording, storage, transcription, and summarization for meeting minutes
- `macos/` — Macアプリと顔追跡 / Native Mac app and face tracking
- `check/` — カメラの実機確認ページ / Camera hardware check page
- `tests/` — Node.jsのテストとSwiftの顔追跡テスト / Node.js tests and Swift face-tracking check

## 確認コマンド / Validation commands

Node.js 22を使用。依存パッケージのインストールは不要です。 / Use Node.js 22. No package installation is needed.

```sh
node --check server.mjs && node --check minutes/server.mjs && node --check minutes/process.mjs
node --test tests/*.test.mjs
```

`./build-app.sh` にはAppleシリコンのMacとCommand Line Toolsが必要です。アプリに `public/` と `minutes/` の両方を同梱してください。 / Building with `./build-app.sh` requires an Apple silicon Mac and Command Line Tools. Bundle both `public/` and `minutes/` in the app.

## 作業ルール / Working rules

- 公開向けの文章は日本語と英語を併記する。 / Write public-facing text in Japanese and English.
- 作業ブランチからPRを作成する。 `main` への直接pushは禁止。 / Open a PR from a feature branch. Direct pushes to `main` are prohibited.
- 秘密鍵、APIキー、接続コード、録音データはコミット対象から除外する。 / Keep private keys, API keys, join codes, and recordings out of commits.
- 実機確認済みと書くのは、該当する機材・環境で試した項目に限る。 / Report hardware verification only for tests run on the relevant devices and environments.
