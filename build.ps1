param([switch]$TestCore, [string]$Output='NaiClear.exe')
$ErrorActionPreference = 'Stop'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
$refs = @('WPF\WindowsBase.dll','WPF\PresentationCore.dll','WPF\PresentationFramework.dll','System.Xaml.dll','System.Web.Extensions.dll','System.Windows.Forms.dll','System.Drawing.dll')
$opts = @('/nologo','/codepage:65001','/optimize+','/platform:x64','/target:winexe')
foreach ($ref in $refs) { $opts += ('/reference:' + (Join-Path $framework $ref)) }
$src = @('src\Png.cs','src\LiteralDeflate.cs','src\Resolution.cs','src\Stealth.cs','src\Engine.cs','src\Program.cs')
if ($TestCore) {
    $opts += '/out:tests\Core.exe'
} else {
    $opts += @('/define:DESKTOP','/resource:src\Window.xaml,Window.xaml','/win32icon:src\NaiClear.ico','/resource:src\NaiClear.ico,NaiClear.ico',('/out:'+$Output))
    $src += @('src\Desktop.cs','src\FolderPicker.cs')
}
Push-Location $PSScriptRoot
try {
    & $compiler @opts @src
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
} finally { Pop-Location }
