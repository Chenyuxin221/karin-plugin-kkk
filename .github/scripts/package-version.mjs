import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { isSemverGreater } from '../../packages/core/src/module/utils/release/semver.ts'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const releaseTag = /^v\d+\.\d+\.\d+(?:-(?:beta|rc)\.(0|[1-9]\d*))?$/

export function taggedVersion(tag) {
  const match = /^v([\d.]+)(?:-(beta|rc)\.(0|[1-9]\d*))?$/.exec(tag)
  if (!match || !stable.test(match[1])) throw new Error(`不支持的发布标签 ${tag}，请使用 vX.Y.Z、vX.Y.Z-beta.N 或 vX.Y.Z-rc.N`)
  return { version: tag.slice(1), channel: match[2] ?? 'latest' }
}

export function nextVersion(base, subjects, { planned = false } = {}) {
  const [major, minor, patch] = base.split('.').map(Number)
  if (/BREAKING CHANGE|!:/m.test(subjects)) return `${major + 1}.0.0`
  if (!planned && /^feat(\(.+\))?:/m.test(subjects)) return `${major}.${minor + 1}.0`
  return planned ? base : `${major}.${minor}.${patch + 1}`
}

/**
 * 已合并的最高版本标签决定当前开发目标：
 * 已有更高的 beta/rc 标签时，下一个版本号已经由发版脚本选定（如 v2.47.0-beta.1 → 2.47.0），
 * 直接以它的基础版本为 base，不再从被合并进来的历史里重算 minor。
 */
export function canaryTarget(manifestVersion, tags) {
  const pinned = manifestVersion.split('-')[0]
  if (!stable.test(pinned)) throw new Error(`无效的包版本 ${manifestVersion}`)
  const latest = tags.find((name) => releaseTag.test(name))
  if (!latest) return { base: pinned, boundary: null, planned: false }
  const base = latest.slice(1).split('-')[0]
  if (!isSemverGreater(base, pinned)) return { base: pinned, boundary: null, planned: false }
  return { base, boundary: `refs/tags/${latest}`, planned: true }
}

function patchIds(refArgs) {
  const log = execFileSync('git', ['log', '--no-merges', '-p', '--format=commit %H', ...refArgs], {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024
  })
  const out = execFileSync('git', ['patch-id', '--stable'], { input: log, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [patchId, sha] = line.trim().split(' ')
        return [sha, patchId]
      })
  )
}

function canaryBase(manifestVersion) {
  const tags = git('tag', '--merged', 'HEAD', '--list', 'v*', '--sort=-version:refname').split('\n')
  const { base, boundary, planned } = canaryTarget(manifestVersion, tags.filter(Boolean))

  let boundaries = []
  if (planned) {
    boundaries = [boundary]
  } else {
    // 上游重写历史后，同一个稳定版可能有多个提交。排除它们各自的历史，避免旧 feat! 触发大版本。
    const releases = git('log', '--format=%H', '--extended-regexp', `--grep=^chore: release v${base.replaceAll('.', '\\.')}$`, 'HEAD')
    boundaries = releases.split('\n').filter(Boolean)
    if (tags.includes(`v${base}`)) boundaries.push(`refs/tags/v${base}`)
    if (!boundaries.length) {
      const pin = git('log', '-1', '--first-parent', '--format=%H', '-G', '"version":', '--', 'packages/core/package.json')
      if (pin) boundaries.push(pin)
    }
  }

  // 合并重写过的上游历史会把旧提交以新哈希带回来；按补丁内容去掉重复提交，只留 base 之后真正新增的变更。
  const previous = boundaries.length ? patchIds(boundaries) : new Map()
  const seen = new Set(previous.values())
  const candidates = patchIds(['HEAD', ...boundaries.map((ref) => `^${ref}`)])
  const raw = git('log', '--no-merges', '--format=%H%x00%s', 'HEAD', ...boundaries.map((ref) => `^${ref}`))
  const subjects = raw
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const [sha, subject] = line.split('\0')
      return candidates.has(sha) && seen.has(candidates.get(sha)) ? [] : [subject]
    })
  return nextVersion(base, subjects.join('\n'), { planned })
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

function canaryBuild(version) {
  const match = /-canary\.(\d+)\./.exec(version)
  return match ? Number(match[1]) : null
}

export function shouldPublish(registry, version, channel) {
  if (registry.versions.includes(version)) return false
  const current = registry['dist-tags'][channel]
  if (current && isSemverGreater(current, version)) {
    // canary 的目标版本会随 beta/rc 标签变化；按构建序号单调前进，允许纠正误升的大版本号。
    const from = channel === 'canary' ? canaryBuild(current) : null
    const to = channel === 'canary' ? canaryBuild(version) : null
    if (from === null || to === null || to < from) throw new Error(`禁止将 ${channel} 从 ${current} 回退到 ${version}`)
  }
  return true
}

if (import.meta.main) {
  const { version, channel } = buildVersion()
  process.stdout.write(`version=${version}\nchannel=${channel}\n`)
}
