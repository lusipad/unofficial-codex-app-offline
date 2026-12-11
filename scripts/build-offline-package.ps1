[CmdletBinding()]
param(
    [string]$ConfigPath = 'config/offline-package.json',
    [switch]$SkipInstaller,
    [switch]$RequireInstaller,
    [string]$MetadataOutputPath = '',
    [string]$WorkRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

trap {
    Write-Error ('Unhandled error: ' + $_.Exception.Message)
    if ($null -ne $_.InvocationInfo) {
        Write-Error $_.InvocationInfo.PositionMessage
    }
    if (-not [string]::IsNullOrWhiteSpace($_.ScriptStackTrace)) {
        Write-Error $_.ScriptStackTrace
    }
    throw
}

function Write-BuildTrace {
    param([string]$Message)

    if ($env:GITHUB_ACTIONS -eq 'true') {
        Write-Host "[build-offline] $Message"
    }
}

function Resolve-AbsolutePath {
    param(
        [Parameter(Mandatory = $true)][string]$BasePath,
        [Parameter(Mandatory = $true)][string]$PathValue
    )

    if ([System.IO.Path]::IsPathRooted($PathValue)) {
        return [System.IO.Path]::GetFullPath($PathValue)
    }

    return [System.IO.Path]::GetFullPath((Join-Path $BasePath $PathValue))
}

function Get-RelativePath {
    param(
        [Parameter(Mandatory = $true)][string]$BasePath,
        [Parameter(Mandatory = $true)][string]$PathValue
    )

    $resolvedBasePath = [System.IO.Path]::GetFullPath($BasePath)
    $resolvedTargetPath = [System.IO.Path]::GetFullPath($PathValue)
    $baseRoot = [System.IO.Path]::GetPathRoot($resolvedBasePath)
    $targetRoot = [System.IO.Path]::GetPathRoot($resolvedTargetPath)

    if (-not [string]::Equals($baseRoot, $targetRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $resolvedTargetPath.Replace('\\', '/').Replace('\', '/')
    }

    if ($resolvedBasePath -eq $resolvedTargetPath) {
        return '.'
    }

    if (-not $resolvedBasePath.EndsWith([string][System.IO.Path]::DirectorySeparatorChar) -and
        -not $resolvedBasePath.EndsWith([string][System.IO.Path]::AltDirectorySeparatorChar)) {
        $resolvedBasePath += [System.IO.Path]::DirectorySeparatorChar
    }

    $baseUri = [System.Uri]$resolvedBasePath
    $targetUri = [System.Uri]$resolvedTargetPath
    $relativePath = [System.Uri]::UnescapeDataString(
        $baseUri.MakeRelativeUri($targetUri).ToString()
    ).Replace('/', [System.IO.Path]::DirectorySeparatorChar)

    return $relativePath.Replace('\\', '/').Replace('\', '/')
}

function Get-FileSha256 {
    param([Parameter(Mandatory = $true)][string]$PathValue)

    return (Get-FileHash -Algorithm SHA256 -Path $PathValue).Hash.ToLowerInvariant()
}

function New-ZipWithUnixExecutable {
    param(
        [Parameter(Mandatory = $true)][string]$SourceRoot,
        [Parameter(Mandatory = $true)][string]$DestinationPath,
        [string[]]$ExecutableRelativePaths = @()
    )

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $DestinationPath) {
        Remove-Item -LiteralPath $DestinationPath -Force
    }

    $sourceFullPath = [System.IO.Path]::GetFullPath($SourceRoot)
    $zip = [System.IO.Compression.ZipFile]::Open($DestinationPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $executableSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
        foreach ($relativePath in $ExecutableRelativePaths) {
            [void]$executableSet.Add($relativePath.Replace('\', '/'))
        }

        foreach ($file in Get-ChildItem -LiteralPath $sourceFullPath -Recurse -File -Force) {
            $entryName = Get-RelativePath -BasePath $sourceFullPath -PathValue $file.FullName
            $entry = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip,
                $file.FullName,
                $entryName,
                [System.IO.Compression.CompressionLevel]::Optimal
            )
            if ($executableSet.Contains($entryName)) {
                $entry.ExternalAttributes = (0x81ED -shl 16)
            }
        }
    }
    finally {
        $zip.Dispose()
    }
}

function Get-OptionalProperty {
    param(
        [Parameter(Mandatory = $false)]$Object,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if ($null -eq $Object) {
        return $null
    }

    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) {
        return $null
    }

    return $property.Value
}

function Get-RequiredProperty {
    param(
        [Parameter(Mandatory = $false)]$Object,
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Context
    )

    $value = Get-OptionalProperty -Object $Object -Name $Name
    if ($null -eq $value -or ([string]$value).Trim() -eq '') {
        throw "$Context.$Name is required."
    }

    return $value
}

function Find-Iscc {
    $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue

    if ($null -ne $command) {
        return $command.Source
    }

    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe'),
        'C:/Program Files (x86)/Inno Setup 6/ISCC.exe',
        'C:/Program Files/Inno Setup 6/ISCC.exe'
    )

    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) {
            return $candidate
        }
    }

    return $null
}

function Invoke-NpmCommand {
    param(
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($null -eq $npm) {
        $npm = Get-Command npm -ErrorAction SilentlyContinue
    }
    if ($null -eq $npm) {
        throw 'npm was not found. It is required to build the Codex Web gateway.'
    }

    $process = Start-Process -FilePath $npm.Source -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw "npm $($Arguments -join ' ') failed with exit code $($process.ExitCode)."
    }
}

function Add-WebGatewayRuntime {
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [Parameter(Mandatory = $true)][string]$InternalRoot
    )

    $sourceRoot = Join-Path $RepoRoot 'web-gateway'
    if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'package.json') -PathType Leaf)) {
        return $null
    }

    Write-BuildTrace 'Building Codex Web gateway.'
    Invoke-NpmCommand -WorkingDirectory $sourceRoot -Arguments @('ci')
    Invoke-NpmCommand -WorkingDirectory $sourceRoot -Arguments @('run', 'build:gateway')

    $destinationRoot = Join-Path $InternalRoot 'web'
    if (Test-Path -LiteralPath $destinationRoot) {
        Remove-Item -LiteralPath $destinationRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $destinationRoot | Out-Null

    foreach ($fileName in @('start-web.mjs', 'package.json', 'package-lock.json', 'LICENSE')) {
        Copy-Item -LiteralPath (Join-Path $sourceRoot $fileName) -Destination (Join-Path $destinationRoot $fileName) -Force
    }

    Copy-Item -LiteralPath (Join-Path $sourceRoot 'node_modules') -Destination (Join-Path $destinationRoot 'node_modules') -Recurse -Force
    Invoke-NpmCommand -WorkingDirectory $destinationRoot -Arguments @('prune', '--omit=dev')
    Copy-Item -LiteralPath (Join-Path $sourceRoot 'web-shell') -Destination (Join-Path $destinationRoot 'web-shell') -Recurse -Force

    New-Item -ItemType Directory -Force -Path (Join-Path $destinationRoot 'gateway') | Out-Null
    Copy-Item -LiteralPath (Join-Path $sourceRoot 'gateway\dist') -Destination (Join-Path $destinationRoot 'gateway\dist') -Recurse -Force

    foreach ($requiredPath in @(
        'start-web.mjs',
        'gateway\dist\server.js',
        'web-shell\index.html',
        'web-shell\codex-bridge-polyfill.js',
        'node_modules\express\package.json',
        'node_modules\ws\package.json',
        'node_modules\smol-toml\package.json',
        'node_modules\@electron\asar\package.json'
    )) {
        if (-not (Test-Path -LiteralPath (Join-Path $destinationRoot $requiredPath) -PathType Leaf)) {
            throw "Codex Web gateway runtime is missing required file: $requiredPath"
        }
    }

    Write-BuildTrace 'Codex Web gateway bundled.'
    return [ordered]@{
        source = 'web-gateway'
        defaultHost = '127.0.0.1'
        defaultPort = 3737
    }
}

function Resolve-AppSourceTarget {
    param(
        [Parameter(Mandatory = $true)]$Config,
        [Parameter(Mandatory = $true)][string]$ScriptRoot
    )

    $mode = [string]$Config.appSource.mode
    switch ($mode) {
        'rg_adguard' {
            $resolverJson = node (Join-Path $ScriptRoot 'resolve-store-bundle-url.mjs') --package-family-name $Config.appSource.packageFamilyName --ring $Config.appSource.ring
            if ($LASTEXITCODE -ne 0) {
                throw 'The rg-adguard resolver failed.'
            }

            $resolved = $resolverJson | ConvertFrom-Json
            $resolvedFamily = [string](Get-OptionalProperty -Object $resolved -Name 'packageFamilyName')
            $resolvedVersion = [string](Get-OptionalProperty -Object $resolved -Name 'version')
            $selected = Get-OptionalProperty -Object $resolved -Name 'selected'
            $selectedFileName = [string](Get-OptionalProperty -Object $selected -Name 'fileName')
            $selectedSha1 = [string](Get-OptionalProperty -Object $selected -Name 'sha1')
            if (-not [string]::Equals($resolvedFamily, [string]$Config.appSource.packageFamilyName, [System.StringComparison]::OrdinalIgnoreCase) -or
                [string]::IsNullOrWhiteSpace($resolvedVersion) -or
                [string]::IsNullOrWhiteSpace($selectedFileName) -or
                [string]::IsNullOrWhiteSpace($selectedSha1)) {
                throw 'The rg-adguard resolver returned an incomplete or unexpected app source target.'
            }

            return $resolved
        }
        'official_cdn' {
            $resolverArgs = @('--package-family-name', [string]$Config.appSource.packageFamilyName)
            $cdnUrl = [string](Get-OptionalProperty -Object $Config.appSource -Name 'cdnUrl')
            if (-not [string]::IsNullOrWhiteSpace($cdnUrl)) {
                $resolverArgs += @('--url', $cdnUrl)
            }

            $resolverJson = node (Join-Path $ScriptRoot 'resolve-official-cdn-url.mjs') @resolverArgs
            if ($LASTEXITCODE -ne 0) {
                throw 'The official CDN resolver failed.'
            }

            $resolved = $resolverJson | ConvertFrom-Json
            $resolvedFamily = [string](Get-OptionalProperty -Object $resolved -Name 'packageFamilyName')
            $resolvedVersion = [string](Get-OptionalProperty -Object $resolved -Name 'version')
            $selected = Get-OptionalProperty -Object $resolved -Name 'selected'
            $selectedFileName = [string](Get-OptionalProperty -Object $selected -Name 'fileName')
            $selectedEtag = [string](Get-OptionalProperty -Object $selected -Name 'etag')
            if (-not [string]::Equals($resolvedFamily, [string]$Config.appSource.packageFamilyName, [System.StringComparison]::OrdinalIgnoreCase) -or
                [string]::IsNullOrWhiteSpace($resolvedVersion) -or
                [string]::IsNullOrWhiteSpace($selectedFileName) -or
                [string]::IsNullOrWhiteSpace($selectedEtag)) {
                throw 'The official CDN resolver returned an incomplete or unexpected app source target.'
            }

            return $resolved
        }
        'installed_store' {
            $package = Get-AppxPackage -Name $Config.packageId |
                Sort-Object Version -Descending |
                Select-Object -First 1
            if ($null -eq $package) {
                throw "Store package '$($Config.packageId)' was not found on this machine."
            }

            $resolvedFamily = [string]$package.PackageFamilyName
            $expectedFamily = [string]$Config.appSource.packageFamilyName
            if (-not [string]::IsNullOrWhiteSpace($expectedFamily) -and
                -not [string]::Equals($resolvedFamily, $expectedFamily, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "Installed Store package family '$resolvedFamily' does not match configured family '$expectedFamily'."
            }

            return [pscustomobject]@{
                packageFamilyName = $resolvedFamily
                version = [string]$package.Version
                installLocation = [string]$package.InstallLocation
            }
        }
        default {
            throw "Unsupported app source mode: $mode"
        }
    }
}

function Test-AppSourceCacheCompatible {
    param(
        [Parameter(Mandatory = $true)]$SourceMetadata,
        [Parameter(Mandatory = $true)]$Config,
        [Parameter(Mandatory = $false)]$ResolvedSource = $null
    )

    $configuredMode = [string]$Config.appSource.mode
    $cachedMode = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'sourceMode')
    $cachedFamily = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'packageFamilyName')
    $expectedFamily = [string]$Config.appSource.packageFamilyName
    if ([string]::IsNullOrWhiteSpace($cachedMode) -or
        -not [string]::Equals($cachedMode, $configuredMode, [System.StringComparison]::OrdinalIgnoreCase) -or
        [string]::IsNullOrWhiteSpace($cachedFamily) -or
        -not [string]::Equals($cachedFamily, $expectedFamily, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $false
    }

    $cachedVersion = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'version')
    if ([string]::IsNullOrWhiteSpace($cachedVersion)) {
        return $false
    }

    switch ($configuredMode) {
        'installed_store' {
            $resolvedVersion = [string](Get-OptionalProperty -Object $ResolvedSource -Name 'version')
            if ([string]::IsNullOrWhiteSpace($resolvedVersion)) {
                return $false
            }

            return [string]::Equals($cachedVersion, $resolvedVersion, [System.StringComparison]::OrdinalIgnoreCase)
        }
        'rg_adguard' {
            if ($null -eq $ResolvedSource) {
                return $false
            }

            $resolvedVersion = [string](Get-OptionalProperty -Object $ResolvedSource -Name 'version')
            $resolvedSelected = Get-OptionalProperty -Object $ResolvedSource -Name 'selected'
            $resolvedFileName = [string](Get-OptionalProperty -Object $resolvedSelected -Name 'fileName')
            $resolvedSha1 = [string](Get-OptionalProperty -Object $resolvedSelected -Name 'sha1')
            $cachedFileName = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'sourceFileName')
            $cachedSha1 = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'sourceSha1')
            if ([string]::IsNullOrWhiteSpace($resolvedVersion) -or
                [string]::IsNullOrWhiteSpace($resolvedFileName) -or
                [string]::IsNullOrWhiteSpace($resolvedSha1) -or
                [string]::IsNullOrWhiteSpace($cachedFileName) -or
                [string]::IsNullOrWhiteSpace($cachedSha1) -or
                -not [string]::Equals($cachedVersion, $resolvedVersion, [System.StringComparison]::OrdinalIgnoreCase) -or
                -not [string]::Equals($cachedFileName, $resolvedFileName, [System.StringComparison]::OrdinalIgnoreCase) -or
                -not [string]::Equals($cachedSha1, $resolvedSha1, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $false
            }

            return $true
        }
        'official_cdn' {
            if ($null -eq $ResolvedSource) {
                return $false
            }

            $resolvedVersion = [string](Get-OptionalProperty -Object $ResolvedSource -Name 'version')
            $resolvedSelected = Get-OptionalProperty -Object $ResolvedSource -Name 'selected'
            $resolvedFileName = [string](Get-OptionalProperty -Object $resolvedSelected -Name 'fileName')
            $resolvedEtag = [string](Get-OptionalProperty -Object $resolvedSelected -Name 'etag')
            $cachedFileName = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'sourceFileName')
            $cachedEtag = [string](Get-OptionalProperty -Object $SourceMetadata -Name 'sourceEtag')
            if ([string]::IsNullOrWhiteSpace($resolvedVersion) -or
                [string]::IsNullOrWhiteSpace($resolvedFileName) -or
                [string]::IsNullOrWhiteSpace($resolvedEtag) -or
                [string]::IsNullOrWhiteSpace($cachedFileName) -or
                [string]::IsNullOrWhiteSpace($cachedEtag) -or
                -not [string]::Equals($cachedVersion, $resolvedVersion, [System.StringComparison]::OrdinalIgnoreCase) -or
                -not [string]::Equals($cachedFileName, $resolvedFileName, [System.StringComparison]::OrdinalIgnoreCase) -or
                -not [string]::Equals($cachedEtag, $resolvedEtag, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $false
            }

            return $true
        }
        default {
            return $false
        }
    }
}

function Export-AppSource {
    param(
        [Parameter(Mandatory = $true)]$Config,
        [Parameter(Mandatory = $true)][string]$ScriptRoot,
        [Parameter(Mandatory = $true)][string]$SourceExportRoot,
        [Parameter(Mandatory = $false)]$ResolvedSource = $null,
        [Parameter(Mandatory = $false)][string]$WorkRoot = ''
    )

    $mode = [string]$Config.appSource.mode

    switch ($mode) {
        'installed_store' {
            & (Join-Path $ScriptRoot 'export-installed-store-app.ps1') -PackageId $Config.packageId -Destination $SourceExportRoot | Out-Null
            return [ordered]@{
                mode = $mode
                resolver = 'local-store-install'
            }
        }
        'rg_adguard' {
            $resolved = if ($null -ne $ResolvedSource) {
                $ResolvedSource
            } else {
                Resolve-AppSourceTarget -Config $Config -ScriptRoot $ScriptRoot
            }
            & (Join-Path $ScriptRoot 'import-store-bundle-from-url.ps1') `
                -BundleUrl $resolved.selected.href `
                -DownloadedFileName $resolved.selected.fileName `
                -ExpectedSha1 $resolved.selected.sha1 `
                -Destination $SourceExportRoot `
                -PackageFamilyName $Config.appSource.packageFamilyName `
                -WorkRoot $WorkRoot | Out-Null

            return [ordered]@{
                mode = $mode
                resolver = 'rg-adguard'
                packageFamilyName = $resolved.packageFamilyName
                selected = $resolved.selected
                version = $resolved.version
            }
        }
        'official_cdn' {
            $resolved = if ($null -ne $ResolvedSource) {
                $ResolvedSource
            } else {
                Resolve-AppSourceTarget -Config $Config -ScriptRoot $ScriptRoot
            }
            & (Join-Path $ScriptRoot 'import-store-bundle-from-url.ps1') `
                -BundleUrl $resolved.selected.href `
                -DownloadedFileName $resolved.selected.fileName `
                -ExpectedEtag $resolved.selected.etag `
                -ExpectedSize ([long]$resolved.selected.size) `
                -SourceMode 'official_cdn' `
                -Destination $SourceExportRoot `
                -PackageFamilyName $Config.appSource.packageFamilyName `
                -WorkRoot $WorkRoot | Out-Null

            return [ordered]@{
                mode = $mode
                resolver = 'official-cdn'
                packageFamilyName = $resolved.packageFamilyName
                selected = $resolved.selected
                version = $resolved.version
            }
        }
        default {
            throw "Unsupported app source mode: $mode"
        }
    }
}

function Get-ChromeExtensionConfig {
    param([Parameter(Mandatory = $true)][string]$AppRoot)

    $configPath = @(
        Join-Path $AppRoot 'resources\plugins\openai-bundled\plugins\chrome\scripts\extension-id.json'
        Join-Path $AppRoot 'resources\plugins\openai-bundled\plugins\chrome\scripts\extension-ids.json'
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if ($null -eq $configPath) {
        return $null
    }

    $config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    $extensionId = [string](Get-OptionalProperty -Object $config -Name 'extensionId')
    if ([string]::IsNullOrWhiteSpace($extensionId)) {
        $extensionId = [string](@(
            (Get-OptionalProperty -Object $config -Name 'extensionIds') |
                Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) } |
                Select-Object -First 1
        )[0])
    }
    if ([string]::IsNullOrWhiteSpace($extensionId)) {
        throw "Chrome plugin extension config is missing extensionId or extensionIds: $configPath"
    }

    return [pscustomobject]@{
        extensionId = $extensionId
        configPath = [string]$configPath
    }
}

function Invoke-CapturedProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments
    )

    $stdoutPath = [System.IO.Path]::GetTempFileName()
    $stderrPath = [System.IO.Path]::GetTempFileName()
    try {
        $quotedArguments = @($Arguments | ForEach-Object {
            if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
        })

        $process = Start-Process -FilePath $FilePath -ArgumentList $quotedArguments -NoNewWindow -Wait -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
        $outputParts = @()
        foreach ($capturePath in @($stdoutPath, $stderrPath)) {
            $captured = Get-Content -LiteralPath $capturePath -Raw -ErrorAction SilentlyContinue
            if (-not [string]::IsNullOrWhiteSpace($captured)) {
                $outputParts += $captured.TrimEnd()
            }
        }

        return [ordered]@{
            exitCode = [int]$process.ExitCode
            output = ($outputParts -join [System.Environment]::NewLine)
        }
    }
    finally {
        Remove-Item -LiteralPath $stdoutPath -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $stderrPath -Force -ErrorAction SilentlyContinue
    }
}

function Get-ArchiveToolCapability {
    param([Parameter(Mandatory = $true)][string]$ToolPath)

    $versionText = ''
    try {
        $probe = Invoke-CapturedProcess -FilePath $ToolPath -Arguments @('--version')
        $versionText = [string]$probe.output
    }
    catch {
        $versionText = ''
    }

    if ($versionText -match '(?i)bsdtar|libarchive') {
        # Windows ships bsdtar without liblzma on several builds, so those tar.exe copies
        # cannot read the .tar.xz primary runtime archive at all.
        return [ordered]@{
            flavor = 'bsdtar'
            supportsXz = ($versionText -match '(?i)liblzma')
            version = $versionText
        }
    }

    if ($versionText -match '(?i)GNU tar') {
        # GNU tar shells out to the xz binary for .tar.xz payloads.
        $xzCommand = Get-Command 'xz' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        return [ordered]@{
            flavor = 'gnutar'
            supportsXz = ($null -ne $xzCommand)
            version = $versionText
        }
    }

    return [ordered]@{
        flavor = 'unknown'
        supportsXz = $false
        version = $versionText
    }
}

function Get-SevenZipCandidatePath {
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($commandName in @('7z', '7zz', '7za')) {
        $command = Get-Command $commandName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $command) {
            $candidates.Add([string]$command.Source)
        }
    }

    foreach ($programFilesRoot in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ([string]::IsNullOrWhiteSpace($programFilesRoot)) { continue }
        $candidates.Add((Join-Path $programFilesRoot '7-Zip\7z.exe'))
    }

    return $candidates.ToArray()
}

function Resolve-ArchiveExtractionTool {
    $inspected = New-Object System.Collections.Generic.List[string]
    $seenPaths = New-Object System.Collections.Generic.List[string]
    $tarCandidates = New-Object System.Collections.Generic.List[string]

    if (-not [string]::IsNullOrWhiteSpace($env:SystemRoot)) {
        # Prefer the Windows-bundled bsdtar: a Git/MSYS GNU tar earlier on PATH reads
        # "C:\..." as a remote host specification and cannot extract into a Windows path.
        $tarCandidates.Add((Join-Path $env:SystemRoot 'System32\tar.exe'))
    }

    $pathTar = Get-Command 'tar' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $pathTar) {
        $tarCandidates.Add([string]$pathTar.Source)
    }

    foreach ($candidate in $tarCandidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        if ($seenPaths -contains $candidate.ToLowerInvariant()) { continue }
        $seenPaths.Add($candidate.ToLowerInvariant())
        if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }

        $capability = Get-ArchiveToolCapability -ToolPath $candidate
        $inspected.Add("$candidate [$($capability.flavor), xz=$($capability.supportsXz)]")
        if ($capability.supportsXz) {
            return [ordered]@{
                kind = 'tar'
                path = $candidate
                forceLocal = ($capability.flavor -eq 'gnutar')
                inspected = $inspected.ToArray()
            }
        }

    }

    foreach ($sevenZipCandidate in (Get-SevenZipCandidatePath)) {
        if ([string]::IsNullOrWhiteSpace($sevenZipCandidate)) { continue }
        if ($seenPaths -contains $sevenZipCandidate.ToLowerInvariant()) { continue }
        $seenPaths.Add($sevenZipCandidate.ToLowerInvariant())
        if (-not (Test-Path -LiteralPath $sevenZipCandidate -PathType Leaf)) { continue }

        $inspected.Add("$sevenZipCandidate [7-zip]")
        return [ordered]@{
            kind = 'sevenzip'
            path = $sevenZipCandidate
            forceLocal = $false
            inspected = $inspected.ToArray()
        }
    }

    return [ordered]@{
        kind = 'none'
        path = ''
        forceLocal = $false
        inspected = $inspected.ToArray()
    }
}

function Get-ArchiveExtractionHint {
    param(
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Output,
        [Parameter(Mandatory = $true)][string]$ExtractRoot
    )

    $hints = New-Object System.Collections.Generic.List[string]
    if ($Output -match '(?i)unrecognized archive format|unsupported compression|liblzma|lzma') {
        $hints.Add('The extractor cannot read .tar.xz. Install 7-Zip, or update Windows until "tar --version" reports liblzma.')
    }
    if ($Output -match '(?i)symlink|symbolic link|privilege') {
        $hints.Add('A privileged operation failed, usually creating a symbolic link. Enable Windows developer mode or run the build from an elevated PowerShell session.')
    }
    if ($Output -match '(?i)permission denied|access is denied|used by another process') {
        $hints.Add('A file could not be written. Exclude the build directory from real-time antivirus scanning and close anything holding the build output open.')
    }
    if ($Output -match '(?i)no space left|not enough space|disk full') {
        $hints.Add('The build drive ran out of space during extraction.')
    }
    if ($ExtractRoot.Length -gt 120) {
        $hints.Add("The extraction root is $($ExtractRoot.Length) characters long; deep paths break extraction on Windows. Re-run with a short work root, for example -WorkRoot C:\codex-build.")
    }
    if ($ExtractRoot -cmatch '[^\u0020-\u007E]') {
        $hints.Add('The extraction root contains non-ASCII characters, which some extractors cannot resolve. Re-run with an ASCII-only work root, for example -WorkRoot C:\codex-build.')
    }

    return $hints.ToArray()
}

function New-ArchiveExtractionErrorMessage {
    param(
        [Parameter(Mandatory = $true)][string]$ToolPath,
        [Parameter(Mandatory = $true)][int]$ExitCode,
        [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Output,
        [Parameter(Mandatory = $true)][string]$ExtractRoot
    )

    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("Failed to extract Codex primary runtime archive with exit code $ExitCode (extractor: $ToolPath).")
    if ([string]::IsNullOrWhiteSpace($Output)) {
        $lines.Add('The extractor reported no output.')
    }
    else {
        $lines.Add('Extractor output:')
        $outputLines = @($Output -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Last 20)
        foreach ($outputLine in $outputLines) {
            $lines.Add("  $($outputLine.Trim())")
        }
    }

    foreach ($hint in (Get-ArchiveExtractionHint -Output $Output -ExtractRoot $ExtractRoot)) {
        $lines.Add("Hint: $hint")
    }

    return ($lines -join [System.Environment]::NewLine)
}

function Expand-CodexRuntimeArchive {
    param(
        [Parameter(Mandatory = $true)][string]$ArchivePath,
        [Parameter(Mandatory = $true)][string]$ExtractRoot
    )

    $tool = Resolve-ArchiveExtractionTool
    $inspectedText = if ($tool.inspected.Count -gt 0) { $tool.inspected -join '; ' } else { 'none' }
    if ($tool.kind -eq 'none') {
        throw "No extractor able to read the Codex primary runtime archive (.tar.xz) was found. Install 7-Zip, or use a tar build with xz support. Inspected: $inspectedText"
    }

    Write-BuildTrace "Extracting Codex primary runtime with $($tool.path)."

    if ($tool.kind -eq 'sevenzip') {
        # 7-Zip cannot stream .tar.xz in one pass, so decompress to a staged tar first.
        $stageRoot = Join-Path (Split-Path -Parent $ExtractRoot) 'xz-stage'
        if (Test-Path -LiteralPath $stageRoot) {
            Remove-Item -LiteralPath $stageRoot -Recurse -Force
        }
        New-Item -ItemType Directory -Force -Path $stageRoot | Out-Null

        try {
            $decompressResult = Invoke-CapturedProcess -FilePath $tool.path -Arguments @('x', '-y', $ArchivePath, "-o$stageRoot")
            if ($decompressResult.exitCode -ne 0) {
                throw (New-ArchiveExtractionErrorMessage -ToolPath $tool.path -ExitCode $decompressResult.exitCode -Output $decompressResult.output -ExtractRoot $ExtractRoot)
            }

            $stagedTar = @(Get-ChildItem -LiteralPath $stageRoot -Filter '*.tar' -File) | Select-Object -First 1
            if ($null -eq $stagedTar) {
                throw "7-Zip did not produce a tar archive for the Codex primary runtime under $stageRoot."
            }

            $unpackResult = Invoke-CapturedProcess -FilePath $tool.path -Arguments @('x', '-y', $stagedTar.FullName, "-o$ExtractRoot")
            if ($unpackResult.exitCode -ne 0) {
                throw (New-ArchiveExtractionErrorMessage -ToolPath $tool.path -ExitCode $unpackResult.exitCode -Output $unpackResult.output -ExtractRoot $ExtractRoot)
            }
        }
        finally {
            if (Test-Path -LiteralPath $stageRoot) {
                Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue
            }
        }

        return
    }

    $tarArguments = @()
    if ($tool.forceLocal) {
        # GNU tar otherwise reads the drive letter in "C:\..." as a remote host specification.
        $tarArguments += '--force-local'
    }
    $tarArguments += @('-xf', $ArchivePath, '-C', $ExtractRoot)

    $extractionResult = Invoke-CapturedProcess -FilePath $tool.path -Arguments $tarArguments
    if ($extractionResult.exitCode -ne 0) {
        throw (New-ArchiveExtractionErrorMessage -ToolPath $tool.path -ExitCode $extractionResult.exitCode -Output $extractionResult.output -ExtractRoot $ExtractRoot)
    }
}

function Resolve-OfflineRuntimePluginMarketplaceRoot {
    param(
        [Parameter(Mandatory = $true)]$Config,
        [Parameter(Mandatory = $true)][string]$WorkRoot
    )

    $runtimePluginsConfig = Get-RequiredProperty -Object $Config -Name 'runtimePlugins' -Context 'config'
    $primaryRuntimeConfig = Get-RequiredProperty -Object $runtimePluginsConfig -Name 'primaryRuntime' -Context 'config.runtimePlugins'
    $source = [string](Get-RequiredProperty -Object $primaryRuntimeConfig -Name 'source' -Context 'config.runtimePlugins.primaryRuntime')

    if ($source -ne 'archive') {
        throw "Unsupported primary runtime plugin source '$source'."
    }

    $url = [string](Get-RequiredProperty -Object $primaryRuntimeConfig -Name 'url' -Context 'config.runtimePlugins.primaryRuntime')
    $expectedSha256 = ([string](Get-RequiredProperty -Object $primaryRuntimeConfig -Name 'sha256' -Context 'config.runtimePlugins.primaryRuntime')).ToLowerInvariant()
    $marketplacePath = [string](Get-RequiredProperty -Object $primaryRuntimeConfig -Name 'marketplacePath' -Context 'config.runtimePlugins.primaryRuntime')
    $version = [string](Get-OptionalProperty -Object $primaryRuntimeConfig -Name 'version')
    if ([string]::IsNullOrWhiteSpace($version)) {
        $version = 'runtime'
    }

    $runtimeWorkRoot = Join-Path $WorkRoot 'runtime-plugins'
    $archiveRoot = Join-Path $runtimeWorkRoot $version
    $archivePath = Join-Path $archiveRoot 'codex-primary-runtime.tar.xz'
    $extractRoot = Join-Path $archiveRoot 'extract'
    $marketplaceRoot = Join-Path $extractRoot $marketplacePath

    New-Item -ItemType Directory -Force -Path $archiveRoot | Out-Null

    $needsDownload = $true
    if (Test-Path -LiteralPath $archivePath -PathType Leaf) {
        $actualSha256 = Get-FileSha256 -PathValue $archivePath
        if ($actualSha256 -eq $expectedSha256) {
            $needsDownload = $false
        }
        else {
            Remove-Item -LiteralPath $archivePath -Force
        }
    }

    if ($needsDownload) {
        Write-BuildTrace "Downloading Codex primary runtime $version."
        $previousProgressPreference = $ProgressPreference
        $ProgressPreference = 'SilentlyContinue'
        try {
            Invoke-WebRequest -Uri $url -OutFile $archivePath -UseBasicParsing
        }
        finally {
            $ProgressPreference = $previousProgressPreference
        }

        $actualSha256 = Get-FileSha256 -PathValue $archivePath
        if ($actualSha256 -ne $expectedSha256) {
            throw "Downloaded Codex primary runtime hash mismatch. Expected $expectedSha256, got $actualSha256."
        }
    }

    if (Test-Path -LiteralPath $extractRoot) {
        Remove-Item -LiteralPath $extractRoot -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null

    Write-BuildTrace "Extracting Codex primary runtime $version."
    Expand-CodexRuntimeArchive -ArchivePath $archivePath -ExtractRoot $extractRoot

    if (-not (Test-Path -LiteralPath (Join-Path $marketplaceRoot '.agents\plugins\marketplace.json') -PathType Leaf)) {
        throw "Codex primary runtime marketplace was not found after extraction: $marketplaceRoot"
    }

    return [ordered]@{
        source = $source
        version = $version
        url = $url
        sha256 = $expectedSha256
        marketplaceRoot = $marketplaceRoot
    }
}

function Get-OfflineRuntimePluginSource {
    param(
        [Parameter(Mandatory = $true)][string]$MarketplaceRoot,
        [Parameter(Mandatory = $true)][string]$Name
    )

    $pluginRoot = Join-Path (Join-Path $MarketplaceRoot 'plugins') $Name
    if (Test-Path -LiteralPath (Join-Path $pluginRoot '.codex-plugin\plugin.json') -PathType Leaf) {
        return $pluginRoot
    }

    $pluginRoot = Join-Path $MarketplaceRoot $Name
    if (-not (Test-Path -LiteralPath $pluginRoot -PathType Container)) {
        throw "Offline runtime plugin source root is missing: $pluginRoot"
    }

    $directManifestPath = Join-Path $pluginRoot '.codex-plugin\plugin.json'
    if (Test-Path -LiteralPath $directManifestPath -PathType Leaf) {
        return $pluginRoot
    }

    $candidates = @(
        Get-ChildItem -LiteralPath $pluginRoot -Directory |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.codex-plugin\plugin.json') -PathType Leaf }
    )
    if ($candidates.Count -ne 1) {
        throw "Expected exactly one offline runtime plugin version for '$Name', found $($candidates.Count)."
    }

    return $candidates[0].FullName
}

function Add-OfflineRuntimePlugins {
    param(
        [Parameter(Mandatory = $true)][string]$AppRoot,
        [Parameter(Mandatory = $true)][string]$MarketplaceSourceRoot,
        [Parameter(Mandatory = $true)][string[]]$PluginNames
    )

    $marketplaceRoot = Join-Path $AppRoot 'resources\plugins\openai-bundled'
    $manifestPath = Join-Path $marketplaceRoot '.agents\plugins\marketplace.json'
    $pluginsRoot = Join-Path $marketplaceRoot 'plugins'

    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "Bundled plugin marketplace manifest was not found: $manifestPath"
    }

    New-Item -ItemType Directory -Force -Path $pluginsRoot | Out-Null

    $pluginInfo = @()
    foreach ($name in $PluginNames) {
        $sourceRoot = Get-OfflineRuntimePluginSource -MarketplaceRoot $MarketplaceSourceRoot -Name $name
        $destinationRoot = Join-Path $pluginsRoot $name
        if (Test-Path -LiteralPath $destinationRoot) {
            Remove-Item -LiteralPath $destinationRoot -Recurse -Force
        }

        Copy-Item -LiteralPath $sourceRoot -Destination $destinationRoot -Recurse -Force

        $pluginManifest = Get-Content -LiteralPath (Join-Path $destinationRoot '.codex-plugin\plugin.json') -Raw | ConvertFrom-Json
        $pluginInfo += [ordered]@{
            name = [string]$pluginManifest.name
            version = [string]$pluginManifest.version
            category = [string]$pluginManifest.interface.category
            path = "./plugins/$name"
        }
    }

    $marketplace = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    $existingPlugins = @($marketplace.plugins | Where-Object { $PluginNames -notcontains [string]$_.name })
    foreach ($plugin in $pluginInfo) {
        $existingPlugins += [ordered]@{
            name = $plugin.name
            source = [ordered]@{
                source = 'local'
                path = $plugin.path
            }
            policy = [ordered]@{
                installation = 'AVAILABLE'
                authentication = 'ON_INSTALL'
            }
            category = $plugin.category
        }
    }

    $marketplace | Add-Member -NotePropertyName plugins -NotePropertyValue $existingPlugins -Force
    $marketplaceJson = $marketplace | ConvertTo-Json -Depth 8
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($manifestPath, $marketplaceJson, $utf8WithoutBom)

    return $pluginInfo
}

function Repair-EncodedNodeModuleEntries {
    param([Parameter(Mandatory = $true)][string]$RootPath)

    if (-not (Test-Path -LiteralPath $RootPath -PathType Container)) {
        return @()
    }

    $repaired = @()
    $nodeModulesRoots = @(Get-ChildItem -LiteralPath $RootPath -Directory -Filter 'node_modules' -Recurse -ErrorAction SilentlyContinue)
    foreach ($nodeModulesRoot in $nodeModulesRoots) {
        $encodedDirectories = @(
            Get-ChildItem -LiteralPath $nodeModulesRoot.FullName -Directory -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.Name.Contains('%40') } |
                Sort-Object { $_.FullName.Length } -Descending
        )
        foreach ($encodedDirectory in $encodedDirectories) {
            if (-not (Test-Path -LiteralPath $encodedDirectory.FullName -PathType Container)) {
                continue
            }

            $targetName = $encodedDirectory.Name.Replace('%40', '@')
            $targetPath = Join-Path $encodedDirectory.Parent.FullName $targetName
            if (Test-Path -LiteralPath $targetPath) {
                continue
            }

            Move-Item -LiteralPath $encodedDirectory.FullName -Destination $targetPath
            $repaired += [ordered]@{
                from = $encodedDirectory.FullName
                to = $targetPath
            }
        }

        $encodedStatsigGlobalFiles = @(
            Get-ChildItem -LiteralPath $nodeModulesRoot.FullName -File -Recurse -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -like '%24_StatsigGlobal.*' }
        )
        foreach ($encodedFile in $encodedStatsigGlobalFiles) {
            if (-not (Test-Path -LiteralPath $encodedFile.FullName -PathType Leaf)) {
                continue
            }

            $targetName = $encodedFile.Name.Replace('%24', '$')
            $targetPath = Join-Path $encodedFile.Directory.FullName $targetName
            if (Test-Path -LiteralPath $targetPath) {
                continue
            }

            Move-Item -LiteralPath $encodedFile.FullName -Destination $targetPath
            $repaired += [ordered]@{
                from = $encodedFile.FullName
                to = $targetPath
            }
        }
    }

    return $repaired
}

function Assert-PristineAppSource {
    # patch-app-asar.mjs only accepts an unpatched Store payload: it keeps a
    # single shape per patch and has no re-patch path. A source-app left over
    # from an earlier local build can still carry codex-offline markers, which
    # would otherwise be staged and patched a second time.
    param([Parameter(Mandatory = $true)][string]$AppDir)

    $asarPath = Join-Path $AppDir 'resources/app.asar'
    if (-not (Test-Path -LiteralPath $asarPath)) {
        throw "Pristine source check: app.asar was not found at $asarPath."
    }

    $asarPaths = [System.Collections.Generic.List[string]]::new()
    $asarPaths.Add($asarPath)
    $webviewAsarPath = Join-Path $AppDir 'resources/webview.asar'
    if (Test-Path -LiteralPath $webviewAsarPath) {
        $asarPaths.Add($webviewAsarPath)
    }

    $marker = 'codex-offline:'
    $markerLength = $marker.Length
    foreach ($archivePath in $asarPaths) {
        $stream = [System.IO.File]::OpenRead($archivePath)
        try {
            $buffer = New-Object byte[] (1MB)
            $carry = ''
            while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $window = $carry + [System.Text.Encoding]::ASCII.GetString($buffer, 0, $read)
                if ($window.Contains($marker)) {
                    throw "Pristine source check failed: $archivePath already contains codex-offline patch markers. The patcher only accepts an unpatched Store payload; delete the cached source export and re-extract the Store bundle."
                }
                # Keep the tail so a marker split across two reads is still seen.
                $keep = [Math]::Min($window.Length, $markerLength)
                $carry = $window.Substring($window.Length - $keep)
            }
        }
        finally {
            $stream.Dispose()
        }
    }
}


$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptRoot '..'))
$configFile = Resolve-AbsolutePath -BasePath $repoRoot -PathValue $ConfigPath
$config = Get-Content -Path $configFile -Raw | ConvertFrom-Json

$workRoot = if ($WorkRoot) {
    [System.IO.Path]::GetFullPath($WorkRoot)
} else {
    Join-Path $repoRoot 'build/work'
}
$outputRoot = Resolve-AbsolutePath -BasePath $repoRoot -PathValue $config.packaging.outputDir
$sourceExportRoot = Join-Path $workRoot 'source-app'
$stageRoot = Join-Path $workRoot 'stage'

Write-BuildTrace 'Prepared work directories.'
New-Item -ItemType Directory -Force -Path $workRoot | Out-Null
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null

    Write-BuildTrace 'Syncing official skills.'
if ($null -ne $config.skills.official) {
    & (Join-Path $scriptRoot 'sync-official-skills.ps1') -ConfigPath $ConfigPath | Out-Null
    Write-BuildTrace 'Official skills synced.'
}

$sourceMetadataPath = Join-Path $sourceExportRoot 'metadata/package-metadata.json'
$sourceMetadata = $null
$appSourceInfo = $null
$version = $null
$resolvedAppSource = Resolve-AppSourceTarget -Config $config -ScriptRoot $scriptRoot
$cacheCandidate = (Test-Path (Join-Path $sourceExportRoot 'app/ChatGPT.exe')) -and (Test-Path $sourceMetadataPath)

if ($cacheCandidate) {
  $cachedMetadata = Get-Content -Path $sourceMetadataPath -Raw | ConvertFrom-Json
  if (Test-AppSourceCacheCompatible -SourceMetadata $cachedMetadata -Config $config -ResolvedSource $resolvedAppSource) {
      Write-BuildTrace 'Using matching cached app source (skip Export-AppSource).'
      $sourceMetadata = $cachedMetadata
      $version = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'version')
      $cachedSourceMode = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'sourceMode')
      $appSourceInfo = [ordered]@{
          mode = $cachedSourceMode
          resolver = 'cached'
          packageFamilyName = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'packageFamilyName')
          version = $version
      }
      $cachedInstallLocation = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'installLocation')
      if (-not [string]::IsNullOrWhiteSpace($cachedInstallLocation)) {
          $appSourceInfo['installLocation'] = $cachedInstallLocation
      }
      $cachedSourceFileName = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'sourceFileName')
      if (-not [string]::IsNullOrWhiteSpace($cachedSourceFileName)) {
          $appSourceInfo['selected'] = [ordered]@{
              fileName = $cachedSourceFileName
              href = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'sourceBundleUrl')
              sha1 = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'sourceSha1')
          }
      }
  } else {
      Write-BuildTrace 'Cached app source does not match the configured source target; exporting again.'
  }
}

if ($null -eq $sourceMetadata) {
  Write-BuildTrace 'Exporting app source.'
  $appSourceInfo = Export-AppSource -Config $config -ScriptRoot $scriptRoot -SourceExportRoot $sourceExportRoot -ResolvedSource $resolvedAppSource -WorkRoot $workRoot
  $sourceMetadata = Get-Content -Path $sourceMetadataPath -Raw | ConvertFrom-Json
  $version = [string](Get-OptionalProperty -Object $sourceMetadata -Name 'version')
}
$releaseBase = '{0}-{1}' -f $config.releaseNamePrefix, $version
$releaseTag = 'offline-v{0}' -f $version
$artifactRoot = Join-Path $outputRoot $releaseBase
$packageRoot = Join-Path $stageRoot $releaseBase

Write-BuildTrace 'Preparing package staging directories.'
if (Test-Path $artifactRoot) {
    Remove-Item -Path $artifactRoot -Recurse -Force
}

if (Test-Path $packageRoot) {
    Remove-Item -Path $packageRoot -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $artifactRoot | Out-Null
New-Item -ItemType Directory -Force -Path $packageRoot | Out-Null

# Internal subdirectory holds app payload and implementation files users do not
# need for daily use. Setup creates the daily Codex shortcut after first run.
$internalRoot = Join-Path $packageRoot '_internal'
New-Item -ItemType Directory -Force -Path $internalRoot | Out-Null

Assert-PristineAppSource -AppDir (Join-Path $sourceExportRoot 'app')
Write-BuildTrace 'Source payload verified unpatched.'

Write-BuildTrace 'App payload copied to _internal.'
Copy-Item -Path (Join-Path $sourceExportRoot 'app') -Destination (Join-Path $internalRoot 'app') -Recurse -Force
Copy-Item -Path (Join-Path $scriptRoot 'bootstrap-codex-skills.ps1') -Destination (Join-Path $internalRoot 'bootstrap-codex-skills.ps1') -Force
Copy-Item -Path (Join-Path $scriptRoot 'repair-chrome-host.ps1') -Destination (Join-Path $internalRoot 'repair-chrome-host.ps1') -Force
Copy-Item -Path (Join-Path $scriptRoot 'setup-codex-offline.ps1') -Destination (Join-Path $internalRoot 'setup-codex-offline.ps1') -Force

Write-BuildTrace 'Copying PowerShell shim for CLI /app discovery.'
$shimSource = Join-Path $scriptRoot 'powershell-shim\CodexOfflineShim'
$shimDest = Join-Path $internalRoot 'powershell-shim\CodexOfflineShim'
New-Item -ItemType Directory -Force -Path $shimDest | Out-Null
Copy-Item -Path (Join-Path $shimSource '*') -Destination $shimDest -Force

Write-BuildTrace 'Copying desktop IPC interception patches.'
$desktopPatchesSource = Join-Path $scriptRoot 'desktop-patches'
if (Test-Path $desktopPatchesSource) {
  foreach ($desktopPatchesDest in @(
    (Join-Path $internalRoot 'patches'),
    (Join-Path $internalRoot 'app\patches')
  )) {
    New-Item -ItemType Directory -Force -Path $desktopPatchesDest | Out-Null
    Copy-Item -Path (Join-Path $desktopPatchesSource '*') -Destination $desktopPatchesDest -Recurse -Force
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\gateway\src\ipc\codex\capabilityContractData.cjs') -Destination (Join-Path $desktopPatchesDest 'capabilityContractData.cjs') -Force
  }
  Write-BuildTrace 'Desktop patches copied to _internal/patches/ and app/patches/.'
} else {
  Write-BuildTrace 'Desktop patches source not found — continuing without IPC interception.'
}

Write-BuildTrace 'Bundling offline runtime plugins.'
$primaryRuntimePluginSource = Resolve-OfflineRuntimePluginMarketplaceRoot -Config $config -WorkRoot $workRoot
$runtimePluginsConfig = Get-RequiredProperty -Object $config -Name 'runtimePlugins' -Context 'config'
$primaryRuntimeConfig = Get-RequiredProperty -Object $runtimePluginsConfig -Name 'primaryRuntime' -Context 'config.runtimePlugins'
$offlineRuntimePluginNames = @((
        Get-RequiredProperty -Object $primaryRuntimeConfig -Name 'plugins' -Context 'config.runtimePlugins.primaryRuntime'
    ) | ForEach-Object { [string]$_ })
$offlineRuntimePluginInfo = Add-OfflineRuntimePlugins `
    -AppRoot (Join-Path $internalRoot 'app') `
    -MarketplaceSourceRoot $primaryRuntimePluginSource.marketplaceRoot `
    -PluginNames $offlineRuntimePluginNames
Write-BuildTrace 'Offline runtime plugins bundled.'
$encodedScopeRepairs = Repair-EncodedNodeModuleEntries -RootPath (Join-Path $internalRoot 'app/resources/plugins')
if (@($encodedScopeRepairs).Count -gt 0) {
    Write-BuildTrace "Repaired encoded scoped node_modules directories ($(@($encodedScopeRepairs).Count))."
}
$encodedCuaNodeRepairs = Repair-EncodedNodeModuleEntries -RootPath (Join-Path $internalRoot 'app/resources/cua_node')
if (@($encodedCuaNodeRepairs).Count -gt 0) {
    Write-BuildTrace "Repaired encoded scoped node_modules in cua_node ($(@($encodedCuaNodeRepairs).Count))."
}
$encodedAsarUnpackedRepairs = Repair-EncodedNodeModuleEntries -RootPath (Join-Path $internalRoot 'app/resources/app.asar.unpacked')
if (@($encodedAsarUnpackedRepairs).Count -gt 0) {
    Write-BuildTrace "Repaired encoded scoped node_modules in app.asar.unpacked ($(@($encodedAsarUnpackedRepairs).Count))."
}
$chromeExtensionInfo = $null
$chromeExtensionConfig = Get-ChromeExtensionConfig -AppRoot (Join-Path $internalRoot 'app')
if ($null -eq $chromeExtensionConfig) {
    throw 'Bundled Chrome plugin was not found in the app payload, so @chrome offline assets cannot be packaged.'
}

Write-BuildTrace 'Bundling Chrome extension offline assets.'
$chromeExtensionRoot = Join-Path $internalRoot 'chrome-extension'
$downloadChromeExtensionArgs = @(
    (Join-Path $scriptRoot 'download-chrome-extension.mjs'),
    '--extension-id',
    [string]$chromeExtensionConfig.extensionId,
    '--destination',
    $chromeExtensionRoot
)
$chromeExtensionSourceCrxProperty = $config.packaging.PSObject.Properties['chromeExtensionSourceCrx']
$chromeExtensionSourceCrx = if ($null -ne $chromeExtensionSourceCrxProperty) { [string]$chromeExtensionSourceCrxProperty.Value } else { '' }
if (-not [string]::IsNullOrWhiteSpace($chromeExtensionSourceCrx)) {
    $downloadChromeExtensionArgs += @(
        '--source-crx',
        (Resolve-AbsolutePath -BasePath $repoRoot -PathValue $chromeExtensionSourceCrx)
    )
}

$chromeExtensionJson = & node @downloadChromeExtensionArgs
if ($LASTEXITCODE -ne 0) {
    throw 'download-chrome-extension.mjs failed.'
}
$chromeExtensionInfo = ($chromeExtensionJson -join [Environment]::NewLine) | ConvertFrom-Json
Write-BuildTrace 'Chrome extension offline assets bundled.'

# Keep the desktop offline gate-override lists in sync before patching.
Write-BuildTrace 'Checking gate-override list sync.'
node (Join-Path $scriptRoot 'check-gate-override-sync.mjs')
if ($LASTEXITCODE -ne 0) {
    throw 'check-gate-override-sync.mjs failed: gate override lists are out of sync.'
}

# Patch app.asar so Codex runs correctly outside the MSIX container.
$patchScript = Join-Path $scriptRoot 'patch-app-asar.mjs'
$stagedAppDir = Join-Path $internalRoot 'app'

# Inventory the Statsig ids the unpatched bundle reads (diagnostic only). It runs
# before patching so a drifted build still leaves a report behind, and it lives
# outside the artifact directory, which is published as release assets.
$gateReportDir = Join-Path (Join-Path $outputRoot 'reports') $version
Write-BuildTrace 'Writing gate report.'
$gateReportArgs = @(
    (Join-Path $scriptRoot 'gate-report.mjs'),
    '--asar', (Join-Path $stagedAppDir 'resources\app.asar'),
    '--out-dir', $gateReportDir,
    '--version', $version
)
if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_STEP_SUMMARY)) {
    $gateReportArgs += @('--summary', $env:GITHUB_STEP_SUMMARY)
}
node @gateReportArgs
if ($LASTEXITCODE -ne 0) {
    Write-Warning 'gate-report.mjs failed; continuing without a gate report.'
}
Write-BuildTrace 'Patching app.asar for standalone launch.'
node $patchScript --app-dir $stagedAppDir
if ($LASTEXITCODE -ne 0) {
    throw 'patch-app-asar.mjs failed.'
}
Write-BuildTrace 'app.asar patched successfully.'

# Config example: look in the official skills sync output first, then fall back
# to vendor/skills if it still exists (legacy).
$envExampleSrc = Join-Path $repoRoot 'build/work/skills-official/.system/skill-installer/skill-installer.env.example'
if (-not (Test-Path $envExampleSrc)) {
    $envExampleSrc = Join-Path $repoRoot 'vendor/skills/.system/skill-installer/skill-installer.env.example'
}
if (Test-Path $envExampleSrc) {
    Copy-Item -Path $envExampleSrc -Destination (Join-Path $internalRoot 'skill-installer.env.example') -Force
}

# Include root docs so users have documentation and package history inside the package.
foreach ($docName in @('README.md', 'CHANGELOG.md')) {
    $docSrc = Join-Path $repoRoot $docName
    if (Test-Path $docSrc) {
        Copy-Item -Path $docSrc -Destination (Join-Path $packageRoot $docName) -Force
    }
}

# Generate the one-time setup command. Setup is intentionally visible because
# Chrome extension loading and native-host repair failures need readable output.
# Setup reads CODEX_HOME from skill-installer.env (bootstrap-codex-skills.ps1),
# so every launcher must hand the app and the web gateway the same home: an
# inherited CODEX_HOME wins, then the package root file, then _internal; the
# first CODEX_HOME in a file wins and relative paths resolve from the package
# root. Each launcher sets CODEX_OFFLINE_ROOT to the package root first.
$codexHomeImportCalls = @(
    'if not defined CODEX_HOME call :import-codex-home "%CODEX_OFFLINE_ROOT%skill-installer.env"',
    'if not defined CODEX_HOME call :import-codex-home "%CODEX_OFFLINE_ROOT%_internal\skill-installer.env"'
)
$codexHomeImportSubroutine = @(
    '',
    ':import-codex-home',
    'if not exist "%~1" exit /b 0',
    'pushd "%CODEX_OFFLINE_ROOT%"',
    'for /f "usebackq eol=# tokens=1,* delims==" %%A in ("%~1") do for /f "tokens=1" %%K in ("%%A") do if /i "%%K"=="CODEX_HOME" if not defined CODEX_HOME if not "%%~B"=="" set "CODEX_HOME=%%~fB"',
    'popd',
    'exit /b 0'
)

$dailyLaunchCmd = @(
    '@echo off',
    'setlocal',
    'set CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE=1',
    'set "CODEX_OFFLINE_ROOT=%~dp0"'
) + $codexHomeImportCalls + @(
    'start "" /D "%~dp0_internal\app" "%~dp0_internal\app\ChatGPT.exe" %*',
    'exit /b 0'
) + $codexHomeImportSubroutine
$dailyLaunchCmd | Set-Content -Path (Join-Path $packageRoot 'Codex.cmd') -Encoding ASCII

$webLaunchCmd = @(
    '@echo off',
    'setlocal',
    'set "CODEX_OFFLINE_ROOT=%~dp0"'
) + $codexHomeImportCalls + @(
    'where node >nul 2>nul',
    'if errorlevel 1 (',
    '  echo Node.js was not found. Install Node.js 22 or newer, then run this launcher again.',
    '  pause',
    '  exit /b 1',
    ')',
    'node "%~dp0_internal\web\start-web.mjs" %*',
    'set WEB_EXIT=%ERRORLEVEL%',
    'if not "%WEB_EXIT%"=="0" (',
    '  echo.',
    '  echo Codex Web stopped with exit code %WEB_EXIT%.',
    '  pause',
    ')',
    'exit /b %WEB_EXIT%'
) + $codexHomeImportSubroutine
$webLaunchCmd | Set-Content -Path (Join-Path $packageRoot 'Codex Web.cmd') -Encoding ASCII

$setupCmd = @(
    '@echo off',
    'setlocal',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_internal\setup-codex-offline.ps1" %*',
    'set SETUP_EXIT=%ERRORLEVEL%',
    'if not "%SETUP_EXIT%"=="0" (',
    '  echo.',
    '  echo Codex Offline setup failed with exit code %SETUP_EXIT%.',
    '  pause',
    ')',
    'exit /b %SETUP_EXIT%'
)
$setupCmd | Set-Content -Path (Join-Path $packageRoot 'Setup Codex.cmd') -Encoding ASCII

$toolsRoot = Join-Path $internalRoot 'tools'
New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null

$launchDirectCmd = @(
    '@echo off',
    'setlocal',
    'set CODEX_ELECTRON_ENABLE_WINDOWS_COMPUTER_USE=1',
    'set "CODEX_OFFLINE_ROOT=%~dp0..\..\"'
) + $codexHomeImportCalls + @(
    'start "" /D "%~dp0..\app" "%~dp0..\app\ChatGPT.exe" %*',
    'exit /b 0'
) + $codexHomeImportSubroutine
$launchDirectCmd | Set-Content -Path (Join-Path $toolsRoot 'Launch Codex Direct.cmd') -Encoding ASCII

$syncDefaultCmd = @(
    '@echo off',
    'setlocal',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\bootstrap-codex-skills.ps1" -NoLaunch %*'
)
$syncDefaultCmd | Set-Content -Path (Join-Path $toolsRoot 'Sync Default Skills.cmd') -Encoding ASCII

$syncAllCmd = @(
    '@echo off',
    'setlocal',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\bootstrap-codex-skills.ps1" -NoLaunch -SkillProfile all %*'
)
$syncAllCmd | Set-Content -Path (Join-Path $toolsRoot 'Sync All Skills.cmd') -Encoding ASCII

$repairChromeHostCmd = @(
    '@echo off',
    'setlocal',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\repair-chrome-host.ps1" %*'
)
$repairChromeHostCmd | Set-Content -Path (Join-Path $toolsRoot 'Repair Chrome Host.cmd') -Encoding ASCII

$webGatewayInfo = Add-WebGatewayRuntime -RepoRoot $repoRoot -InternalRoot $internalRoot

Write-BuildTrace 'Resolving skill source roots.'
$skillSources = @()
foreach ($source in $config.skills.sources) {
    $skillSources += (Resolve-AbsolutePath -BasePath $repoRoot -PathValue $source)
}

Write-BuildTrace 'Bundling skills.'
$defaultInstallProfileProperty = $config.skills.PSObject.Properties['defaultInstallProfile']
$defaultInstallProfile = if ($null -ne $defaultInstallProfileProperty) { [string]$defaultInstallProfileProperty.Value } else { 'offline' }
$defaultInstallPathsProperty = $config.skills.PSObject.Properties['defaultInstallPaths']
$defaultInstallPaths = if ($null -ne $defaultInstallPathsProperty) { @($defaultInstallPathsProperty.Value | ForEach-Object { [string]$_ }) } else { @() }
& (Join-Path $scriptRoot 'bundle-skills.ps1') `
    -SourceRoots $skillSources `
    -Destination (Join-Path $internalRoot 'seed/codex-home/skills') `
    -ManifestPath (Join-Path $internalRoot 'seed/skills-manifest.json') `
    -PackageVersion $version `
    -DefaultInstallProfile $defaultInstallProfile `
    -DefaultInstallPaths $defaultInstallPaths | Out-Null
Write-BuildTrace 'Skills bundled.'
$buildInfo = [ordered]@{
    appName = $config.appName
    packageId = $config.packageId
    version = $version
    releaseTag = $releaseTag
    builtAt = (Get-Date).ToString('o')
    sourceMetadata = $sourceMetadata
    appSource = $appSourceInfo
    chromeExtension = $chromeExtensionInfo
    skills = [ordered]@{
        defaultInstallProfile = $defaultInstallProfile
        defaultInstallPaths = $defaultInstallPaths
    }
    primaryRuntime = $primaryRuntimePluginSource
    offlineRuntimePlugins = $offlineRuntimePluginInfo
    webGateway = $webGatewayInfo
}

Write-BuildTrace 'Build info written.'
$buildInfo | ConvertTo-Json -Depth 8 | Set-Content -Path (Join-Path $internalRoot 'build-info.json') -Encoding UTF8

$assets = [System.Collections.Generic.List[string]]::new()

Write-BuildTrace 'Building optional API model catalog release asset.'
$modelCatalogBuilder = Join-Path $scriptRoot 'build-api-model-catalog.mjs'
$bundledModelCatalog = Join-Path $internalRoot 'models-api.json'
$modelCatalogAsset = Join-Path $artifactRoot 'models-api.json'
$bundledCodexBinary = Join-Path $internalRoot 'app\resources\codex.exe'
$modelCatalogOutput = & node $modelCatalogBuilder `
    --codex-binary $bundledCodexBinary `
    --output $bundledModelCatalog
if ($LASTEXITCODE -ne 0) {
    throw "API model catalog generation failed with exit code $LASTEXITCODE."
}
$modelCatalogInfo = $null
$modelCatalogText = ($modelCatalogOutput -join "`n").Trim()
if (-not [string]::IsNullOrWhiteSpace($modelCatalogText)) {
    $parsedCatalog = $modelCatalogText | ConvertFrom-Json
    $backfilledSlugs = @($parsedCatalog.backfilledSlugs)
    $skippedLatestSlugs = @($parsedCatalog.skippedLatestSlugs)
    $modelCatalogInfo = [ordered]@{
        codexVersion = $parsedCatalog.codexVersion
        openAiCatalogUrl = $parsedCatalog.openAiCatalogUrl
        latestCatalogCommit = $parsedCatalog.latestCatalogCommit
        latestCatalogUrl = $parsedCatalog.latestCatalogUrl
        backfilledSlugs = $backfilledSlugs
        skippedLatestSlugs = $skippedLatestSlugs
        deepSeekCatalogSha256 = $parsedCatalog.deepSeekCatalogSha256
        modelCount = $parsedCatalog.modelCount
    }
    $backfilledSummary = if ($backfilledSlugs.Count -gt 0) { $backfilledSlugs -join ', ' } else { 'none' }
    Write-BuildTrace "API model catalog built ($($parsedCatalog.modelCount) models; main commit $($parsedCatalog.latestCatalogCommit); backfilled from main: $backfilledSummary)."
}
Copy-Item -LiteralPath $bundledModelCatalog -Destination $modelCatalogAsset -Force
$assets.Add($modelCatalogAsset) | Out-Null

# Publish the pristine official MSIX as a stable-named asset so the README can
# offer a one-click /releases/latest/download/ link. Only rg_adguard imports
# preserve the archive; the installed_store source mode has nothing to publish.
$preservedMsix = Join-Path $sourceExportRoot 'metadata\OpenAI.Codex-x64.msix'
if (Test-Path $preservedMsix) {
    $msixAsset = Join-Path $artifactRoot 'OpenAI.Codex-x64.msix'
    Copy-Item -LiteralPath $preservedMsix -Destination $msixAsset -Force
    $assets.Add($msixAsset) | Out-Null
}

Write-BuildTrace 'Creating archives.'
# Keep portable entries relative to the package root. The custom writer also
# includes hidden files, which Compress-Archive skips when given a wildcard.
if ($config.packaging.portableZip) {
    $portableZip = Join-Path $artifactRoot ('{0}-portable.zip' -f $releaseBase)
    New-ZipWithUnixExecutable -SourceRoot $packageRoot -DestinationPath $portableZip
    $assets.Add($portableZip) | Out-Null
}

if ($config.packaging.crossPlatformWeb) {
    Write-BuildTrace 'Building cross-platform Web packages.'
    $crossWebDir = Join-Path $workRoot 'cross-platform-web'
    if (Test-Path $crossWebDir) { Remove-Item -Recurse -Force $crossWebDir }
    New-Item -ItemType Directory -Force -Path $crossWebDir | Out-Null

    $webRoot = Join-Path $crossWebDir $releaseBase
    New-Item -ItemType Directory -Force -Path $webRoot | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $webRoot 'gateway\dist') | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $webRoot 'cache\official-bundle\webview') | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $webRoot 'web-shell') | Out-Null

    # Gateway compiled artifacts
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\gateway\dist\*') -Destination (Join-Path $webRoot 'gateway\dist') -Recurse -Force
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\start-web.mjs') -Destination $webRoot -Force
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\package.json') -Destination $webRoot -Force
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\package-lock.json') -Destination $webRoot -Force

    # web-shell
    Copy-Item -Path (Join-Path $repoRoot 'web-gateway\web-shell\*') -Destination (Join-Path $webRoot 'web-shell') -Recurse -Force

    # Cross-platform Web packages do not carry app.asar, so the official
    # renderer must be pre-extracted during packaging.
    $webviewDest = Join-Path $webRoot 'cache\official-bundle\webview'
    $webviewManifest = Join-Path $webRoot 'cache\official-bundle\manifest.json'
    $webviewExtractJson = & node (Join-Path $scriptRoot 'extract-webview-from-asar.mjs') `
        --asar (Join-Path $stagedAppDir 'resources\app.asar') `
        --destination $webviewDest `
        --manifest $webviewManifest `
        --source-app $stagedAppDir `
        --version $version
    if ($LASTEXITCODE -ne 0) {
        throw 'extract-webview-from-asar.mjs failed.'
    }
    Write-BuildTrace "Pre-extracted cross-platform Web renderer: $webviewExtractJson"

    # Version
    $version | Set-Content -Path (Join-Path $webRoot 'VERSION') -Encoding ASCII

    $installShPath = Join-Path $webRoot 'install.sh'
    @'
#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if ! command -v node >/dev/null 2>&1; then
  echo "[codex-web] Node.js was not found. Install Node.js 18+ from https://nodejs.org"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[codex-web] npm was not found. Install Node.js 18+ from https://nodejs.org"
  exit 1
fi
if ! command -v codex >/dev/null 2>&1; then
  echo "[codex-web] Codex CLI was not found. Install with: npm install -g @openai/codex"
  exit 1
fi
echo "[codex-web] Installing gateway dependencies..."
npm install --omit=dev --no-audit --no-fund --ignore-scripts
node -e 'for (const dep of Object.keys(require("./package.json").dependencies || {})) require.resolve(dep)'
echo "[codex-web] Install complete."
'@ -replace "`r`n", "`n" | Set-Content -Path $installShPath -Encoding ASCII -NoNewline

    # Universal launcher script
    $launcherPath = Join-Path $webRoot 'start.sh'
    @'
#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
# 加载用户配置（如果存在）
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a; source "$SCRIPT_DIR/.env"; set +a
fi
if ! node -e 'for (const dep of Object.keys(require("./package.json").dependencies || {})) require.resolve(dep)' >/dev/null 2>&1; then
  echo "[codex-web] Dependencies are not installed. Run: bash install.sh"
  exit 1
fi
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-3737}"
export CODEX_WEB_OFFICIAL_BUNDLE_DIR="${CODEX_WEB_OFFICIAL_BUNDLE_DIR:-$SCRIPT_DIR/cache/official-bundle}"
echo "[codex-web] Codex Web Gateway on $(uname -s)"
echo "[codex-web] http://${HOST}:${PORT}"
if [ -f "$SCRIPT_DIR/start-web.mjs" ]; then
  exec node "$SCRIPT_DIR/start-web.mjs"
else
  exec node gateway/dist/server.js
fi
'@ -replace "`r`n", "`n" | Set-Content -Path $launcherPath -Encoding ASCII -NoNewline

    $stopShPath = Join-Path $webRoot 'stop.sh'
    @'
#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a; source "$SCRIPT_DIR/.env"; set +a
fi
PORT="${PORT:-3737}"
PIDS=""
if command -v lsof >/dev/null 2>&1; then
  PIDS="$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)"
elif command -v fuser >/dev/null 2>&1; then
  PIDS="$(fuser "${PORT}/tcp" 2>/dev/null || true)"
else
  echo "[codex-web] Install lsof or psmisc/fuser to stop by port, or stop the node process manually."
  exit 1
fi
if [ -z "$PIDS" ]; then
  echo "[codex-web] No gateway process is listening on port ${PORT}."
  exit 0
fi
echo "[codex-web] Stopping gateway on port ${PORT}: ${PIDS}"
kill $PIDS
'@ -replace "`r`n", "`n" | Set-Content -Path $stopShPath -Encoding ASCII -NoNewline

    $statusShPath = Join-Path $webRoot 'status.sh'
    @'
#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [ -f "$SCRIPT_DIR/.env" ]; then
  set -a; source "$SCRIPT_DIR/.env"; set +a
fi
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-3737}"
CHECK_HOST="$HOST"
if [ "$CHECK_HOST" = "0.0.0.0" ]; then
  CHECK_HOST="127.0.0.1"
fi
URL="http://${CHECK_HOST}:${PORT}/api/health"
if command -v curl >/dev/null 2>&1; then
  if curl -fsS "$URL" >/dev/null; then
    echo "[codex-web] running: $URL"
  else
    echo "[codex-web] not responding: $URL"
    exit 1
  fi
else
  node -e "require('http').get('$URL', r => { process.exit(r.statusCode >= 200 && r.statusCode < 300 ? 0 : 1) }).on('error', () => process.exit(1))"
  echo "[codex-web] running: $URL"
fi
'@ -replace "`r`n", "`n" | Set-Content -Path $statusShPath -Encoding ASCII -NoNewline

    # 通用 Web 包：一份内容，三个平台通用，只区分平台管理脚本
    $installBat = Join-Path $webRoot 'install.bat'
@'
@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (echo Node.js was not found. Install Node.js 18+ from https://nodejs.org && pause && exit /b 1)
where npm >nul 2>nul
if errorlevel 1 (echo npm was not found. Install Node.js 18+ from https://nodejs.org && pause && exit /b 1)
where codex >nul 2>nul
if errorlevel 1 (echo Codex CLI was not found. Install with: npm install -g @openai/codex && pause && exit /b 1)
echo [codex-web] Installing gateway dependencies...
call npm install --omit=dev --no-audit --no-fund --ignore-scripts
if errorlevel 1 (echo [codex-web] dependency installation failed && pause && exit /b 1)
node -e "for (const dep of Object.keys(require('./package.json').dependencies || {})) require.resolve(dep)"
if errorlevel 1 (echo [codex-web] dependency verification failed && pause && exit /b 1)
echo [codex-web] Install complete.
pause
'@ | Set-Content -Path $installBat -Encoding ASCII -NoNewline

    $startBat = Join-Path $webRoot 'start.bat'
@'
@echo off
setlocal
cd /d "%~dp0"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do set "%%A=%%B"
)
where node >nul 2>nul
if errorlevel 1 (echo Node.js was not found. Install Node.js 18+ from https://nodejs.org && pause && exit /b 1)
where codex >nul 2>nul
if errorlevel 1 (echo Codex CLI was not found. Install with: npm install -g @openai/codex && pause && exit /b 1)
node -e "for (const dep of Object.keys(require('./package.json').dependencies || {})) require.resolve(dep)" >nul 2>nul
if errorlevel 1 (
  echo [codex-web] Dependencies are not installed. Run install.bat first.
  pause
  exit /b 1
)
set HOST=%HOST%
if "%HOST%"=="" set HOST=127.0.0.1
set PORT=%PORT%
if "%PORT%"=="" set PORT=3737
echo [codex-web] Codex Web Gateway
echo [codex-web] http://%HOST%:%PORT%
node start-web.mjs
'@ | Set-Content -Path $startBat -Encoding ASCII -NoNewline

    $stopBat = Join-Path $webRoot 'stop.bat'
@'
@echo off
setlocal
cd /d "%~dp0"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do set "%%A=%%B"
)
if "%PORT%"=="" set PORT=3737
powershell -NoProfile -ExecutionPolicy Bypass -Command "$port=[int]$env:PORT; $listeners=Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; if(-not $listeners){ Write-Host '[codex-web] No gateway process is listening on port' $port; exit 0 }; foreach($l in $listeners){ Write-Host '[codex-web] Stopping PID' $l.OwningProcess 'on port' $port; Stop-Process -Id $l.OwningProcess -Force -ErrorAction SilentlyContinue }"
'@ | Set-Content -Path $stopBat -Encoding ASCII -NoNewline

    $statusBat = Join-Path $webRoot 'status.bat'
@'
@echo off
setlocal
cd /d "%~dp0"
if exist ".env" (
  for /f "usebackq eol=# tokens=1,* delims==" %%A in (".env") do set "%%A=%%B"
)
if "%HOST%"=="" set HOST=127.0.0.1
if "%PORT%"=="" set PORT=3737
powershell -NoProfile -ExecutionPolicy Bypass -Command "$hostName=$env:HOST; if($hostName -eq '0.0.0.0'){ $hostName='127.0.0.1' }; $url='http://'+$hostName+':'+$env:PORT+'/api/health'; try { $r=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 3; if($r.StatusCode -ge 200 -and $r.StatusCode -lt 300){ Write-Host '[codex-web] running:' $url; exit 0 } } catch {}; Write-Host '[codex-web] not responding:' $url; exit 1"
'@ | Set-Content -Path $statusBat -Encoding ASCII -NoNewline

    $webZip = Join-Path $artifactRoot ('{0}-web.zip' -f $releaseBase)
    New-ZipWithUnixExecutable -SourceRoot $crossWebDir -DestinationPath $webZip -ExecutableRelativePaths @("$releaseBase/install.sh", "$releaseBase/start.sh", "$releaseBase/stop.sh", "$releaseBase/status.sh")
    $assets.Add($webZip) | Out-Null
    Write-BuildTrace "Cross-platform Web package: $webZip"
}

if ($config.packaging.skillArchive) {
    $skillsZip = Join-Path $artifactRoot ('{0}-skills.zip' -f $releaseBase)
    Compress-Archive -Path (Join-Path $internalRoot 'seed/codex-home') -DestinationPath $skillsZip -Force
    $assets.Add($skillsZip) | Out-Null
}

if ($config.packaging.sourceExportArchive) {
    $sourceZip = Join-Path $artifactRoot ('{0}-store-export.zip' -f $releaseBase)
    Compress-Archive -Path $sourceExportRoot -DestinationPath $sourceZip -Force
    $assets.Add($sourceZip) | Out-Null
}

Write-BuildTrace 'Checking installer generation.'
if ($config.packaging.setupExe -and -not $SkipInstaller) {
    $iscc = Find-Iscc

    if ($null -eq $iscc) {
        if ($RequireInstaller) {
            throw 'Inno Setup was not found. Install Inno Setup 6 or run with -SkipInstaller.'
        }

        Write-Warning 'Inno Setup was not found. Skipping installer build.'
    }
    else {
        $templateFile = Join-Path $repoRoot 'installer/CodexOffline.iss.tpl'
        $issFile = Join-Path $workRoot 'CodexOffline.generated.iss'

        $installerSourceRoot = $packageRoot
        $installerSourceDrive = ''
        foreach ($drive in @('Z:', 'Y:', 'X:', 'W:', 'V:')) {
            if (Test-Path -LiteralPath "$drive\") {
                continue
            }

            $stageRoot = Split-Path -Parent $packageRoot
            cmd.exe /c "subst $drive `"$stageRoot`"" | Out-Null
            if ($LASTEXITCODE -eq 0) {
                $installerSourceDrive = $drive
                $installerSourceRoot = Join-Path $drive (Split-Path -Leaf $packageRoot)
                Write-BuildTrace "Using short installer source root: $installerSourceRoot"
                break
            }
        }

        try {
            $strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
            $installerUtf8 = New-Object System.Text.UTF8Encoding($true, $true)
            $template = [System.IO.File]::ReadAllText($templateFile, $strictUtf8)
            $rendered = $template
            $rendered = $rendered.Replace('__APP_NAME__', [string]$config.appName)
            $rendered = $rendered.Replace('__APP_VERSION__', [string]$version)
            $rendered = $rendered.Replace('__APP_DIR_NAME__', [string]$config.installDirName)
            $rendered = $rendered.Replace('__SOURCE_ROOT__', [string]$installerSourceRoot.Replace('/', '\\'))
            $rendered = $rendered.Replace('__INSTALLER_ROOT__', [string](Join-Path $repoRoot 'installer').Replace('/', '\\'))
            $rendered = $rendered.Replace('__OUTPUT_ROOT__', [string]$artifactRoot.Replace('/', '\\'))
            $rendered = $rendered.Replace('__OUTPUT_BASENAME__', [string]('{0}-setup' -f $releaseBase))
            foreach ($requiredChineseMessage in @(
                'zh.TaskSkills=安装默认离线技能（大部分技能需要联网，离线环境下无法使用）',
                'zh.TaskCustomModels=自定义 model 目录：勾选后安装并写入 config.toml；重新安装时取消勾选或卸载会清除安装器管理的目录（保留 Provider、API Key 和其他配置）',
                'zh.TaskChromeHost=注册 @chrome 本机桥接',
                'zh.TaskCodexLinks=注册用于 CLI /app 的 codex:// 链接',
                'zh.TaskAppShim=安装 CLI /app 的 PowerShell shim（会覆盖 Get-AppxPackage 命令，可能与已安装的商店版 Codex Desktop 冲突）',
                'zh.TaskComputerUse=修复 Computer Use 插件布局',
                'zh.TaskChromeGuide=打开 Chrome 扩展设置引导',
                'zh.LaunchCodex=启动 Codex'
            )) {
                if (-not $rendered.Contains($requiredChineseMessage)) {
                    throw "Generated installer script is missing expected UTF-8 text: $requiredChineseMessage"
                }
            }
            [System.IO.File]::WriteAllText($issFile, $rendered, $installerUtf8)
            & $iscc $issFile | Out-Host
            if ($LASTEXITCODE -ne 0) {
                throw "Inno Setup failed with exit code $LASTEXITCODE."
            }

            $setupExe = Join-Path $artifactRoot ('{0}-setup.exe' -f $releaseBase)
            if (Test-Path $setupExe) {
                $assets.Add($setupExe) | Out-Null
            }
            elseif ($RequireInstaller) {
                throw "Installer build did not produce expected setup exe: $setupExe"
            }
        }
        finally {
            if ($installerSourceDrive) {
                cmd.exe /c "subst $installerSourceDrive /D" | Out-Null
            }
        }
    }
}

Write-BuildTrace 'Writing checksums.'
$checksumFile = Join-Path $artifactRoot 'SHA256SUMS.txt'
($assets | Sort-Object | ForEach-Object {
    '{0} *{1}' -f (Get-FileSha256 -PathValue $_), (Split-Path $_ -Leaf)
}) | Set-Content -Path $checksumFile -Encoding ASCII
$assets.Add($checksumFile) | Out-Null

$assetInfo = @($assets | Sort-Object | ForEach-Object {
    [ordered]@{
        fileName = Split-Path $_ -Leaf
        fullPath = $_
        relativePath = Get-RelativePath -BasePath $repoRoot -PathValue $_
        sha256 = if ((Split-Path $_ -Leaf) -eq 'SHA256SUMS.txt') { $null } else { Get-FileSha256 -PathValue $_ }
    }
})

$buildMetadata = [ordered]@{
    appName = $config.appName
    packageId = $config.packageId
    version = $version
    releaseTag = $releaseTag
    releaseName = '{0} Offline {1}' -f $config.appName, $version
    artifactDirectory = $artifactRoot
    artifactDirectoryRelative = Get-RelativePath -BasePath $repoRoot -PathValue $artifactRoot
    generatedAt = (Get-Date).ToString('o')
    appSource = $appSourceInfo
    primaryRuntime = $primaryRuntimePluginSource
    modelCatalog = $modelCatalogInfo
    assets = $assetInfo
}

Write-BuildTrace 'Finalizing metadata.'
$buildMetadataJson = $buildMetadata | ConvertTo-Json -Depth 8
$buildMetadataJson | Set-Content -Path (Join-Path $outputRoot 'build-metadata.json') -Encoding UTF8
$buildMetadataJson | Set-Content -Path (Join-Path $artifactRoot 'build-metadata.json') -Encoding UTF8

if (-not [string]::IsNullOrWhiteSpace($MetadataOutputPath)) {
    $metadataOutputFile = Resolve-AbsolutePath -BasePath $repoRoot -PathValue $MetadataOutputPath
    New-Item -ItemType Directory -Force -Path (Split-Path $metadataOutputFile -Parent) | Out-Null
    $buildMetadataJson | Set-Content -Path $metadataOutputFile -Encoding UTF8
}

$buildMetadataJson
