@SETLOCAL
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\global\v11\group\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\global\v11\group\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js" %*
)
