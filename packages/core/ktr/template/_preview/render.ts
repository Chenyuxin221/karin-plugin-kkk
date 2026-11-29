import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { HtmlWrapper, resolveTemplateStyle } from '@karinjs/template-react'
import React from 'react'
import { renderToString } from 'react-dom/server'

import { Root } from '@/root'

import { PreviewLayout } from './components/PreviewLayout'
import type { PreviewState } from './types'

type VideoPreviewRenderOptions = {
  filename: string
  filePath: string
  videoUrl: string
  removeCache: boolean
  createdAt: number
  expireAt?: number
  eventsUrl?: string
  /** 模板字体样式表地址（同源），由调用方按运行时环境给出 */
  fontStylesheetUrls: string[]
}

type VideoPreviewState = PreviewState & {
  serverNow: number
}

/** 读取并按需内联模板 CSS（相对 url 资源转 data URI）。 */
const loadInlineTemplateCss = (): string => {
  const distDir = path.join(Root.pluginPath, 'lib')
  const modulePath = path.relative(Root.pluginPath, fileURLToPath(import.meta.url))
  const cssPath = modulePath.startsWith(`lib${path.sep}`)
    ? path.join(distDir, 'style.css')
    : resolveTemplateStyle({
        cachePath: path.join(Root.pluginPath, 'node_modules', '.cache', 'ktr', 'style.css'),
        distDir
      })
  // HtmlWrapper 只借用它的 CSS 内联能力，不走完整外壳包装。
  return new HtmlWrapper({ cssPath }).loadInlineCss(cssPath)
}

const escapeVideoPreviewJson = (data: unknown): string => {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

/**
 * 渲染临时视频预览页 HTML（/kkk/ssr/video/* 使用）。
 * 逻辑与旧引擎 main.ts 中的实现一致，仅 CSS 来源换成 ktr 构建的 style.css。
 */
export const renderVideoPreviewPage = (options: VideoPreviewRenderOptions): string => {
  const serverNow = Date.now()
  const remainingMs = options.removeCache && options.expireAt ? Math.max(options.expireAt - serverNow, 0) : null
  const state: VideoPreviewState = {
    ...options,
    eventsUrl: options.eventsUrl ?? '',
    serverNow,
    remainingMs,
    removed: false
  }
  const appHtml = renderToString(React.createElement(PreviewLayout, { state }))
  const serializedState = escapeVideoPreviewJson(state)
  const cssContent = loadInlineTemplateCss()

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>临时预览</title>
${options.fontStylesheetUrls
  .map(
    (url) => `
  <link rel="stylesheet" href="${url}" />`
  )
  .join('')}
  <style>
    * { box-sizing: border-box; }
    :root { --preview-bg: #ffffff; --preview-fg: #0f172a; --preview-muted: #64748b; }
    @media (prefers-color-scheme: dark) {
      :root { --preview-bg: #050505; --preview-fg: #e2e8f0; --preview-muted: #94a3b8; }
    }
    body { margin: 0; font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--preview-bg); color: var(--preview-fg); }
    .preview-noise { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)' opacity='0.25'/%3E%3C/svg%3E"); mix-blend-mode: soft-light; opacity: 0.8; }
    @media (max-width: 720px) {
      .max-w-6xl { padding-left: 16px; padding-right: 16px; }
    }
  </style>
  <style>${cssContent}</style>
</head>
<body>
  <div id="app">${appHtml}</div>
  <script>
    window.__VIDEO_PREVIEW__=${serializedState};
    (() => {
      const state = window.__VIDEO_PREVIEW__ || {};
      const countdownEl = document.getElementById('preview-countdown');
      if (!countdownEl) return;
      const format = (ms) => {
        const totalSeconds = Math.max(Math.floor(ms / 1000), 0);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        const pad = (value) => String(value).padStart(2, '0');
        return hours > 0 ? pad(hours) + ':' + pad(minutes) + ':' + pad(seconds) : pad(minutes) + ':' + pad(seconds);
      };
      const update = (payload) => {
        if (!payload.removeCache) {
          countdownEl.textContent = '不删除';
          return;
        }
        if (payload.removed) {
          countdownEl.textContent = '00:00';
          return;
        }
        const remainingMs = typeof payload.remainingMs === 'number'
          ? payload.remainingMs
          : (payload.expireAt ? Math.max(payload.expireAt - (payload.serverNow || Date.now()), 0) : null);
        if (remainingMs === null) {
          countdownEl.textContent = '--:--';
          return;
        }
        countdownEl.textContent = format(remainingMs);
      };
      update(state);
      if (state.eventsUrl) {
        const source = new EventSource(state.eventsUrl);
        source.onmessage = (event) => {
          try {
            update(JSON.parse(event.data));
          } catch {}
        };
      }
    })();
  </script>
</body>
</html>`
}

export type { VideoPreviewRenderOptions }
