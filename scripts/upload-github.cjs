'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const web = path.join(root, 'frontend/web')
const target = 'refs/heads/main'
const remote = /^(?:https:\/\/github\.com\/|git@github\.com:)jorycen\/ANYERP(?:\.git)?$/i
const roots = ['backend/src', 'backend/test', 'backend/scripts', 'backend/db_migrations',
  'backend/docs', 'frontend/web/src', 'frontend/web/public', 'frontend/web/test', 'scripts']
const files = new Set(['AGENTS.md', 'CHANGELOG.md', 'DECISIONS.md', 'BUSINESS_RULES.md',
  'Dockerfile', '.dockerignore', '.gitignore', '.editorconfig', '上传.bat', 'frontend/web/index.html'])
const unsafe = /冲突副本|(?:^|\/)(?:\.env(?!\.example$)(?:\..*)?|node_modules|\.git|\.ssh|\.codex[^/]*|tmp|backup[s]?|\.worktree[^/]*|credentials?[^/]*|id_rsa|id_ed25519|secrets?\.json)(?:\/|$)|\.(?:env|log|tmp|bak|pem|key|pfx|p12|sqlite|dump|zip)$/i
function source(name) {
  return !unsafe.test(name) && (files.has(name) || roots.some(dir => name.startsWith(dir + '/')) ||
    /^(backend|frontend\/web)\/(package(-lock)?\.json|\.env\.example|\.dockerignore|Dockerfile|vite\.config\.[cm]?[jt]s)$/.test(name))
}
function checkPaths(names) {
  const bad = names.filter(n => !source(n) && !(n.startsWith('backend/public/') && !unsafe.test(n)))
  if (bad.length) throw Error('待上传内容中有非项目文件或敏感路径，请先检查：\n' + bad.join('\n'))
}
function run(args, input) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root, encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit']
  }).trimEnd()
}
function build() {
  const dist = path.join(web, 'dist')
  if (fs.existsSync(dist) && fs.realpathSync(dist) !== path.join(fs.realpathSync(web), 'dist')) throw Error('构建路径异常')
  console.log('正在构建 Web，请稍候…')
  execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd run build'], { cwd: web, stdio: 'inherit' })
  const outputs = fs.readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(dist, path.join(entry.parentPath || entry.path, entry.name)).split(path.sep).join('/'))
    .filter(n => !unsafe.test(n))
  if (!outputs.includes('index.html') || !outputs.some(n => /^assets\/.*\.js$/.test(n))) throw Error('构建不完整，已停止。')
  const deployment = path.join(root, 'backend/public')
  for (const name of outputs) {
    const dest = path.join(deployment, name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(path.join(dist, name), dest)
  }
  console.log('已同步本次构建的 ' + outputs.length + ' 个文件。')
  return outputs.map(n => 'backend/public/' + n)
}

function upload({ preview = false, git = run, compile = build } = {}) {
  const lines = (...args) => git(args).split('\0').filter(Boolean)
  const diff = (...args) => lines('diff', '--no-renames', '--name-only', '-z', ...args)
  const head = () => git(['rev-parse', 'HEAD'])
  const top = git(['rev-parse', '--show-toplevel'])
  if (fs.realpathSync(top) !== fs.realpathSync(root)) throw Error('请在 ANY-ERP 仓库运行。')
  for (const mode of [[], ['--push']]) {
    const url = git(['remote', 'get-url', ...mode, '--all', 'origin'])
    if (!remote.test(url)) throw Error('origin 地址不是唯一的 jorycen/ANYERP，已停止。')
  }
  const branch = git(['symbolic-ref', '--short', 'HEAD'])
  console.log('当前分支 ' + branch + ' → github.com/jorycen/ANYERP main')
  for (const state of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply']) {
    if (fs.existsSync(path.resolve(root, git(['rev-parse', '--git-path', state])))) throw Error('有未完成的 Git 操作：' + state)
  }
  if (!preview) git(['fetch', '--no-tags', 'origin', target])
  const base = git(['rev-parse', preview ? 'origin/main' : 'FETCH_HEAD'])
  const start = head()
  if (git(['merge-base', base, start]) !== base) throw Error('本地未包含远端 main 的最新提交，请先合并。不会强制覆盖。')
  const pending = lines('log', '--format=', '--name-only', '--no-renames', '-z', base + '..HEAD')
  checkPaths(pending)
  const staged = diff('--cached')
  checkPaths(staged)
  const updates = diff('HEAD')
  checkPaths(updates)
  const added = lines('ls-files', '--others', '--exclude-standard', '-z', '--', ...roots, 'backend', 'frontend/web', '上传.bat')
  const paths = [...new Set([...updates, ...added, ...staged].filter(source))]
  // Do not silently discard a partially staged change that is absent on disk.
  const overwritten = staged.filter(n => !updates.includes(n))
  if (overwritten.length) throw Error('暂存版本已被工作区撤回，请先检查：' + overwritten.join('、'))
  const publicChanges = updates.filter(n => n.startsWith('backend/public/'))
  checkPaths(publicChanges)
  console.log('已有待上传提交：\n' + (git(['log', '--oneline', base + '..HEAD']) || '无'))
  console.log('本地项目改动：\n' + ([...paths, ...publicChanges].join('\n') || '无'))
  if (preview) { console.log('仅检查本地清单，未构建、暂存、提交或推送。'); return }
  const before = paths.map(n => fs.existsSync(n) ? fs.statSync(n).mtimeMs : null)
  const built = compile()
  if (paths.some((n,i) => before[i] !== (fs.existsSync(n) ? fs.statSync(n).mtimeMs : null))) {
    throw Error('构建期间项目文件被修改，请重新运行。')
  }
  if (head() !== start || git(['symbolic-ref', '--short', 'HEAD']) !== branch) throw Error('构建期间分支发生变化，请重新运行。')
  const staging = [...new Set([...paths, ...publicChanges, ...built])]
  checkPaths(staging)
  if (staging.length) git(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], staging.join('\0') + '\0')
  const ready = diff('--cached')
  checkPaths(ready)
  if (ready.length) {
    console.log('本次提交 ' + ready.length + ' 个文件。')
    git(['diff', '--cached', '--check', '--', '.', ':(exclude)backend/public/**'])
    git(['commit', '-m', '更新 ANY-ERP 后台、Web 和部署产物 ' + new Date().toLocaleString('sv-SE')])
  }
  if (diff('HEAD').length) throw Error('仍有未提交的更改，未推送。请检查并重新运行。')
  const commit = head()
  if (commit !== base) {
    checkPaths(diff(base, commit))
    git(['push', 'origin', commit + ':' + target])
  }
  const actual = git(['ls-remote', '--exit-code', 'origin', target]).split(/\s+/)[0]
  if (actual !== commit) throw Error('远端 main 提交号与本次提交不一致，未确认上传成功。')
  console.log((commit === base ? '已是最新版本' : '上传成功') + '，GitHub main 已核验：' + commit.slice(0, 12))
}

module.exports = { upload, source, checkPaths }
if (require.main === module) {
  try {
    if (process.argv.slice(2).some(x => x !== '--check')) throw Error('仅支持 --check 检查模式或无参数上传。')
    upload({ preview: process.argv.includes('--check') })
  } catch (err) {
    if (err.stdout) console.error(String(err.stdout).trim())
    console.error('上传停止：' + err.message)
    process.exitCode = 1
  }
}
