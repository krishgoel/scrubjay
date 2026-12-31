#!/bin/sh
set -eu

cd "$(dirname "$0")"
bun run --filter @scrubjay/ui build
mkdir -p dist/demo
cp landing/index.html landing/styles.css landing/activity.png public/icon.png dist/
cp -R ../packages/ui/dist/. dist/demo/
