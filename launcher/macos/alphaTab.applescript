-- The alphaTab app for macOS. install.sh compiles it into ~/Applications/alphaTab.app as an applet
-- that stays open while alphaTab runs: opening it starts the player, quitting it stops the player.

on run
	startPlayer()
end run

on reopen
	startPlayer()
end reopen

on quit
	try
		runLauncher("stop")
	end try
	continue quit
end quit

on startPlayer()
	try
		runLauncher("start --open")
	on error errorText
		display alert "alphaTab could not start" message errorText as critical
	end try
end startPlayer

on runLauncher(launcherArguments)
	set installFolder to (POSIX path of (path to home folder)) & "Library/Application Support/alphaTabLauncher/"
	do shell script quoted form of (installFolder & "node/bin/node") & " " & quoted form of (installFolder & "launcher.mjs") & " " & launcherArguments
end runLauncher
