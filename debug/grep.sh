#!/bin/bash
curl -sL https://webview.ahealth.app/gift-unwrap/assets/index-C8jHbiwz.js -o /tmp/b.js
{ echo "== block contexts"; grep -oE '.{0,160}\.block.{0,200}' /tmp/b.js | head -40
  echo "== paused contexts"; grep -oE '.{0,200}paused.{0,120}' /tmp/b.js | head -20
  echo "== web-gifts"; grep -oE '.{0,150}web-gifts.{0,150}' /tmp/b.js | head -10; } > debug/blocks.txt
