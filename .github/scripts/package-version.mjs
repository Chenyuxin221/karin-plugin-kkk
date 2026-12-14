import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { isSemverGreater } from '../../packages/core/src/module/utils/release/semver.ts'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function taggedVersion(tag) {
  const match = /^v([\d.]+)(?:-(beta|rc)\.(0|[1-9]\d*))?$/.exec(tag)
  if (!match || !stable.test(match[1])) throw new Error(`不支持的发布标签 ${tag}，请使用 vX.Y.Z、vX.Y.Z-beta.N 或 vX.Y.Z-rc.N`)
  return { version: tag.slice(1), channel: match[2] ?? 'latest' }
}

export function nextVersion(base, subjects) {
  const [major, minor, patch] = base.split('.').map(Number)
  if (/BREAKING CHANGE|!:/m.test(subjects)) return `${major + 1}.0.0`
  if (/^feat(\(.+\))?:/m.test(subjects)) return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

function canaryBase(manifestVersion) {
  // fork 不一定推送了上游的稳定版标签，package.json 仍会随稳定版更新。
  const tags = git('tag', '--merged', 'HEAD', '--list', 'v*', '--sort=-version:refname').split('\n')
  const tag = tags.find((name) => stable.test(name.slice(1)))
  const pinned = manifestVersion.split('-')[0]
  if (!stable.test(pinned)) throw new Error(`无效的包版本 ${manifestVersion}`)
  const base = tag && isSemverGreater(tag.slice(1), pinned) ? tag.slice(1) : pinned

  // 上游重写历史后，同一个稳定版可能有多个提交。排除它们各自的历史，避免旧 feat! 触发大版本。
  const releases = git('log', '--format=%H', '--extended-regexp', `--grep=^chore: release v${base.replaceAll('.', '\\.')}$`, 'HEAD')
  const boundaries = releases.split('\n').filter(Boolean)
  if (tag === `v${base}`) boundaries.push(`refs/tags/${tag}`)
  if (!boundaries.length) {
    const pin = git('log', '-1', '--first-parent', '--format=%H', '-G', '"version":', '--', 'packages/core/package.json')
    if (pin) boundaries.push(pin)
  }
  const subjects = git('log', '--no-merges', '--format=%s', 'HEAD', ...boundaries.map((ref) => `^${ref}`))
  return nextVersion(base, subjects)
}

function buildVersion() {
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref } = process.env
  const pkg = JSON.parse(readFileSync('packages/core/package.json', 'utf8'))
  if (pkg.name !== '@huayunduan/karin-plugin-kkk') throw new Error(`意外的包名 ${pkg.name}`)
  if (event === 'push' && ref.startsWith('refs/tags/')) return taggedVersion(ref.slice('refs/tags/'.length))

  const base = canaryBase(pkg.version)
  const sha = git('rev-parse', '--short=7', 'HEAD')
  const build = event === 'pull_request' ? `pr${ref.split('/')[2]}` : git('rev-list', '--count', 'HEAD')
  // 纯数字且带前导零的短哈希不能直接作为 SemVer 标识符。
  const suffix = /^0\d+$/.test(sha) ? `g${sha}` : sha
  return { version: `${base}-canary.${build}.${suffix}`, channel: 'canary' }
}

export function shouldPublish(registry, version, channel) {
  if (registry.versions.includes(version)) return false
  const current = registry['dist-tags'][channel]
  if (current && isSemverGreater(current, version)) throw new Error(`禁止将 ${channel} 从 ${current} 回退到 ${version}`)
  return true
}

if (import.meta.main) {
  const { version, channel } = buildVersion()
  process.stdout.write(`version=${version}\nchannel=${channel}\n`)
}
