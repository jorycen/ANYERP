$ErrorActionPreference = 'Stop'
function Invoke-Git {
    & git -c core.quotepath=false @args
    if ($LASTEXITCODE -ne 0) { throw "Git 操作失败（退出码 $LASTEXITCODE），请查看上方提示。" }
}
try {
    Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
    $repo = (Resolve-Path (Invoke-Git rev-parse --show-toplevel)).Path
    if ($repo -ne (Get-Location).Path) { throw '当前目录不是 ANY-ERP 仓库根目录。' }
    $urls = @(Invoke-Git remote get-url --push --all origin)
    if ($urls.Count -ne 1 -or $urls[0] -notin @('https://github.com/jorycen/ANYERP.git','git@github.com:jorycen/ANYERP.git')) { throw 'origin 推送地址与 ANYERP 仓库不符。' }
    $branch = Invoke-Git symbolic-ref --short HEAD
    Write-Host "当前分支 $branch，目标 $($urls[0]) 的 main 分支"
    Invoke-Git fetch origin refs/heads/main
    $base = Invoke-Git rev-parse FETCH_HEAD
    & git merge-base --is-ancestor $base HEAD
    if ($LASTEXITCODE -ne 0) { throw '当前分支未包含远端 main 的最新提交，请先合并并检查差异，再上传。' }
    Write-Host '本地已有的待上传提交'
    Invoke-Git log --oneline "$base..HEAD"
    Invoke-Git diff --name-status "$base..HEAD"
    $paths = @('backend/src','backend/test','backend/db_migrations','backend/public','frontend/web/src','frontend/web/public','backend/package*.json','frontend/web/package*.json','frontend/web/vite.config.*','frontend/web/index.html')
    $staged = @(Invoke-Git diff --cached --name-only)
    if ($staged.Count) {
        Write-Host '本次仅提交已暂存清单'
        $allowed = @(Invoke-Git diff --cached --name-only -- @paths 'BUSINESS_RULES.md' 'DECISIONS.md' 'CHANGELOG.md' 'scripts/upload-github.ps1' '上传.bat')
        if (@($staged | Where-Object { $_ -notin $allowed }).Count) { throw '暂存区含上传范围以外的文件，请先检查 git diff --cached --name-only。' }
        Invoke-Git diff --cached --name-status
    } else {
        $changes = @(Invoke-Git status --porcelain --untracked-files=all -- @paths)
        $changes | Out-Host
    }
    if (!$staged.Count -and !$changes.Count -and (Invoke-Git rev-parse HEAD) -eq $base) { Write-Host '已同步，无待上传内容。'; exit 0 }
    if ((Read-Host '核对清单后输入 Y 提交并上传至 main，直接回车取消') -ne 'Y') { Write-Host '已取消。'; exit 0 }
    if ($staged.Count -or $changes.Count) {
        $message = Read-Host '输入本次提交说明（回车使用默认说明）'
        if ([string]::IsNullOrWhiteSpace($message)) { $message = '更新 ERP 后台和 Web' }
        if (!$staged.Count) {
            $present = @($paths | Where-Object { (Test-Path $_) -or @(Invoke-Git ls-files -- $_).Count })
            Invoke-Git add -A -- @present
        }
        Invoke-Git diff --cached --check
        Invoke-Git commit -m $message
    }
    Invoke-Git push origin HEAD:refs/heads/main
    Write-Host "上传成功，提交 $(Invoke-Git rev-parse --short HEAD)"
} catch {
    Write-Host $_ -ForegroundColor Red
    exit 1
}
