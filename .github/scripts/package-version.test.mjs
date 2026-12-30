import assert from 'node:assert/strict'
import { test } from 'node:test'

import { canaryTarget, nextVersion, shouldPublish, taggedVersion } from './package-version.mjs'

test('仅正式版标签发布到 latest', () => {
  assert.deepEqual(taggedVersion('v2.46.0'), { version: '2.46.0', channel: 'latest' })
  assert.deepEqual(taggedVersion('v2.46.0-beta.6'), { version: '2.46.0-beta.6', channel: 'beta' })
  assert.deepEqual(taggedVersion('v2.46.0-rc.0'), { version: '2.46.0-rc.0', channel: 'rc' })
})

test('拒绝非法标签及未启用的发布渠道', () => {
  for (const tag of ['v2.46', 'v02.46.0', 'v2.46.0-beta.01', 'v2.46.0-latest.1', 'v2.46.0-alpha.0', 'v2.46.0-rc.1/other']) {
    assert.throws(() => taggedVersion(tag), /不支持的发布标签/)
  }
})

test('按上游的提交类型推导 canary 版本，破坏性变更优先', () => {
  assert.equal(nextVersion('2.45.3', 'fix: 修复'), '2.45.4')
  assert.equal(nextVersion('2.45.3', 'ci: 同步\nfeat(web): 增加功能'), '2.46.0')
  assert.equal(nextVersion('2.45.3', 'feat: 新功能\nfix(core)!: 不兼容变更'), '3.0.0')
})

test('已有更高的 beta/rc 标签时，以标签确定的版本作为 canary 目标', () => {
  assert.deepEqual(canaryTarget('2.46.0', ['v2.47.0-beta.1', 'v2.47.0-beta.0', 'v2.46.0']), {
    base: '2.47.0',
    boundary: 'refs/tags/v2.47.0-beta.1',
    planned: true
  })
  assert.deepEqual(canaryTarget('2.46.0', ['v2.46.0', 'v2.45.3']), { base: '2.46.0', boundary: null, planned: false })
  assert.equal(nextVersion('2.47.0', 'fix: 修复', { planned: true }), '2.47.0')
  assert.equal(nextVersion('2.47.0', 'feat: 新功能', { planned: true }), '2.47.0')
  assert.equal(nextVersion('2.47.0', 'feat!: 不兼容变更', { planned: true }), '3.0.0')
})

test('重跑跳过已发布版本，禁止旧任务回退同一渠道', () => {
  const registry = {
    versions: ['2.45.3', '2.46.0-beta.10'],
    'dist-tags': { latest: '2.45.3', beta: '2.46.0-beta.10', canary: '2.46.0-canary.3388.de7bb18' }
  }
  assert.equal(shouldPublish(registry, '2.45.3', 'latest'), false)
  assert.equal(shouldPublish(registry, '2.46.0-rc.0', 'rc'), true)
  assert.equal(shouldPublish(registry, '2.46.0-canary.3389.abcdef0', 'canary'), true)
  assert.throws(() => shouldPublish(registry, '2.46.0-beta.9', 'beta'), /回退/)
  assert.throws(() => shouldPublish(registry, '2.45.2', 'latest'), /回退/)
  assert.throws(() => shouldPublish({}, '2.46.0', 'latest'))
})

test('canary 允许纠正误升的大版本，但构建序号不能回退', () => {
  const registry = {
    versions: ['3.0.0-canary.3410.a037334'],
    'dist-tags': { canary: '3.0.0-canary.3410.a037334' }
  }
  assert.equal(shouldPublish(registry, '2.47.0-canary.3410.a037334', 'canary'), true)
  assert.equal(shouldPublish(registry, '2.47.0-canary.3411.abcdef0', 'canary'), true)
  assert.throws(() => shouldPublish(registry, '2.47.0-canary.3409.abcdef0', 'canary'), /回退/)
  assert.throws(() => shouldPublish(registry, '2.47.0-canary.pr42.abcdef0', 'canary'), /回退/)
})
