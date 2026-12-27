@echo off
setlocal

title FusionIDE Server

set "ROOT_DIR=%~dp0.."

pushd "%ROOT_DIR%"

:: Configuration
set NODE_ENV=development
set VSCODE_DEV=1

:: Get electron, compile, built-in extensions
if "%VSCODE_SKIP_PRELAUNCH%"=="" (
	node build/lib/preLaunch.ts || (
		echo Failed to prepare FusionIDE server for launch ^(build/lib/preLaunch.ts^). 1>&2
		goto :failed
	)
)

:: Node executable
FOR /F "tokens=*" %%g IN ('node build/lib/node.ts') do (SET "NODE=%%g")

if not exist "%NODE%" (
	:: Download nodejs executable for remote
	call npm run gulp node || goto :failed
)

popd

:: Launch Server
call "%NODE%" "%ROOT_DIR%\scripts\code-server.js" %*
goto :end

:failed
popd
endlocal
exit /b 1

:end
endlocal
