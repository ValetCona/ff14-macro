# MacroBuilder for Crafter（FF14マクロ構築ツール）

[![Deploy (develop)](https://github.com/ValetCona/ff14-macro/actions/workflows/deploy.yml/badge.svg?branch=develop)](https://github.com/ValetCona/ff14-macro/actions/workflows/deploy.yml)
[![Deploy (main)](https://github.com/ValetCona/ff14-macro/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/ValetCona/ff14-macro/actions/workflows/deploy.yml)

ファイナルファンタジーXIVのクラフター向け製作マクロを、ブラウザ上で組み立て・自動構築できるツールです。

**本番環境: https://ff14.vcona.net/macro/**

## できること

- **手動構築**: スキルを並べて工数・品質・耐久・CPをシミュレーション。必要能力値（CP・作業精度・加工精度・初期品質）の逆算や、マクロテキストの生成もできます。
- **自動構築**: ステータスとレシピ条件からマクロを探索して生成します。1レシピ向けの個別マクロと、複数レシピで共用できるマクロの両方に対応。手数最小・品質の余裕最大・実行時間最小から目的を選べます。
- **保存と共有**: マクロやレシピセットはブラウザ内に保存され、JSONでのバックアップ／復元も可能です。マクロは共有リンクやXへの投稿で渡せます。
- **特殊条件への対応**: 食事・薬品、マイスター専用スキル、コスモエクスプローラーのコスモステディハンドに対応しています。
- **計算ロジック解説**: ツール内のタブで、計算式や探索の仕組みを説明しています。

自動構築は探索による生成のため、最適なマクロであることは保証しません。使う前に結果を確認してください。入力データはブラウザ内にのみ保存され、サーバーへ送信されません。

## 開発メモ

- `develop` ブランチ: 開発環境へ自動デプロイ
- `main` ブランチ: 本番環境へ自動デプロイ。`develop` からのプルリクエスト専用
