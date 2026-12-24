@rem cmd.exe ends a call at its first line break: src/cmd-line.ts looks at the whole line.
@setlocal EnableDelayedExpansion
@set "ODIN_CMD_LINE=!CMDCMDLINE!"
@setlocal DisableDelayedExpansion
@node "%~dp0odin" %*
