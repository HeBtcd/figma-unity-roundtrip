param(
    [Parameter(Mandatory)][string]$Editor,
    [Parameter(Mandatory)][string]$Project,
    [Parameter(Mandatory)][ValidateSet('Prepare','Capture')][string]$Method
)
$ErrorActionPreference = 'Stop'
$Project = (Resolve-Path -LiteralPath $Project).Path
if (!(Test-Path -LiteralPath (Join-Path $Project 'Assets/Editor/WriterProbe.cs'))) {
    throw 'Writer probe project required'
}
$log = Join-Path $Project "$Method.log"
$arguments = @('-batchmode', '-nographics', '-projectPath', ('"' + $Project + '"'),
    '-executeMethod', "WriterProbe.$Method", '-quit', '-logFile', ('"' + $log + '"'))
$process = Start-Process -FilePath $Editor -WorkingDirectory (Split-Path -Parent $Project) -ArgumentList $arguments -WindowStyle Hidden -PassThru
$process.WaitForExit()
exit $process.ExitCode
