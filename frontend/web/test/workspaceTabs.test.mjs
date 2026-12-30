import test from 'node:test'
import assert from 'node:assert/strict'
import { closeTargets, neighbor, menuEntries, savedPaths } from '../src/utils/workspaceTabs.mjs'

const tabs = ['/', '/a', '/b', '/c'].map(path => ({ path }))
test('bulk closing preserves the pinned home and respects the clicked tab', () => {
  for (const [action, expected] of Object.entries({
    one: ['/b'], others: ['/a', '/c'], left: ['/a'], right: ['/c'], all: ['/a', '/b', '/c']
  })) assert.deepEqual(closeTargets(tabs, '/b', action).map(t => t.path), expected)
  assert.deepEqual(closeTargets(tabs, '/', 'one'), [])
  assert.deepEqual(closeTargets(tabs, '/missing', 'all'), [])
})
test('closing active selects right then left then home', () => {
  assert.equal(neighbor(tabs, '/b', [tabs[2]]), tabs[3])
  assert.equal(neighbor(tabs, '/c', [tabs[3]]), tabs[2])
  assert.equal(neighbor(tabs, '/c', tabs.slice(1)), tabs[0])
})
test('restore only authorized leaf paths without queries, duplicates or home', () => {
  const allowed = new Set(menuEntries([{path: '/', children: []}, {path: '/group', children: [{path: '/b'}]}]).map(m => m.path))
  assert.deepEqual(savedPaths('["/","/b","/a","/group","/b?q=1","/b"]', allowed), ['/b'])
  assert.deepEqual(savedPaths('bad', allowed), [])
})
